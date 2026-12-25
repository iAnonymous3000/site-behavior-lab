import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { connect } from "node:net";
import { test, type TestContext } from "node:test";
import type { Page } from "playwright";
import { CONSENT_INTERACTION_LEFT_SUBJECT_WARNING } from "./consent-subject-loss-warning";
import { GPC_WORKER_CAPTURE_LOSS_WARNING } from "./gpc-injection";
import { DETECTOR_VERSIONS } from "./measurement-kernel";
import type { NodeScanMeasurementEnvelope } from "./node-scan-measurement";
import { redactScanResultV1 } from "./redact-scan-report-v1";
import { buildReportFacts, REPORT_CLAIM_REQUIREMENTS, type ReportClaimId } from "./report-facts";
import {
  FINGERPRINT_LISTENER_ATTRIBUTION_LOSS_WARNING,
  FINGERPRINT_OBSERVER_CAPTURE_LOSS_WARNING,
  FINGERPRINT_WORKER_REALM_CAPTURE_LOSS_WARNING,
  fingerprintSharedWorkersEndedAtOnceWarning
} from "./scan-runtime";
import { runCensorshipNotes, runQualitySummary } from "./scan-report-censorship";
import { toPublicScanReportR2 } from "./scan-report-v2-r2-projection";
import { buildRuntimeScanReportV2R2 } from "./scan-report-v2-runtime-builder";
import { viewFromV1Report, viewFromV2 } from "./scan-report-views";
import { closeSharedBrowserForTests, scanSiteWithMeasurement, type EstablishedWorkerRealmChannelForTests } from "./scanner";
import { SHARED_WORKER_ENDED_AT_ONCE_MS, type SharedWorkerLateReason } from "./shared-worker-attacher";
import { FINGERPRINT_SHARED_WORKER_ENDED_DETAIL, SHARED_WORKER_ENDED_AT_ONCE_WARNING_FRAGMENT } from "./shared-worker-ended-at-once";

/**
 * Worker-realm fingerprinting through the real scanner pipeline (proxy,
 * routing, phases, both freezes) and real Chromium, on local pages. The
 * fixture pages do no fingerprinting of their own unless a test says so:
 * everything else a report shows here was done inside a dedicated or shared
 * worker and read back over the worker realm channel, or, for a shared
 * worker, over the browser's shared-worker attacher (fingerprint-observer@10).
 * Tests of shared workers run each visit with the attacher on, the scanner's
 * default, and off, through its test-only switch, which leaves the scanner as
 * it was through @9.
 */

const CANVAS_READ_SOURCE =
  "const canvas = new OffscreenCanvas(200, 60); const context = canvas.getContext('2d'); " +
  "context.fillText('abcdefghijklmnopqrstuvwxyz0123', 2, 20); context.getImageData(0, 0, 200, 60);";
const WEBGL_READ_SOURCE =
  "const gl = new OffscreenCanvas(16, 16).getContext('webgl'); gl.getExtension('WEBGL_debug_renderer_info'); gl.getParameter(37446); " +
  "gl.readPixels(0, 0, 16, 16, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(1024));";

function scanOptions(port: number) {
  return {
    publicUrlAlreadyVerified: true,
    verifyPublicUrl: async () => undefined,
    resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 as const }],
    connectProxyUpstreamForTests: () => connect(port, "127.0.0.1"),
    resolveCnameChain: async () => []
  };
}

async function listen(t: { after(fn: () => unknown): void }, server: Server): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      })
  );
  t.after(() => closeSharedBrowserForTests());
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return address.port;
}

/** A page whose only fingerprinting is one dedicated worker's OffscreenCanvas text readback. */
function canvasWorkerUpstream() {
  return createServer((request, response) => {
    if (request.url === "/canvas-worker.js") {
      response.writeHead(200, { "content-type": "text/javascript" });
      response.end(CANVAS_READ_SOURCE);
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html><title>Worker canvas</title>
      <main><p>Ordinary public page whose worker draws text and reads it back.</p></main>
      <script>new Worker('/canvas-worker.js');</script>`);
  });
}

for (const arm of [
  { name: "baseline", gpcEnabled: false, shieldsBlockingEnabled: false },
  { name: "Shields", gpcEnabled: false, shieldsBlockingEnabled: true },
  { name: "GPC", gpcEnabled: true, shieldsBlockingEnabled: false }
]) {
  test(`the ${arm.name} arm reads a dedicated worker's canvas fingerprinting into the report`, { timeout: 60_000 }, async (t) => {
    const port = await listen(t, canvasWorkerUpstream());
    let established: EstablishedWorkerRealmChannelForTests | null = null;
    const { result } = await scanSiteWithMeasurement(
      { url: "http://worker-canvas.test/", device: "desktop", gpcEnabled: arm.gpcEnabled, consentMode: "observe" },
      {
        ...scanOptions(port),
        shieldsBlockingEnabled: arm.shieldsBlockingEnabled,
        onWorkerRealmChannelEstablishedForTests: (channel) => {
          established = channel;
        }
      }
    );

    assert.equal(
      result.conditions.shieldsMode,
      arm.shieldsBlockingEnabled ? "block-simulation" : "classification",
      "the arm must be the one this test names"
    );
    assert.ok(established, "the worker realm channel must be established");
    assert.deepEqual((established as EstablishedWorkerRealmChannelForTests).fingerprintInstallDiagnostics(), {
      installedWorkerCount: 1,
      installFailedWorkerCount: 0
    });
    assert.deepEqual(
      (result.fingerprintDetections ?? []).map((detection) => [detection.kind, detection.heuristic]),
      [["canvas-fingerprinting", "openwpm-canvas-v1"]],
      "the worker's canvas readback must reach the report"
    );
    assert.equal(
      result.fingerprintEvents.find((event) => event.api === "canvas.getImageData")?.count,
      1,
      "the worker's call is counted once"
    );
  });
}

/**
 * Both freezes, across a consent reload. The pre-consent document's worker
 * reads a canvas; the accept click reloads the page, which ends that worker
 * with its document, and the new document's worker reads WebGL. The passive
 * boundary reads the first worker; the final read no longer credits it, since
 * its document is gone, and reads the second. Attribution then behaves as it
 * does for frames: the passive detection is kept at the passive phase, the
 * WebGL one is credited to the consent phase, and the passive detection
 * missing from the final record is disclosed as incomplete attribution.
 */
test("worker detections at the passive boundary and the final read are attributed by phase like a frame's", { timeout: 60_000 }, async (t) => {
  const port = await listen(
    t,
    createServer((request, response) => {
      if (request.url === "/canvas-worker.js" || request.url === "/webgl-worker.js") {
        response.writeHead(200, { "content-type": "text/javascript" });
        response.end(request.url === "/canvas-worker.js" ? CANVAS_READ_SOURCE : WEBGL_READ_SOURCE);
        return;
      }
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      const consented = (request.headers.cookie ?? "").includes("cmp-choice=granted");
      response.end(
        consented
          ? `<!doctype html><title>after consent</title><main><p>Post-consent page.</p></main>
            <script>new Worker('/webgl-worker.js');</script>`
          : `<!doctype html><title>before consent</title><main><p>Pre-consent page.</p></main>
            <div id="onetrust-banner-sdk">
              <button id="onetrust-accept-btn-handler"
                onclick="document.cookie='cmp-choice=granted; path=/'; location.reload();">
                Accept all
              </button>
            </div>
            <script>new Worker('/canvas-worker.js');</script>`
      );
    })
  );

  const { measurement: staged } = await scanSiteWithMeasurement(
    { url: "http://worker-consent.test/", device: "desktop", gpcEnabled: false, consentMode: "accept-all" },
    scanOptions(port)
  );

  const consentPhase = staged.measurement.phases.find((phase) => phase.kind === "consent-interaction");
  assert.ok(consentPhase, "the consent phase must begin");
  const detections = staged.evidence.fingerprintDetections
    .map((detection) => [detection.heuristic, detection.phaseId])
    .sort((left, right) => String(left[0]).localeCompare(String(right[0])));
  assert.deepEqual(detections, [
    ["openwpm-canvas-v1", 0],
    ["webgl-entropy-read-v1", consentPhase.phaseId]
  ]);
  assert.equal(
    staged.measurement.qualityFacts.captureLoss.some(
      (loss) =>
        loss.family === "fingerprinting" &&
        loss.phaseId !== 0 &&
        loss.kind === "dropped" &&
        loss.detail === "fingerprint-observer"
    ),
    true,
    "the passive detection absent from the final record is disclosed, as for a frame"
  );
});

/**
 * A local page and its worker scripts, with a `/done/<name>` beacon the
 * scripts can call and a `/go` request the page can wait on until the test
 * releases it.
 */
async function startWorkerPage(
  t: { after(fn: () => unknown): void },
  routes: { page: string; scripts?: Record<string, string> }
): Promise<{ port: number; done: string[]; releaseGo: () => void }> {
  const done: string[] = [];
  const heldGo: Array<() => void> = [];
  let goReleased = false;
  const releaseGo = () => {
    goReleased = true;
    for (const release of heldGo.splice(0)) release();
  };
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://fixture.test");
    if (url.pathname.startsWith("/done/")) {
      done.push(url.pathname.slice("/done/".length));
      response.writeHead(204);
      response.end();
      return;
    }
    if (url.pathname === "/go") {
      const respond = () => {
        response.writeHead(204);
        response.end();
      };
      if (goReleased) respond();
      else heldGo.push(respond);
      return;
    }
    const script = routes.scripts?.[url.pathname];
    if (script !== undefined) {
      response.writeHead(200, { "content-type": "text/javascript" });
      response.end(script);
      return;
    }
    if (url.pathname !== "/") {
      response.writeHead(404);
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(routes.page);
  });
  // A held /go response would otherwise park server.close().
  t.after(releaseGo);
  const port = await listen(t, server);
  return { port, done, releaseGo };
}

/**
 * The observe-mode banner read keeps the consent detector out of the default
 * state the r2 builder rejects, as in the scanner suite's listener scan.
 */
function withConsentVerification(t: { after(fn: () => unknown): void }): void {
  const previous = process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
  process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = "1";
  t.after(() => {
    if (previous === undefined) delete process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
    else process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = previous;
  });
}

/**
 * What a visit says about its fingerprinting evidence on every channel a
 * reader uses: the three v1 loss lines, the r2 loss ledger and detector, the
 * fingerprint claim on the v1 wire and on the public r2 wire, and whether the
 * worker line survives the public r2 boundary.
 */
function fingerprintAccounting(visit: NodeScanMeasurementEnvelope) {
  const { result, measurement } = visit;
  assert.ok(measurement);
  const r2View = viewFromV2(
    toPublicScanReportR2(
      buildRuntimeScanReportV2R2(visit, "public-api", {
        SITE_BEHAVIOR_LAB_BUILD_COMMIT: "a".repeat(40)
      } as NodeJS.ProcessEnv)
    ),
    2
  );
  const v1Claim = buildReportFacts(viewFromV1Report(result)).display.claims["fingerprint-apis"];
  const r2Claim = buildReportFacts(r2View).display.claims["fingerprint-apis"];
  return {
    lines: {
      frame: result.warnings.includes(FINGERPRINT_OBSERVER_CAPTURE_LOSS_WARNING),
      listener: result.warnings.includes(FINGERPRINT_LISTENER_ATTRIBUTION_LOSS_WARNING),
      workerRealm: result.warnings.includes(FINGERPRINT_WORKER_REALM_CAPTURE_LOSS_WARNING)
    },
    losses: measurement.measurement.qualityFacts.captureLoss
      .filter((loss) => loss.detail === "fingerprint-observer")
      .map((loss) => [loss.phaseId, loss.kind, loss.count]),
    detector: measurement.measurement.detectors["fingerprint-heuristics"],
    heuristics: (result.fingerprintDetections ?? []).map((detection) => detection.heuristic).sort(),
    v1Benchmark: v1Claim.benchmarkAllowed,
    r2Benchmark: r2Claim.benchmarkAllowed,
    r2WorkerLine: r2View.runs[0].warnings.includes(FINGERPRINT_WORKER_REALM_CAPTURE_LOSS_WARNING),
    // fingerprint-observer@10: shared workers that ended at once, on their
    // own line and under their own detail.
    sharedEndedLines: result.warnings.filter((warning) => warning.includes(SHARED_WORKER_ENDED_AT_ONCE_WARNING_FRAGMENT)),
    sharedEndedLosses: measurement.measurement.qualityFacts.captureLoss
      .filter((loss) => loss.detail === FINGERPRINT_SHARED_WORKER_ENDED_DETAIL)
      .map((loss) => [loss.family, loss.phaseId, loss.kind, loss.count]),
    r2Notes: runCensorshipNotes(r2View.runs[0]).join(" "),
    // What the report page and its print view show of the run: the public r2
    // report's own lines and its run-quality line.
    r2Warnings: r2View.runs[0].warnings,
    r2Quality: runQualitySummary(r2View.runs[0])
  };
}

/** The scanner's default, and its test-only switch that leaves shared workers as they were through fingerprint-observer@9. */
const ATTACHER_ARMS = [
  { name: "on", sharedWorkerAttacherDisabledForTests: false },
  { name: "off", sharedWorkerAttacherDisabledForTests: true }
] as const;

/**
 * The scanner races the automation layer for each shared worker: the
 * attacher's hold at the main script races the layer's own release of the
 * worker, and a worker that ends at once can end before the attacher, or
 * with it off the channel's discovery, sees its target. On a laptop the
 * scanner almost never loses; on CI runners it loses often enough to fail a
 * test that needs it to win (2026-10-28: a different such test failed in
 * each of several runs, of 766554f4 and its successors). Such a test
 * therefore tries its visit up to SHARED_HOLD_TRIES times. A try the scanner
 * lost must report the worker honestly (`lost` asserts the test's own form
 * of that), only a try it won is held to the test's own assertions, and a
 * test whose every try was lost fails, so the scanner must still win.
 */
const SHARED_HOLD_TRIES = 4;

/** Every reason the attacher can give for a late worker; a new reason must be added here. */
const DOCUMENTED_LATE_REASONS: Readonly<Record<SharedWorkerLateReason, true>> = {
  "other-script": true,
  "other-pause": true,
  "ran-before-breakpoint": true,
  "running-at-attach": true,
  "resumed-while-held": true
};

function documentedLateReason(reason: SharedWorkerLateReason | null): boolean {
  return reason !== null && DOCUMENTED_LATE_REASONS[reason] === true;
}

async function untilSharedWorkerRaceWon<T>(
  t: TestContext,
  visit: () => Promise<T>,
  won: (value: T) => boolean,
  lost: (value: T) => void
): Promise<T> {
  for (let tryNumber = 1; tryNumber <= SHARED_HOLD_TRIES; tryNumber += 1) {
    const value = await visit();
    if (won(value)) return value;
    lost(value);
    t.diagnostic(`the scanner lost its race with a shared worker on try ${tryNumber}`);
  }
  assert.fail(`the scanner lost its race with a shared worker on every one of ${SHARED_HOLD_TRIES} tries`);
}

/** The hold's race: won when no shared worker of the visit was late, each late one with a documented reason. */
function untilSharedWorkersHeld<T>(
  t: TestContext,
  visit: () => Promise<T>,
  channelsOf: (value: T) => readonly EstablishedWorkerRealmChannelForTests[],
  lost: (value: T) => void
): Promise<T> {
  return untilSharedWorkerRaceWon(
    t,
    visit,
    (value) => {
      const late = channelsOf(value).flatMap((channel) =>
        (channel.sharedWorkerVisit?.workers() ?? []).filter((worker) => worker.hold === "late")
      );
      for (const worker of late) {
        assert.ok(documentedLateReason(worker.lateReason), `${worker.url}: late for ${worker.lateReason}`);
      }
      return late.length === 0;
    },
    lost
  );
}

/**
 * The race of a shared worker that ends at once: won when the attacher saw
 * its one worker end, never reached, within the bound. A try it lost must
 * not report a worker ended at once, and must count a shared worker any part
 * of the visit saw as an unread realm.
 */
function sawSharedWorkerEndAtOnce(channel: EstablishedWorkerRealmChannelForTests | null): boolean {
  const workers = channel?.sharedWorkerVisit?.workers() ?? [];
  return (
    workers.length === 1 &&
    workers[0].hold === "pending" &&
    workers[0].endedUnreached &&
    workers[0].lifetimeMs !== null &&
    workers[0].lifetimeMs <= SHARED_WORKER_ENDED_AT_ONCE_MS
  );
}

function assertMissedEndAtOnceHonestly(
  channel: EstablishedWorkerRealmChannelForTests | null,
  accounting: ReturnType<typeof fingerprintAccounting>
): void {
  assert.deepEqual(accounting.sharedEndedLines, [], "a worker not seen to end at once is never reported so");
  const seen = (channel?.sharedWorkerVisit?.workers().length ?? 0) + (channel?.session.discoveredSharedWorkerCount() ?? 0);
  assert.equal(accounting.lines.workerRealm, seen > 0, `a shared worker the visit saw ${seen} time(s) is unread when it did not end at once`);
}

/**
 * Design test 6. Chromium does not stop a worker at `terminate()`: it lets
 * the running task go on for about two seconds, then ends it, and the task's
 * closed snapshot is still delivered as it ends (measured on this shell: the
 * snapshot and the detach arrive together about 2,030 ms after the
 * terminate). Until then the terminating worker answers no DevTools command,
 * so the readout barrier goes unanswered. A terminate therefore costs
 * evidence only when a read falls inside that window.
 *
 * Here the page starts a worker just before the final read, the worker
 * fingerprints and stays inside a ten-second task, and the read is taken
 * while that task runs: once with the page terminating the worker on its
 * message, once with the worker left running. Either way its last word at
 * the read is "open" and no closed snapshot arrives within the drain, so the
 * realm is unread: the visit carries the worker line, one loss unit and a
 * partial detector, and neither wire may present the fingerprint claim as a
 * clean measurement.
 *
 * The companions are read: a worker the page terminates long before the read
 * while its 800 ms task still runs (the design's case, which the design
 * expected to be cut off), and one that ends the task that fingerprinted
 * before it tells the page.
 */
test("a worker terminated or still running mid-task at the read is one unread realm on every channel", { timeout: 90_000 }, async (t) => {
  withConsentVerification(t);
  const { port } = await startWorkerPage(t, {
    page: `<!doctype html><title>Worker mid-task</title><main><p>Ordinary public page.</p></main>
      <script>
        window.startWorker = (script, terminate) =>
          new Promise((resolve) => {
            const worker = new Worker(script);
            worker.onmessage = () => {
              if (terminate) worker.terminate();
              resolve();
            };
          });
        const onLoad = location.hostname.split(".")[1];
        if (onLoad === "busy-task" || onLoad === "after-task") startWorker("/" + onLoad + ".js", true);
      </script>`,
    scripts: {
      "/long-task.js": `${CANVAS_READ_SOURCE} postMessage("read"); const until = Date.now() + 10000; while (Date.now() < until) {}`,
      "/busy-task.js": `${CANVAS_READ_SOURCE} postMessage("read"); const until = Date.now() + 800; while (Date.now() < until) {}`,
      "/after-task.js": `${CANVAS_READ_SOURCE} setTimeout(() => postMessage("read"), 0);`
    }
  });

  for (const terminate of [true, false]) {
    const label = terminate ? "terminated at the read" : "running at the read";
    const midTask = fingerprintAccounting(
      await scanSiteWithMeasurement(
        { url: `http://www.long-task-${String(terminate)}.com/`, device: "desktop", gpcEnabled: false, consentMode: "observe" },
        {
          ...scanOptions(port),
          duringSubjectStateReadsForTests: async (page) => {
            await page.evaluate(
              (terminateWorker) =>
                (
                  window as unknown as { startWorker(script: string, terminate: boolean): Promise<void> }
                ).startWorker("/long-task.js", terminateWorker),
              terminate
            );
          }
        }
      )
    );
    assert.deepEqual(midTask.lines, { frame: false, listener: false, workerRealm: true }, label);
    assert.deepEqual(midTask.losses, [[0, "dropped", 1]], `${label}: exactly the one unread realm is the loss`);
    assert.deepEqual(
      midTask.detector,
      { version: midTask.detector.version, status: "partial", reason: "scan-failed", phaseId: 0 },
      label
    );
    assert.deepEqual(midTask.heuristics, [], `${label}: the worker's open task was never read`);
    assert.equal(midTask.v1Benchmark, false, `${label}: the v1 wire must not present a clean fingerprint claim`);
    assert.equal(midTask.r2Benchmark, false, `${label}: the r2 wire must not present a clean fingerprint claim`);
    assert.equal(midTask.r2WorkerLine, true, `${label}: the admitted worker line survives the public r2 boundary verbatim`);
  }

  for (const host of ["busy-task", "after-task"]) {
    const read = fingerprintAccounting(
      await scanSiteWithMeasurement(
        { url: `http://www.${host}.com/`, device: "desktop", gpcEnabled: false, consentMode: "observe" },
        scanOptions(port)
      )
    );
    assert.deepEqual(read.lines, { frame: false, listener: false, workerRealm: false }, host);
    assert.deepEqual(read.losses, [], host);
    assert.equal(read.detector.status, "complete", host);
    assert.deepEqual(read.heuristics, ["openwpm-canvas-v1"], host);
    assert.equal(read.v1Benchmark, true, host);
    assert.equal(read.r2Benchmark, true, host);
  }
});

/**
 * The October news sweep's commonest worker loss, end to end. After load the
 * page starts a navigation that never commits (a 204 the test holds), which
 * holds the owner read's frame tree as a news page's busy main thread does,
 * and starts one worker that does its one job and ends itself before the
 * test answers the navigation, so the worker can never vouch for its owner.
 * Through fingerprint-observer@8 such a worker was an unread realm whatever
 * it did. One that recorded nothing now costs nothing: the visit reads clean.
 * One that drew and read a canvas first is still one unread realm, with the
 * worker line and a partial detector, and its readback is never credited to
 * the page, since nothing shows whose it was. The test answers the navigation
 * half a second after the worker's beacon. The quiet visit cannot tell a race
 * it won from one that never happened; the canvas visit can, since a worker
 * that vouched would have its readback credited, so a machine slow enough to
 * let the vouch win fails that visit loudly.
 */
test("a worker that ends before it can vouch for its owner costs nothing when it recorded nothing, and one unread realm when it fingerprinted", { timeout: 90_000 }, async (t) => {
  withConsentVerification(t);
  const visit = async (script: "quiet" | "fingerprints") => {
    const { port, done, releaseGo } = await startWorkerPage(t, {
      page: `<!doctype html><title>Short-lived worker</title><main><p>Ordinary public page.</p></main>
        <script>
          addEventListener("load", () => setTimeout(() => {
            location.href = "/go";
            new Worker("/${script}.js");
          }, 0));
        </script>`,
      scripts: {
        "/quiet.js": `fetch(self.location.origin + "/done/quiet").finally(() => self.close());`,
        "/fingerprints.js": `${CANVAS_READ_SOURCE} fetch(self.location.origin + "/done/fingerprints").finally(() => self.close());`
      }
    });
    // The held navigation is answered once the worker has ended, and never
    // later than the fallback, so a worker that never runs fails the
    // assertions below instead of hanging the visit.
    const fallback = setTimeout(releaseGo, 15_000);
    const poll = setInterval(() => {
      if (!done.includes(script)) return;
      clearInterval(poll);
      setTimeout(releaseGo, 500);
    }, 20);
    t.after(() => {
      clearTimeout(fallback);
      clearInterval(poll);
    });
    let established: EstablishedWorkerRealmChannelForTests | null = null;
    const accounting = fingerprintAccounting(
      await scanSiteWithMeasurement(
        { url: `http://www.${script}-short-lived.com/`, device: "desktop", gpcEnabled: false, consentMode: "observe" },
        {
          ...scanOptions(port),
          onWorkerRealmChannelEstablishedForTests: (channel) => {
            established = channel;
          }
        }
      )
    );
    assert.deepEqual(done, [script], `${script}: the worker ran`);
    assert.ok(established);
    assert.deepEqual((established as EstablishedWorkerRealmChannelForTests).fingerprintInstallDiagnostics(), {
      installedWorkerCount: 1,
      installFailedWorkerCount: 0
    });
    return accounting;
  };

  const quiet = await visit("quiet");
  assert.deepEqual(quiet.lines, { frame: false, listener: false, workerRealm: false }, "a worker that recorded nothing is no loss");
  assert.deepEqual(quiet.losses, []);
  assert.equal(quiet.detector.status, "complete");
  assert.equal(quiet.v1Benchmark, true);
  assert.equal(quiet.r2Benchmark, true);

  const fingerprints = await visit("fingerprints");
  assert.deepEqual(fingerprints.lines, { frame: false, listener: false, workerRealm: true });
  assert.deepEqual(fingerprints.losses, [[0, "dropped", 1]], "the worker that fingerprinted is the one unread realm");
  assert.deepEqual(
    fingerprints.detector,
    { version: fingerprints.detector.version, status: "partial", reason: "scan-failed", phaseId: 0 }
  );
  assert.deepEqual(fingerprints.heuristics, [], "an unscoped worker's canvas readback is never credited to the page");
  assert.equal(fingerprints.v1Benchmark, false);
  assert.equal(fingerprints.r2Benchmark, false);
});

/**
 * Design test 14, and the owner's rule that a page which ran code in a realm
 * the observer cannot see never reads clean, with the shared-worker attacher
 * on and off. On (fingerprint-observer@10), the browser's attacher holds the
 * shared worker at its main script, the observer is installed there, and the
 * worker's canvas readback reads into the report as a dedicated worker's
 * does, with no loss. Off, as through @9, nothing of it is observed, and the
 * channel's discovery turns it into one unread realm on every channel a
 * reader uses.
 */
test("a page's shared worker is read into the report when the attacher holds it, and is one unread realm on every channel without it", { timeout: 150_000 }, async (t) => {
  withConsentVerification(t);
  const { port, done } = await startWorkerPage(t, {
    page: `<!doctype html><title>Shared worker</title><main><p>Ordinary public page.</p></main>
      <script>new SharedWorker("/shared.js").port.start();</script>`,
    scripts: {
      "/shared.js": `${CANVAS_READ_SOURCE} fetch(self.location.origin + "/done/shared");`
    }
  });
  const visit = async (arm: (typeof ATTACHER_ARMS)[number]) => {
    let established: EstablishedWorkerRealmChannelForTests | null = null;
    const accounting = fingerprintAccounting(
      await scanSiteWithMeasurement(
        { url: "http://www.shared-worker-page.com/", device: "desktop", gpcEnabled: false, consentMode: "observe" },
        {
          ...scanOptions(port),
          sharedWorkerAttacherDisabledForTests: arm.sharedWorkerAttacherDisabledForTests,
          onWorkerRealmChannelEstablishedForTests: (channel) => {
            established = channel;
          }
        }
      )
    );
    assert.ok(established, arm.name);
    return { accounting, channel: established as EstablishedWorkerRealmChannelForTests };
  };

  const on = await untilSharedWorkersHeld(
    t,
    () => {
      done.length = 0;
      return visit(ATTACHER_ARMS[0]);
    },
    (value) => [value.channel],
    (value) => {
      assert.deepEqual(value.accounting.lines, { frame: false, listener: false, workerRealm: true }, "a lost hold is one unread realm");
      assert.equal(value.accounting.detector.status, "partial");
    }
  );
  assert.deepEqual(done, ["shared"], "the shared worker ran");
  assert.equal(on.channel.session.discoveredSharedWorkerCount(), 1);
  assert.notEqual(on.channel.sharedWorkerVisit, null, "the visit registered with the browser's attacher");
  assert.deepEqual(on.channel.sharedFingerprintInstallDiagnostics(), {
    installedWorkerCount: 1,
    installFailedWorkerCount: 0,
    lateWorkerCount: 0
  });
  assert.deepEqual(on.accounting.lines, { frame: false, listener: false, workerRealm: false });
  assert.deepEqual([on.accounting.losses, on.accounting.sharedEndedLosses, on.accounting.sharedEndedLines], [[], [], []]);
  assert.deepEqual(on.accounting.detector, { version: on.accounting.detector.version, status: "complete", phaseId: 0 });
  assert.deepEqual(on.accounting.heuristics, ["openwpm-canvas-v1"], "the shared worker's canvas readback reaches the report");
  assert.equal(on.accounting.r2WorkerLine, false);

  done.length = 0;
  const off = await visit(ATTACHER_ARMS[1]);
  assert.deepEqual(done, ["shared"], "the shared worker ran again");
  assert.equal(off.channel.session.discoveredSharedWorkerCount(), 1);
  assert.equal(off.channel.sharedWorkerVisit, null, "with the attacher off the visit registers nothing");
  assert.deepEqual(off.accounting.lines, { frame: false, listener: false, workerRealm: true });
  assert.deepEqual(off.accounting.losses, [[0, "dropped", 1]]);
  assert.deepEqual(off.accounting.sharedEndedLines, [], "a worker that ran is never one that ended at once");
  assert.deepEqual(
    off.accounting.detector,
    { version: off.accounting.detector.version, status: "partial", reason: "scan-failed", phaseId: 0 }
  );
  assert.deepEqual(off.accounting.heuristics, [], "nothing inside a shared worker is observed");
  assert.equal(off.accounting.v1Benchmark, false);
  assert.equal(off.accounting.r2Benchmark, false);
  assert.equal(off.accounting.r2WorkerLine, true);
});

/**
 * Owner call 3, through the scanner, the real r2 builder and the store's v1
 * sanitizer. The page starts a blob shared worker from a frame and removes
 * the frame in the same task, so the browser ends the worker within a
 * millisecond of creating it, before the attacher reaches it, as the real
 * sites' never-ran workers end. Whether it ran is not known, so it is not an
 * unread realm: the visit carries its own line and no worker line, r2 records
 * the loss under its own detail and not the observer's, and the detector is
 * partial on that loss alone, which detector-obligations-v3 admits (the r2
 * build below throws for a report the evaluator refuses). Both wires still
 * withhold the fingerprint benchmark (owner call 3b), and the r2 reader's note
 * says what the line says. In a consent visit the worker ended before the
 * read just before the click, so that read records the loss at its phase and
 * the final read at its own, and the line is still one. With the attacher
 * off, the same worker is one unread realm from the channel's discovery, as
 * through @9.
 */
test("a shared worker that ends at once before the attacher reaches it has its own line and loss on every channel", { timeout: 240_000 }, async (t) => {
  withConsentVerification(t);
  const { port } = await startWorkerPage(t, {
    page: `<!doctype html><title>Shared worker ended at once</title><main><p>Ordinary public page.</p></main>
      <div id="onetrust-banner-sdk">
        <button id="onetrust-accept-btn-handler" onclick="document.cookie = 'cmp-choice=granted; path=/';">Accept all</button>
      </div>
      <script>
        const frame = document.createElement("iframe");
        document.documentElement.appendChild(frame);
        new frame.contentWindow.SharedWorker(URL.createObjectURL(new Blob(["onconnect = () => {};"], { type: "text/javascript" })), { name: "gone" });
        frame.remove();
      </script>`
  });
  const visit = async (arm: (typeof ATTACHER_ARMS)[number], consentMode: "observe" | "accept-all" = "observe") => {
    let established: EstablishedWorkerRealmChannelForTests | null = null;
    const envelope = await scanSiteWithMeasurement(
      { url: "http://www.shared-ended.com/", device: "desktop", gpcEnabled: false, consentMode },
      {
        ...scanOptions(port),
        sharedWorkerAttacherDisabledForTests: arm.sharedWorkerAttacherDisabledForTests,
        onWorkerRealmChannelEstablishedForTests: (channel) => {
          established = channel;
        }
      }
    );
    assert.ok(established, arm.name);
    return {
      envelope,
      accounting: fingerprintAccounting(envelope),
      channel: established as EstablishedWorkerRealmChannelForTests,
      stored: redactScanResultV1(envelope.result).report
    };
  };

  const endedAtOnceVisit = (consentMode: "observe" | "accept-all") =>
    untilSharedWorkerRaceWon(
      t,
      () => visit(ATTACHER_ARMS[0], consentMode),
      (value) => sawSharedWorkerEndAtOnce(value.channel),
      (value) => assertMissedEndAtOnceHonestly(value.channel, value.accounting)
    );
  const on = await endedAtOnceVisit("observe");
  const workers = on.channel.sharedWorkerVisit?.workers() ?? [];
  assert.equal(workers.length, 1, "the attacher saw the worker's target");
  assert.deepEqual(
    [workers[0].hold, workers[0].endedUnreached],
    ["pending", true],
    "it was never paused, and no script of it was seen"
  );
  const line = fingerprintSharedWorkersEndedAtOnceWarning(1);
  assert.equal(
    line,
    "The page started 1 shared worker that ended within 10 ms, before the fingerprint observer could reach it, so whether it ran any code is not known."
  );
  assert.deepEqual(on.accounting.sharedEndedLines, [line], `lifetime ${workers[0].lifetimeMs} ms by the attacher's clock`);
  assert.deepEqual(on.accounting.lines, { frame: true, listener: false, workerRealm: false });
  assert.deepEqual(on.accounting.sharedEndedLosses, [["fingerprinting", 0, "dropped", 1]]);
  assert.deepEqual(on.accounting.losses, [[0, "dropped", 1]], "the creator frame was removed before readout");
  assert.deepEqual(
    on.accounting.detector,
    { version: on.accounting.detector.version, status: "partial", reason: "scan-failed", phaseId: 0 }
  );
  assert.equal(on.accounting.v1Benchmark, false);
  assert.equal(on.accounting.r2Benchmark, false);
  assert.equal(on.accounting.r2WorkerLine, false);
  assert.match(
    on.accounting.r2Notes,
    /the page started 1 shared worker that ended within 10 ms, before the fingerprint observer could reach it, so whether it ran any code is not known/
  );
  assert.doesNotMatch(on.accounting.r2Notes, /could not read one or more Web Workers/);
  assert.ok(on.stored.warnings.includes(line), "the store's sanitizer admits the line");
  assert.equal(on.stored.warnings.includes(FINGERPRINT_WORKER_REALM_CAPTURE_LOSS_WARNING), false);
  // Both contexts say it: the fresh result (the scanner's own v1 result, and
  // the public r2 report the result page reads) and the saved, shared or
  // exported report (the store's sanitized v1 report), in the line the
  // report shows and in the run-quality line its page and print view show.
  assert.ok(on.accounting.r2Warnings.includes(line), "the public r2 report carries the line");
  assert.match(
    on.accounting.r2Quality,
    /^cut short: [^]*the page started 1 shared worker that ended within 10 ms, before the fingerprint observer could reach it, so whether it ran any code is not known/
  );
  for (const report of [on.envelope.result, on.stored]) {
    assert.match(
      runQualitySummary(viewFromV1Report(report).runs[0]),
      /^cut short: [^]*the page started one or more shared workers that ended within 10 ms, before the fingerprint observer could reach them, so the fingerprinting evidence is incomplete/
    );
  }

  const consent = await endedAtOnceVisit("accept-all");
  const consentPhase = consent.envelope.measurement?.measurement.phases.find((phase) => phase.kind === "consent-interaction");
  assert.ok(consentPhase, "the consent phase must begin");
  assert.deepEqual(consent.accounting.sharedEndedLines, [line], "one line for the one worker both reads count");
  assert.deepEqual(consent.accounting.sharedEndedLosses, [
    ["fingerprinting", 0, "dropped", 1],
    ["fingerprinting", consentPhase.phaseId, "dropped", 1]
  ]);
  assert.deepEqual(consent.accounting.lines, { frame: true, listener: false, workerRealm: false });
  assert.deepEqual(consent.accounting.losses, [[0, "dropped", 1]],
    "the page removed the creator frame during passive load, before the consent click");
  assert.deepEqual(
    consent.accounting.detector,
    { version: consent.accounting.detector.version, status: "partial", reason: "scan-failed", phaseId: consentPhase.phaseId }
  );
  assert.equal(consent.accounting.r2Benchmark, false);

  // With the attacher off only the channel's discovery can see the worker,
  // and it can miss one that ends this fast: such a try records nothing.
  const off = await untilSharedWorkerRaceWon(
    t,
    () => visit(ATTACHER_ARMS[1]),
    (value) => value.channel.session.discoveredSharedWorkerCount() === 1,
    (value) => assertMissedEndAtOnceHonestly(value.channel, value.accounting)
  );
  assert.deepEqual(off.accounting.sharedEndedLines, []);
  assert.deepEqual(off.accounting.sharedEndedLosses, []);
  assert.deepEqual(off.accounting.lines, { frame: true, listener: false, workerRealm: true });
  assert.deepEqual(off.accounting.losses, [[0, "dropped", 1]], "without the attacher it is unread from discovery");
  assert.equal(off.accounting.detector.status, "partial");
});

/**
 * V4: the attacher changes the shared worker's fingerprint evidence and
 * nothing else. One page sets a cookie and a storage key, loads a third-party
 * image, reads a canvas in its frame, and starts a dedicated worker that reads
 * a canvas and a shared worker that reads WebGL. With the attacher on and off,
 * every other evidence family, every other detector, every loss outside the
 * fingerprinting family and the dedicated worker's install and attach counts
 * are the same, compared without the request ids and start times every two
 * visits differ in. The fingerprint evidence differs by the shared worker's
 * reads alone: the frame's and the dedicated worker's are in both.
 */
test("the shared-worker attacher changes the shared worker's fingerprint evidence and nothing else", { timeout: 180_000 }, async (t) => {
  withConsentVerification(t);
  const pageCanvas =
    "const canvas = document.createElement('canvas'); canvas.width = 200; canvas.height = 60; " +
    "canvas.getContext('2d').fillText('abcdefghijklmnopqrstuvwxyz0123', 2, 20); canvas.toDataURL();";
  const { port } = await startWorkerPage(t, {
    page: `<!doctype html><title>Every family</title><main><p>Ordinary public page.</p></main>
      <img src="http://pixel.v4-third-party.net/p.gif" alt="">
      <script>
        document.cookie = "visit=1; path=/";
        localStorage.setItem("seen", "1");
        ${pageCanvas}
        new Worker("/dedicated.js");
        new SharedWorker("/shared.js").port.start();
      </script>`,
    scripts: { "/dedicated.js": CANVAS_READ_SOURCE, "/shared.js": WEBGL_READ_SOURCE }
  });
  const visit = async (arm: (typeof ATTACHER_ARMS)[number]) => {
    let established: EstablishedWorkerRealmChannelForTests | null = null;
    const envelope = await scanSiteWithMeasurement(
      { url: "http://www.every-family.com/", device: "desktop", gpcEnabled: false, consentMode: "observe" },
      {
        ...scanOptions(port),
        sharedWorkerAttacherDisabledForTests: arm.sharedWorkerAttacherDisabledForTests,
        onWorkerRealmChannelEstablishedForTests: (channel) => {
          established = channel;
        }
      }
    );
    assert.ok(established, arm.name);
    const channel = established as EstablishedWorkerRealmChannelForTests;
    const { result, measurement } = envelope;
    assert.ok(measurement);
    const sorted = <T>(values: readonly T[]) => values.map((value) => JSON.stringify(value)).sort();
    const { fingerprintEvents, fingerprintDetections, requests, ...otherEvidence } = measurement.evidence;
    const { fingerprintEvents: v1Events, fingerprintDetections: v1Detections, requests: v1Requests } = result;
    return {
      same: {
        requests: sorted(requests.map(({ id: _id, startedAtMs: _startedAtMs, ...request }) => request)),
        otherEvidence,
        v1Requests: sorted(v1Requests.map(({ id: _id, startedAtMs: _startedAtMs, ...request }) => request)),
        v1Cookies: result.cookies,
        v1Storage: result.storage,
        v1Domains: sorted(result.domains),
        v1Other: [result.cnameCloaks, result.pixelEvents, result.privacyPolicy, result.consentInteraction],
        otherLines: result.warnings.filter(
          (warning) => warning !== FINGERPRINT_WORKER_REALM_CAPTURE_LOSS_WARNING
        ),
        otherLosses: measurement.measurement.qualityFacts.captureLoss.filter((loss) => loss.family !== "fingerprinting"),
        otherDetectors: Object.entries(measurement.measurement.detectors).filter(([id]) => id !== "fingerprint-heuristics"),
        phases: measurement.measurement.phases.map((phase) => phase.kind),
        dedicated: {
          install: channel.fingerprintInstallDiagnostics(),
          attached: channel.session.attachCounts().attachedDedicatedWorkerCount,
          nested: channel.session.attachCounts().attachedNestedDedicatedWorkerCount
        }
      },
      fingerprint: {
        events: sorted(fingerprintEvents),
        detections: sorted(fingerprintDetections),
        v1Events: sorted(v1Events),
        v1Detections: sorted(v1Detections ?? [])
      },
      detector: measurement.measurement.detectors["fingerprint-heuristics"].status,
      losses: measurement.measurement.qualityFacts.captureLoss
        .filter((loss) => loss.family === "fingerprinting")
        .map((loss) => [loss.detail, loss.count]),
      channel
    };
  };

  const on = await untilSharedWorkersHeld(
    t,
    () => visit(ATTACHER_ARMS[0]),
    (value) => [value.channel],
    (value) => assert.deepEqual([value.detector, value.losses], ["partial", [["fingerprint-observer", 1]]], "a lost hold is one unread realm")
  );
  const off = await visit(ATTACHER_ARMS[1]);
  assert.deepEqual(on.same, off.same);
  assert.deepEqual(on.same.dedicated, { install: { installedWorkerCount: 1, installFailedWorkerCount: 0 }, attached: 1, nested: 0 });
  // v1 carries the cookie and the storage key with their names redacted; r2 names them.
  assert.deepEqual([on.same.v1Cookies.length, on.same.v1Storage.length], [1, 1], "the cookie and storage families are populated");
  assert.ok(on.same.otherEvidence.cookiesFinal.some((cookie) => cookie.name === "visit"));
  assert.ok(on.same.otherEvidence.storageFinal.some((entry) => entry.key === "seen"));
  assert.ok(
    on.same.requests.some((request) => request.includes("pixel.v4-third-party.net")),
    "the request family holds the third-party image"
  );

  // The fingerprint evidence: the frame's and the dedicated worker's in both,
  // the shared worker's WebGL reads only with the attacher on.
  const apis = (events: string[]) => events.map((event) => (JSON.parse(event) as { api: string }).api).sort();
  assert.deepEqual(apis(off.fingerprint.v1Events), ["canvas.getImageData", "canvas.toDataURL"]);
  assert.deepEqual(apis(on.fingerprint.v1Events), [
    "canvas.getImageData",
    "canvas.toDataURL",
    "webgl.getParameter.UNMASKED_RENDERER_WEBGL",
    "webgl.readPixels"
  ]);
  for (const kind of ["events", "detections", "v1Events", "v1Detections"] as const) {
    for (const entry of off.fingerprint[kind]) assert.ok(on.fingerprint[kind].includes(entry), `${kind}: ${entry}`);
  }
  const heuristics = (detections: string[]) =>
    detections.map((detection) => (JSON.parse(detection) as { heuristic: string }).heuristic).sort();
  assert.deepEqual(heuristics(off.fingerprint.v1Detections), ["openwpm-canvas-v1"]);
  assert.deepEqual(heuristics(on.fingerprint.v1Detections), ["openwpm-canvas-v1", "webgl-entropy-read-v1"]);
  const webgl = on.fingerprint.v1Detections
    .map((detection) => JSON.parse(detection) as { heuristic: string; evidence: { parameters?: string[] } })
    .find((detection) => detection.heuristic === "webgl-entropy-read-v1");
  assert.deepEqual(webgl?.evidence.parameters, ["webgl.getParameter.UNMASKED_RENDERER_WEBGL"]);
  assert.deepEqual([on.detector, on.losses], ["complete", []]);
  assert.deepEqual([off.detector, off.losses], ["partial", [["fingerprint-observer", 1]]]);
});

/**
 * V6 through the scanner: two concurrent visits in the one shared browser,
 * each with a shared worker of its own, one reading a canvas and one WebGL.
 * Both register with the browser's one attacher, which hands each attach to
 * the visit whose browser context it is, so each report reads its own worker
 * and never the other's.
 */
test("two concurrent visits in one browser each read only their own shared worker", { timeout: 150_000 }, async (t) => {
  withConsentVerification(t);
  const { port } = await startWorkerPage(t, {
    page: `<!doctype html><title>Concurrent shared workers</title><main><p>Ordinary public page.</p></main>
      <script>new SharedWorker(location.hostname.startsWith("www.canvas") ? "/canvas-shared.js" : "/webgl-shared.js").port.start();</script>`,
    scripts: { "/canvas-shared.js": CANVAS_READ_SOURCE, "/webgl-shared.js": WEBGL_READ_SOURCE }
  });
  let channels = new Map<string, EstablishedWorkerRealmChannelForTests>();
  const visit = (host: string) =>
    scanSiteWithMeasurement(
      { url: `http://${host}/`, device: "desktop", gpcEnabled: false, consentMode: "observe" },
      {
        ...scanOptions(port),
        onWorkerRealmChannelEstablishedForTests: (channel) => {
          channels.set(host, channel);
        }
      }
    );
  const read = (envelope: NodeScanMeasurementEnvelope) => ({
    apis: envelope.result.fingerprintEvents.map((event) => event.api).sort(),
    detector: envelope.measurement?.measurement.detectors["fingerprint-heuristics"].status,
    losses: envelope.measurement?.measurement.qualityFacts.captureLoss.filter((loss) => loss.family === "fingerprinting")
  });
  const hosts = ["www.canvas-concurrent.com", "www.webgl-concurrent.com"] as const;
  const [canvasVisit, webglVisit] = await untilSharedWorkersHeld(
    t,
    () => {
      channels = new Map();
      return Promise.all(hosts.map((host) => visit(host)));
    },
    () => hosts.map((host) => channels.get(host)).filter((channel) => channel !== undefined),
    (envelopes) => {
      // Each visit whose worker the attacher lost reads its own unread realm.
      hosts.forEach((host, index) => {
        if ((channels.get(host)?.sharedWorkerVisit?.workers() ?? []).some((worker) => worker.hold === "late")) {
          assert.equal(read(envelopes[index]).detector, "partial", `${host}: a lost hold leaves the evidence incomplete`);
        }
      });
    }
  );
  assert.deepEqual(read(canvasVisit), { apis: ["canvas.getImageData"], detector: "complete", losses: [] });
  assert.deepEqual(read(webglVisit), {
    apis: ["webgl.getParameter.UNMASKED_RENDERER_WEBGL", "webgl.readPixels"],
    detector: "complete",
    losses: []
  });
  for (const host of ["www.canvas-concurrent.com", "www.webgl-concurrent.com"]) {
    const channel = channels.get(host);
    assert.ok(channel, host);
    assert.equal(channel.sharedWorkerVisit?.workers().length, 1, `${host} was handed its own worker only`);
    assert.deepEqual(channel.sharedFingerprintInstallDiagnostics(), {
      installedWorkerCount: 1,
      installFailedWorkerCount: 0,
      lateWorkerCount: 0
    });
  }
});

/**
 * Make every frame's fingerprint snapshot read at the final freeze reject, as
 * it does for a frame whose document is replaced mid-read, and count them.
 * The page cannot do this itself: the snapshot accessor is not configurable.
 */
function rejectFingerprintFrameReads(page: Page, rejected: { count: number }): void {
  for (const frame of page.frames()) {
    const evaluate = frame.evaluate.bind(frame) as (fn: unknown, arg?: unknown) => Promise<unknown>;
    Object.defineProperty(frame, "evaluate", {
      configurable: true,
      writable: true,
      value: (fn: unknown, arg?: unknown) => {
        if (!String(fn).includes("__siteBehaviorLabFingerprintSnapshot")) return evaluate(fn, arg);
        rejected.count += 1;
        return Promise.reject(new Error("Execution context was destroyed, most likely because of a navigation"));
      }
    });
  }
}

/**
 * No frame is readable at the final read, and a dedicated worker realm is.
 * The worker's canvas readback publishes, so the detector reported activity:
 * recorded failed beside that evidence, the r2 evaluator refused the report
 * and the whole public scan failed. With no realm read at all the detector
 * still fails, and nothing publishes beside it.
 */
test("unreadable frames beside a read worker realm publish a partial detector; with no realm read it stays failed", { timeout: 90_000 }, async (t) => {
  withConsentVerification(t);
  const { port, done } = await startWorkerPage(t, {
    page: `<!doctype html><title>Unreadable frames</title><main><p>Ordinary public page.</p></main>
      <script>new Worker("/canvas.js");</script>`,
    scripts: { "/canvas.js": `${CANVAS_READ_SOURCE} fetch(self.location.origin + "/done/canvas");` }
  });

  const readRejections = { count: 0 };
  const workerRead = fingerprintAccounting(
    await scanSiteWithMeasurement(
      { url: "http://www.unreadable-frames.com/", device: "desktop", gpcEnabled: false, consentMode: "observe" },
      { ...scanOptions(port), duringSubjectStateReadsForTests: async (page) => rejectFingerprintFrameReads(page, readRejections) }
    )
  );
  assert.equal(readRejections.count, 1, "the one frame's final fingerprint read must be the one refused");
  assert.deepEqual(workerRead.heuristics, ["openwpm-canvas-v1"], "the worker's canvas readback is kept");
  assert.deepEqual(workerRead.detector, {
    version: DETECTOR_VERSIONS["fingerprint-heuristics"],
    status: "partial",
    reason: "scan-failed",
    phaseId: 0
  });
  assert.deepEqual(workerRead.lines, { frame: true, listener: false, workerRealm: false });
  assert.deepEqual(workerRead.losses, [[0, "dropped", 1]], "the one unreadable frame is the loss");
  assert.equal(workerRead.v1Benchmark, false);
  assert.equal(workerRead.r2Benchmark, false);

  const noRealmRejections = { count: 0 };
  const noRealmRead = fingerprintAccounting(
    await scanSiteWithMeasurement(
      { url: "http://www.unreadable-frames-no-channel.com/", device: "desktop", gpcEnabled: false, consentMode: "observe" },
      {
        ...scanOptions(port),
        forceWorkerRealmChannelUnavailableForTests: true,
        duringSubjectStateReadsForTests: async (page) => rejectFingerprintFrameReads(page, noRealmRejections)
      }
    )
  );
  assert.deepEqual(done, ["canvas", "canvas"], "the worker ran in both visits");
  assert.equal(noRealmRejections.count, 1);
  assert.deepEqual(noRealmRead.heuristics, []);
  assert.deepEqual(noRealmRead.detector, {
    version: DETECTOR_VERSIONS["fingerprint-heuristics"],
    status: "failed",
    reason: "engine-unavailable",
    phaseId: 0
  });
  assert.deepEqual(noRealmRead.lines, { frame: true, listener: false, workerRealm: true });
  assert.deepEqual(noRealmRead.losses, [[0, "dropped", 2]], "the unreadable frame and the unread realm");
});

/** Design test 4, end to end: a nested worker is observed in its own realm and costs nothing. */
test("a worker started by another worker is read into the report with no loss", { timeout: 60_000 }, async (t) => {
  withConsentVerification(t);
  const { port } = await startWorkerPage(t, {
    page: `<!doctype html><title>Nested worker</title><main><p>Ordinary public page.</p></main>
      <script>new Worker("/parent.js");</script>`,
    scripts: {
      "/parent.js": `new Worker(URL.createObjectURL(new Blob([${JSON.stringify(CANVAS_READ_SOURCE)}], { type: "text/javascript" })));`
    }
  });
  let established: EstablishedWorkerRealmChannelForTests | null = null;
  const accounting = fingerprintAccounting(
    await scanSiteWithMeasurement(
      { url: "http://www.nested-worker.com/", device: "desktop", gpcEnabled: false, consentMode: "observe" },
      {
        ...scanOptions(port),
        onWorkerRealmChannelEstablishedForTests: (channel) => {
          established = channel;
        }
      }
    )
  );
  assert.ok(established);
  const channel = established as EstablishedWorkerRealmChannelForTests;
  assert.equal(channel.session.attachCounts().attachedNestedDedicatedWorkerCount, 1);
  assert.deepEqual(channel.fingerprintInstallDiagnostics(), { installedWorkerCount: 2, installFailedWorkerCount: 0 });
  assert.deepEqual(accounting.heuristics, ["openwpm-canvas-v1"]);
  assert.deepEqual(accounting.lines, { frame: false, listener: false, workerRealm: false });
  assert.deepEqual(accounting.losses, []);
  assert.equal(accounting.detector.status, "complete");
});

/**
 * Design test 12, end to end. The first worker fingerprints and stays alive;
 * the test drops the channel once it is installed and has done its work, then
 * lets the page start a second worker. The first can no longer be read (its
 * later emissions have nowhere to go), and the second was never attached; the
 * browser-side witness still saw it. Two unread realms, never a clean run.
 */
test("a channel dropped mid-scan leaves its live worker and the next one unread in the report", { timeout: 60_000 }, async (t) => {
  withConsentVerification(t);
  const { port, done, releaseGo } = await startWorkerPage(t, {
    page: `<!doctype html><title>Dropped channel</title><main><p>Ordinary public page.</p></main>
      <script>
        (async () => {
          new Worker("/first.js");
          await fetch("/go");
          new Worker("/late.js");
        })();
      </script>`,
    scripts: {
      "/first.js": `${CANVAS_READ_SOURCE} fetch(self.location.origin + "/done/first");`,
      "/late.js": `${CANVAS_READ_SOURCE} fetch(self.location.origin + "/done/late");`
    }
  });
  let poll: ReturnType<typeof setInterval> | null = null;
  // A hook that never fires must fail the assertions below, not hang the
  // page on its held request.
  const fallback = setTimeout(releaseGo, 15_000);
  t.after(() => {
    clearTimeout(fallback);
    if (poll) clearInterval(poll);
  });
  let dropped = false;
  const accounting = fingerprintAccounting(
    await scanSiteWithMeasurement(
      { url: "http://www.dropped-channel.com/", device: "desktop", gpcEnabled: false, consentMode: "observe" },
      {
        ...scanOptions(port),
        onWorkerRealmChannelEstablishedForTests: ({ session, fingerprintInstallDiagnostics }) => {
          poll = setInterval(() => {
            if (fingerprintInstallDiagnostics().installedWorkerCount < 1 || !done.includes("first")) return;
            if (poll) clearInterval(poll);
            poll = null;
            session.close();
            dropped = true;
            releaseGo();
          }, 20);
        }
      }
    )
  );
  assert.equal(dropped, true, "the channel must have been dropped after the first worker was installed");
  assert.deepEqual(done.sort(), ["first", "late"], "both workers ran");
  assert.deepEqual(accounting.lines, { frame: false, listener: false, workerRealm: true });
  assert.deepEqual(accounting.losses, [[0, "dropped", 2]]);
  assert.equal(accounting.detector.status, "partial");
  assert.equal(accounting.v1Benchmark, false);
  assert.equal(accounting.r2Benchmark, false);
});

/**
 * Design test 12's companion. With no channel at all, every worker the
 * browser witnessed is unread, and the GPC arm's own witness term, which
 * reads the same browser-side counter, still discloses both workers as
 * unverified.
 */
test("with no worker realm channel, every witnessed worker is unread, and the GPC arm still discloses them", { timeout: 60_000 }, async (t) => {
  withConsentVerification(t);
  const { port, done } = await startWorkerPage(t, {
    page: `<!doctype html><title>No channel</title><main><p>Ordinary public page.</p></main>
      <script>new Worker("/a.js"); new Worker("/b.js");</script>`,
    scripts: {
      "/a.js": `${CANVAS_READ_SOURCE} fetch(self.location.origin + "/done/a");`,
      "/b.js": `fetch(self.location.origin + "/done/b");`
    }
  });
  let established = false;
  const visit = await scanSiteWithMeasurement(
    { url: "http://www.no-channel.com/", device: "desktop", gpcEnabled: true, consentMode: "observe" },
    {
      ...scanOptions(port),
      forceWorkerRealmChannelUnavailableForTests: true,
      onWorkerRealmChannelEstablishedForTests: () => {
        established = true;
      }
    }
  );
  const accounting = fingerprintAccounting(visit);
  assert.equal(established, false, "the channel must never have been established");
  assert.deepEqual(done.sort(), ["a", "b"], "both workers ran");
  assert.deepEqual(accounting.lines, { frame: false, listener: false, workerRealm: true });
  assert.deepEqual(accounting.losses, [[0, "dropped", 2]]);
  assert.equal(accounting.detector.status, "partial");
  assert.equal(visit.result.warnings.includes(GPC_WORKER_CAPTURE_LOSS_WARNING), true);
  assert.deepEqual(
    visit.measurement!.measurement.qualityFacts.captureLoss
      .filter((loss) => loss.family === "requests" && loss.phaseId === null && loss.detail === undefined)
      .map((loss) => loss.count),
    [2],
    "the GPC arm's witness term still counts both workers"
  );
});

/**
 * A worker still inside a task at the passive boundary, and finished by the
 * final read. r2 records the passive boundary's unread realm as that
 * boundary's loss, which censors the family, so the v1 line must be there
 * too, although the final read reads every worker: v1 withholds what r2
 * withholds.
 */
test("a worker unread only at the passive boundary still carries the worker line, so v1 withholds what r2 withholds", { timeout: 90_000 }, async (t) => {
  const { port } = await startWorkerPage(t, {
    page: `<!doctype html><title>Busy at the boundary</title><main><p>Ordinary public page.</p></main>`,
    scripts: {
      "/busy.js":
        `${CANVAS_READ_SOURCE} postMessage("read"); const until = Date.now() + 3000; while (Date.now() < until) {} ` +
        `setTimeout(() => postMessage("done"), 0);`
    }
  });
  const accounting = fingerprintAccounting(
    await scanSiteWithMeasurement(
      { url: "http://www.busy-boundary.com/", device: "desktop", gpcEnabled: false, consentMode: "accept-all" },
      {
        ...scanOptions(port),
        // Start the worker just before the passive boundary and return once
        // it has fingerprinted, so it is inside its long task at that read.
        beforePassiveShieldsBoundaryForTests: async (page) => {
          await page.evaluate(
            () =>
              new Promise<void>((resolve) => {
                const worker = new Worker("/busy.js");
                const finished = new Promise<void>((done) => {
                  worker.onmessage = (event) => {
                    if (event.data === "read") resolve();
                    else done();
                  };
                });
                (window as unknown as { __busyWorkerFinished: Promise<void> }).__busyWorkerFinished = finished;
              })
          );
        },
        // The final read waits for the task to have ended.
        duringSubjectStateReadsForTests: async (page) => {
          await page.evaluate(() => (window as unknown as { __busyWorkerFinished: Promise<void> }).__busyWorkerFinished);
        }
      }
    )
  );
  assert.deepEqual(
    accounting.losses,
    [[0, "dropped", 1]],
    "the passive boundary's unread realm is its loss, and the final read reads the worker"
  );
  assert.equal(accounting.detector.status, "partial");
  assert.equal(accounting.r2Benchmark, false);
  assert.deepEqual(accounting.lines, { frame: false, listener: false, workerRealm: true });
  assert.equal(accounting.v1Benchmark, false, "v1 must withhold the claim r2 withholds");
});

/**
 * r2 places each fingerprint detection and call count before or after the
 * consent click by differencing the passive boundary's record against the
 * final one, so it does so only when the passive boundary read every realm.
 * The shared worker here does nothing at all.
 *
 * With the attacher on (fingerprint-observer@10), the passive boundary reads
 * the shared worker like any realm, so the page's canvas detection is placed
 * at the passive phase whether the shared worker starts before the click,
 * from the click, or not at all, with no loss and the detector complete.
 *
 * With the attacher off, as through @9, a shared worker the page started by
 * then is never read, so in a consent visit it withholds every r2 fingerprint
 * detection and call count of the visit, the page's own included, while v1,
 * which has no phases, keeps them. The same page reads its canvas detection
 * at the passive phase without the shared worker, keeps it with the shared
 * worker when no consent phase begins, and keeps it when the click itself
 * starts the shared worker, which then marks the evidence incomplete at the
 * final read only.
 */
test("in a consent visit a shared worker started before the click is read when the attacher holds it, and without it withholds every r2 fingerprint detection, the page's own included", { timeout: 300_000 }, async (t) => {
  const pageCanvas =
    "const canvas = document.createElement('canvas'); canvas.width = 200; canvas.height = 60; " +
    "canvas.getContext('2d').fillText('abcdefghijklmnopqrstuvwxyz0123', 2, 20); canvas.toDataURL();";
  const { port } = await startWorkerPage(t, {
    page: `<!doctype html><title>Shared worker in a consent visit</title><main><p>Ordinary public page.</p></main>
      <div id="onetrust-banner-sdk">
        <button id="onetrust-accept-btn-handler"
          onclick="if (location.hostname.startsWith('www.click-shared')) new SharedWorker('/idle-shared.js').port.start();">
          Accept all
        </button>
      </div>
      <script>${pageCanvas} if (location.hostname.startsWith("www.with-shared")) new SharedWorker("/idle-shared.js").port.start();</script>`,
    scripts: { "/idle-shared.js": "onconnect = () => {};" }
  });
  let lastChannel: EstablishedWorkerRealmChannelForTests | null = null;
  const visit = async (host: string, consentMode: "accept-all" | "observe", arm: (typeof ATTACHER_ARMS)[number]) => {
    lastChannel = null;
    const { result, measurement } = await scanSiteWithMeasurement(
      { url: `http://${host}/`, device: "desktop", gpcEnabled: false, consentMode },
      {
        ...scanOptions(port),
        sharedWorkerAttacherDisabledForTests: arm.sharedWorkerAttacherDisabledForTests,
        onWorkerRealmChannelEstablishedForTests: (channel) => {
          lastChannel = channel;
        }
      }
    );
    assert.ok(measurement);
    return {
      v1: (result.fingerprintDetections ?? []).map((detection) => detection.heuristic),
      r2: measurement.evidence.fingerprintDetections.map((detection) => [detection.heuristic, detection.phaseId]),
      r2Events: measurement.evidence.fingerprintEvents.length,
      passiveLoss: measurement.measurement.qualityFacts.captureLoss.some(
        (loss) => loss.family === "fingerprinting" && loss.phaseId === 0 && loss.detail === "fingerprint-observer"
      ),
      laterLoss: measurement.measurement.qualityFacts.captureLoss.some(
        (loss) => loss.family === "fingerprinting" && loss.phaseId !== 0 && loss.detail === "fingerprint-observer"
      ),
      detector: measurement.measurement.detectors["fingerprint-heuristics"].status
    };
  };

  const [on, off] = ATTACHER_ARMS;
  const heldVisit = (host: string, consentMode: "accept-all" | "observe") =>
    untilSharedWorkersHeld(
      t,
      () => visit(host, consentMode, on),
      () => (lastChannel ? [lastChannel] : []),
      (value) => assert.equal(value.detector, "partial", `${host}: a lost hold leaves the evidence incomplete`)
    );
  for (const host of ["www.with-shared.com", "www.click-shared.com", "www.without-shared.com"]) {
    assert.deepEqual(
      await heldVisit(host, "accept-all"),
      {
        v1: ["openwpm-canvas-v1"],
        r2: [["openwpm-canvas-v1", 0]],
        r2Events: 1,
        passiveLoss: false,
        laterLoss: false,
        detector: "complete"
      },
      `${host}: with the attacher on, the shared worker is read at both boundaries and withholds nothing`
    );
  }
  assert.deepEqual((await heldVisit("www.with-shared-observe.com", "observe")).detector, "complete");

  const consentWithShared = await visit("www.with-shared.com", "accept-all", off);
  assert.deepEqual(consentWithShared, {
    v1: ["openwpm-canvas-v1"],
    r2: [],
    r2Events: 0,
    passiveLoss: true,
    laterLoss: true,
    detector: "partial"
  });
  const startedByClick = await visit("www.click-shared.com", "accept-all", off);
  assert.deepEqual(
    [startedByClick.r2, startedByClick.passiveLoss, startedByClick.laterLoss, startedByClick.detector],
    [[["openwpm-canvas-v1", 0]], false, true, "partial"],
    "a shared worker the click starts marks the final read incomplete and withholds nothing"
  );
  const consentWithout = await visit("www.without-shared.com", "accept-all", off);
  assert.deepEqual(consentWithout.r2, [["openwpm-canvas-v1", 0]]);
  assert.equal(consentWithout.passiveLoss, false);
  const observeWithShared = await visit("www.with-shared-observe.com", "observe", off);
  assert.deepEqual(observeWithShared.r2, [["openwpm-canvas-v1", 0]]);
  assert.equal(observeWithShared.detector, "partial");
});

/**
 * A consent click that leaves the recorded site leaves the state unread, and
 * the scan publishes the read taken just before the click in its place, on
 * both wires. Here that read is readable but incomplete: with the shared-worker
 * attacher off, the shared worker the page started is unread, which makes it
 * an incomplete boundary, while its one frame is read, so the page's canvas
 * readback publishes at the passive phase. Recorded failed beside that
 * evidence, the r2 evaluator refused the report (finding R5), so the whole
 * public scan failed. With the attacher on, the same read is complete and
 * publishes the same, and the detector is still partial, since the state is
 * lost. The same visit with a passive read that could read no frame
 * publishes nothing, and the detector stays failed.
 */
test("a consent click that leaves the site after a readable but incomplete passive read publishes a partial detector", { timeout: 180_000 }, async (t) => {
  withConsentVerification(t);
  const pageCanvas =
    "const canvas = document.createElement('canvas'); canvas.width = 200; canvas.height = 60; " +
    "canvas.getContext('2d').fillText('abcdefghijklmnopqrstuvwxyz0123', 2, 20); canvas.toDataURL();";
  const { port } = await startWorkerPage(t, {
    page: `<!doctype html><title>Consent click leaves the site</title><main><p>Ordinary public page.</p></main>
      <div id="onetrust-banner-sdk">
        <button id="onetrust-accept-btn-handler" onclick="location.href = 'http://account.passive-left.com/';">Accept all</button>
      </div>
      <script>if (location.hostname.startsWith("www.")) { ${pageCanvas} new SharedWorker("/idle-shared.js").port.start(); }</script>`,
    scripts: { "/idle-shared.js": "onconnect = () => {};" }
  });
  const visit = async (options: Parameters<typeof scanSiteWithMeasurement>[1] = {}) => {
    const envelope = await scanSiteWithMeasurement(
      { url: "http://www.passive-left.com/", device: "desktop", gpcEnabled: false, consentMode: "accept-all" },
      { ...scanOptions(port), ...options }
    );
    const { result, measurement } = envelope;
    assert.ok(measurement);
    const consentPhase = measurement.measurement.phases.find((phase) => phase.kind === "consent-interaction");
    assert.ok(consentPhase, "the consent phase must begin");
    // The build throws for a report the r2 evaluator refuses.
    const report = toPublicScanReportR2(
      buildRuntimeScanReportV2R2(envelope, "public-api", {
        SITE_BEHAVIOR_LAB_BUILD_COMMIT: "a".repeat(40)
      } as NodeJS.ProcessEnv)
    );
    // The pair that could not publish before: v1, through the store's
    // sanitizer, withholds every claim the public r2 report withholds.
    const r2Facts = buildReportFacts(viewFromV2(report, 2)).display;
    const v1Facts = buildReportFacts(viewFromV1Report(redactScanResultV1(result).report)).display;
    for (const claim of Object.keys(REPORT_CLAIM_REQUIREMENTS) as ReportClaimId[]) {
      if (!r2Facts.claims[claim].allowed) assert.equal(v1Facts.claims[claim].allowed, false, claim);
      if (!r2Facts.claims[claim].benchmarkAllowed) assert.equal(v1Facts.claims[claim].benchmarkAllowed, false, claim);
    }
    return {
      left: result.warnings.includes(CONSENT_INTERACTION_LEFT_SUBJECT_WARNING),
      consentPhaseId: consentPhase.phaseId,
      fingerprintClaims: [r2Facts.claims["fingerprint-apis"].allowed, v1Facts.claims["fingerprint-apis"].allowed],
      detector: measurement.measurement.detectors["fingerprint-heuristics"],
      passiveLoss: measurement.measurement.qualityFacts.captureLoss.some(
        (loss) => loss.family === "fingerprinting" && loss.phaseId === 0 && loss.detail === "fingerprint-observer"
      ),
      events: measurement.evidence.fingerprintEvents.map((event) => [event.api, event.phaseId]),
      detections: measurement.evidence.fingerprintDetections.map((detection) => [detection.heuristic, detection.phaseId]),
      v1Events: result.fingerprintEvents.map((event) => event.api),
      published: {
        status: report.run.detectors["fingerprint-heuristics"].status,
        events: report.run.evidence.fingerprintEvents.length,
        detections: report.run.evidence.fingerprintDetections.length
      }
    };
  };

  for (const arm of ATTACHER_ARMS) {
    let channel: EstablishedWorkerRealmChannelForTests | null = null;
    const readable = await untilSharedWorkersHeld(
      t,
      () => {
        channel = null;
        return visit({
          sharedWorkerAttacherDisabledForTests: arm.sharedWorkerAttacherDisabledForTests,
          onWorkerRealmChannelEstablishedForTests: (established) => {
            channel = established;
          }
        });
      },
      () => (channel ? [channel] : []),
      (value) => assert.equal(value.passiveLoss, true, "a lost hold leaves the passive read incomplete")
    );
    assert.equal(readable.left, true, "the click must leave the recorded site");
    assert.equal(
      readable.passiveLoss,
      arm.sharedWorkerAttacherDisabledForTests,
      arm.sharedWorkerAttacherDisabledForTests
        ? "the unread shared worker makes the passive read incomplete"
        : "the attacher reads the shared worker, so the passive read is complete"
    );
    assert.deepEqual(
      readable.detector,
      {
        version: DETECTOR_VERSIONS["fingerprint-heuristics"],
        status: "partial",
        reason: "load-failed",
        phaseId: readable.consentPhaseId
      },
      arm.name
    );
    assert.deepEqual(readable.events, [["canvas.toDataURL", 0]], "the passive read's evidence publishes at its phase");
    assert.deepEqual(readable.detections, [["openwpm-canvas-v1", 0]]);
    assert.deepEqual(readable.v1Events, ["canvas.toDataURL"], "v1 publishes the same passive record");
    assert.deepEqual(readable.published, { status: "partial", events: 1, detections: 1 });
    assert.deepEqual(readable.fingerprintClaims, [false, false], "both wires withhold the claim over the lost state");
  }

  const rejected = { count: 0 };
  const unreadable = await visit({
    beforePassiveShieldsBoundaryForTests: async (page) => rejectFingerprintFrameReads(page, rejected)
  });
  assert.equal(unreadable.left, true);
  assert.ok(rejected.count > 0, "the passive read must have been refused its frame");
  assert.deepEqual(unreadable.detector, {
    version: DETECTOR_VERSIONS["fingerprint-heuristics"],
    status: "failed",
    reason: "load-failed",
    phaseId: unreadable.consentPhaseId
  });
  assert.deepEqual([unreadable.events, unreadable.detections, unreadable.v1Events], [[], [], []]);
  assert.deepEqual(unreadable.published, { status: "failed", events: 0, detections: 0 });
});

/**
 * The line for shared workers that ended at once follows both reads, with
 * the larger count. Here a shared worker ends at once before the read just
 * before the click, and the click leaves the site, so the state is unread and
 * the final read is the passive one's stand-in, which counts none: only the
 * passive read's count can carry the line, and it must, since r2 records that
 * read's loss under the line's own detail. The creator frame has already
 * gone at the passive read. The main frame's canvas readback survives and
 * publishes at its own phase, with a partial detector.
 */
test("a consent click that leaves the site after a shared worker ended at once keeps the line from the read before the click", { timeout: 180_000 }, async (t) => {
  withConsentVerification(t);
  const pageCanvas =
    "const canvas = document.createElement('canvas'); canvas.width = 200; canvas.height = 60; " +
    "canvas.getContext('2d').fillText('abcdefghijklmnopqrstuvwxyz0123', 2, 20); canvas.toDataURL();";
  const { port } = await startWorkerPage(t, {
    page: `<!doctype html><title>Ended at once, then left</title><main><p>Ordinary public page.</p></main>
      <div id="onetrust-banner-sdk">
        <button id="onetrust-accept-btn-handler" onclick="location.href = 'http://account.ended-left.com/';">Accept all</button>
      </div>
      <script>if (location.hostname.startsWith("www.")) {
        ${pageCanvas}
        const frame = document.createElement("iframe");
        document.documentElement.appendChild(frame);
        new frame.contentWindow.SharedWorker(URL.createObjectURL(new Blob(["onconnect = () => {};"], { type: "text/javascript" })), { name: "gone" });
        frame.remove();
      }</script>`
  });
  let channel: EstablishedWorkerRealmChannelForTests | null = null;
  const envelope = await untilSharedWorkerRaceWon(
    t,
    () => {
      channel = null;
      return scanSiteWithMeasurement(
        { url: "http://www.ended-left.com/", device: "desktop", gpcEnabled: false, consentMode: "accept-all" },
        {
          ...scanOptions(port),
          onWorkerRealmChannelEstablishedForTests: (established) => {
            channel = established;
          }
        }
      );
    },
    () => sawSharedWorkerEndAtOnce(channel),
    (value) => assertMissedEndAtOnceHonestly(channel, fingerprintAccounting(value))
  );
  const accounting = fingerprintAccounting(envelope);
  const { result, measurement } = envelope;
  assert.ok(measurement);
  const consentPhase = measurement.measurement.phases.find((phase) => phase.kind === "consent-interaction");
  assert.ok(consentPhase, "the consent phase must begin");
  assert.equal(result.warnings.includes(CONSENT_INTERACTION_LEFT_SUBJECT_WARNING), true, "the click must leave the recorded site");
  assert.deepEqual(accounting.sharedEndedLines, [fingerprintSharedWorkersEndedAtOnceWarning(1)]);
  assert.deepEqual(accounting.sharedEndedLosses, [["fingerprinting", 0, "dropped", 1]], "the passive read's loss, at its phase");
  assert.deepEqual(accounting.losses, [[0, "dropped", 1], [consentPhase.phaseId, "dropped", 1]],
    "losing the creator frame and leaving the site are separate losses on opposite sides of the click");
  assert.deepEqual(accounting.lines.workerRealm, false);
  assert.deepEqual(accounting.detector, {
    version: DETECTOR_VERSIONS["fingerprint-heuristics"],
    status: "partial",
    reason: "load-failed",
    phaseId: consentPhase.phaseId
  });
  assert.deepEqual(
    measurement.evidence.fingerprintEvents.map((event) => [event.api, event.phaseId]),
    [["canvas.toDataURL", 0]],
    "the passive read's evidence publishes at its phase"
  );
  assert.equal(redactScanResultV1(result).report.warnings.includes(fingerprintSharedWorkersEndedAtOnceWarning(1)), true);
  assert.deepEqual([accounting.v1Benchmark, accounting.r2Benchmark], [false, false]);
});

/**
 * The join by address (fingerprint-observer@15) on real Chromium, through the
 * real scanner: on each worker kind part A of the v26 work measured, the
 * witness's workers by address (Playwright's `Worker.url()`) equal the
 * channel's attaches by address (`targetInfo.url`), so every witnessed worker
 * is paired with an attach of its own address and none reads unattached. One
 * visit per kind, on loopback; the cross-site frame is another host the
 * upstream stub sends to the same server. A worker started and terminated at
 * once is left out: neither side saw it in part A's 20 visits, so there is
 * nothing to pair. Two kinds real pages use are added for the gate: a module
 * worker with a static import, and a worker whose script address answers with
 * a same-origin redirect. Each kind writes both sides' addresses as a test
 * diagnostic before anything is asserted, and every kind runs before the
 * test fails, so one kind's mismatch does not hide another's. This is a
 * fixture check of the two strings, never a rate.
 */
test("on each worker kind, the witness's addresses equal the channel's, so no witnessed worker reads unattached", { timeout: 300_000 }, async (t) => {
  withConsentVerification(t);
  const canvasWorker = `${CANVAS_READ_SOURCE} setTimeout(() => {}, 50);`;
  // This case needs a live worker in the initial empty document. A request
  // for its script alone cannot tell us whether the worker ran. Keep the
  // handle and check its reply independently of either discovery channel.
  const blankFrame = {
    name: "about:blank frame",
    page: `<iframe id="f"></iframe><script>
      const frame = document.getElementById('f');
      const worker = new frame.contentWindow.Worker('/w.js');
      worker.onmessage = event => { document.body.dataset.workerSignal = event.data; };
    </script>`,
    workers: 1
  };
  const kinds: ReadonlyArray<{ name: string; page: string; frame?: string; workers: number }> = [
    { name: "script URL", page: `<script>new Worker('/w.js');</script>`, workers: 1 },
    { name: "blob:", page: `<script>new Worker(URL.createObjectURL(new Blob([${JSON.stringify(canvasWorker)}], { type: 'text/javascript' })));</script>`, workers: 1 },
    { name: "data:", page: `<script>new Worker('data:text/javascript,' + encodeURIComponent(${JSON.stringify(canvasWorker)}));</script>`, workers: 1 },
    { name: "same-origin frame", page: `<iframe src="/frame.html"></iframe>`, frame: `<script>new Worker('/w.js');</script>`, workers: 1 },
    { name: "cross-site frame", page: `<iframe src="http://frames.join-by-address.net/frame.html"></iframe>`, frame: `<script>new Worker('/w.js');</script>`, workers: 1 },
    { name: "srcdoc frame", page: `<iframe srcdoc="<script>new Worker('/w.js');</script>"></iframe>`, workers: 1 },
    blankFrame,
    { name: "nested", page: `<script>new Worker('/parent.js');</script>`, workers: 2 },
    { name: "two from one address", page: `<script>new Worker('/w.js'); new Worker('/w.js');</script>`, workers: 2 },
    { name: "module worker", page: `<script>new Worker('/module.js', { type: 'module' });</script>`, workers: 1 },
    { name: "same-origin redirect", page: `<script>new Worker('/moved.js');</script>`, workers: 1 }
  ];
  const failures: string[] = [];
  for (const kind of kinds) {
    const server = createServer((request, response) => {
      const path = new URL(request.url ?? "/", "http://fixture.test").pathname;
      const scripts: Record<string, string> = {
        "/w.js": kind === blankFrame ? `${canvasWorker} postMessage('canvas');` : canvasWorker,
        "/parent.js": `new Worker('/child.js'); ${canvasWorker}`,
        "/child.js": canvasWorker,
        "/module.js": `import { draw } from '/dependency.js'; draw();`,
        "/dependency.js": `export function draw() { ${canvasWorker} }`
      };
      if (path === "/moved.js") {
        response.writeHead(302, { location: "/w.js" });
        response.end();
        return;
      }
      if (scripts[path] !== undefined) {
        response.writeHead(200, { "content-type": "text/javascript" });
        response.end(scripts[path]);
        return;
      }
      if (path === "/" || path === "/frame.html") {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(
          path === "/"
            ? `<!doctype html><title>Join by address</title><main><p>Ordinary public page.</p></main>${kind.page}`
            : `<!doctype html><title>Frame</title>${kind.frame ?? ""}`
        );
        return;
      }
      response.writeHead(404);
      response.end();
    });
    const port = await listen(t, server);
    let established: EstablishedWorkerRealmChannelForTests | null = null;
    let frameWorkerReplied = false;
    const accounting = fingerprintAccounting(
      await scanSiteWithMeasurement(
        { url: "http://www.join-by-address.com/", device: "desktop", gpcEnabled: false, consentMode: "observe" },
        {
          ...scanOptions(port),
          beforePassiveShieldsBoundaryForTests: kind === blankFrame ? async (page) => {
            frameWorkerReplied = await page.evaluate(() =>
              document.querySelector("iframe")?.contentWindow?.location.href === "about:blank" &&
              document.body.dataset.workerSignal === "canvas"
            );
          } : undefined,
          onWorkerRealmChannelEstablishedForTests: (channel) => {
            established = channel;
          }
        }
      )
    );
    if (!established) {
      failures.push(`${kind.name}: no channel`);
      continue;
    }
    const channel = established as EstablishedWorkerRealmChannelForTests;
    const witnessed = [...channel.witness.urlCounts()].sort();
    const attached = [...channel.session.attachedDedicatedUrlCounts()].sort();
    if (kind === blankFrame) {
      if (!frameWorkerReplied) failures.push("about:blank frame: no reply after the worker read");
      if (!accounting.heuristics.includes("openwpm-canvas-v1")) failures.push("about:blank frame: missing canvas detection");
    }
    t.diagnostic(`${kind.name}: witness ${JSON.stringify(witnessed)} channel ${JSON.stringify(attached)} losses ${JSON.stringify(accounting.losses)} workerLine ${accounting.lines.workerRealm}`);
    for (const check of [
      () => assert.deepEqual(witnessed, attached),
      () => assert.equal(channel.witness.count(), kind.workers),
      () => assert.equal(witnessed.some(([url]) => url === ""), false),
      () => assert.equal(accounting.lines.workerRealm, false),
      () => assert.deepEqual(accounting.losses, [])
    ]) {
      try {
        check();
      } catch (error) {
        failures.push(`${kind.name}: ${(error as Error).message.split("\n")[0]}`);
      }
    }
  }
  assert.deepEqual(failures, []);
});
