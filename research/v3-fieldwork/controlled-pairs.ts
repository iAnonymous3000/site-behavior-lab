/** A small, reproducible control experiment. Nothing supplies a destination.
 * The same local server sees both visits. Join on an independent per-page
 * path, never on the launch order or the signal reported by the scanner. */
import assert from "node:assert/strict";
import { chromiumSandboxEnabled } from "../../lib/chromium-sandbox";
import { partyKey } from "../../lib/domain-utils";
import { countDetectorCases } from "../../lib/v3-detector-evaluation";
import { families, type Family } from "../../lib/v3/coverage";
import { findingsV3 } from "../../lib/v3/findings";
import { runCnameProbeV3 } from "../../lib/v3/probes/cname-probe";
import { toPublicScanReportV3 } from "../../lib/v3/public-report";
import { closeSharedBrowserV3 } from "../../lib/v3/scanner";
import type { NetworkRequestV3 } from "../../lib/v3/schema";
import { visitTiming } from "../../lib/v3/visit-timing";
import { visitSeries } from "./loopback";

// The positive and negative pages appear equally often under each setting.
// This is a known intervention in the fixture, not a site-level effect.
const positive = (round: number, gpc: boolean) => round === 1 || round === (gpc ? 3 : 2);
const statement = (round: number) => round <= 2 ? "We honor Global Privacy Control." : "What is Global Privacy Control?";

function page(prefix: string, port: number, round: number, gpc: boolean) {
  const enabled = positive(round, gpc);
  return `<a href="privacy-policy">Privacy Policy</a>
    ${enabled ? '<div role="dialog"><p>We use cookies for analytics.</p><button>Accept All</button><button>Reject All</button></div>' : ""}
    <input type="text" name="contact">
    <script>
      const signal = navigator.globalPrivacyControl === true;
      const fresh = !document.cookie && !localStorage.length && !sessionStorage.length;
      fetch(fresh ? (signal ? "gpc-on" : "gpc-off") : "unexpected-state");
      document.cookie = "seen=1; path=/";
      localStorage.setItem("seen", "1");
      sessionStorage.setItem("seen", "1");
      const drawn = document.createElement("canvas");
      drawn.getContext("2d").fillText("Sample 0123456789", 4, 20);
      const read = ${enabled} ? drawn : document.createElement("canvas");
      if (read.toDataURL().startsWith("data:image/png")) fetch(read === drawn ? "same" : "other");
      fetch(${enabled} ? "g/collect?v=2&en=page_view" : "ordinary");
      if (${enabled}) fetch("optional");
      document.querySelector("input").addEventListener("input", e => {
        const typed = e.target.value;
        fetch("http://a.localhost:${port}${prefix}typed", {
          method: "POST", mode: "no-cors", body: ${enabled} ? typed : typed.slice(0, -1) + "!"
        });
      }, {once:true});
    </script>`;
}

type Control = { family: Family; slot: number; expected: "present" | "absent"; observed: "present" | "absent" | "unknown" };
function score(family: Family, slot: number, expected: boolean, observed: boolean | null): Control {
  return { family, slot, expected: expected ? "present" : "absent",
    observed: observed === null ? "unknown" : observed ? "present" : "absent" };
}

// DNS is a separate injected control. The two configured answers never go
// to a resolver and do not assert anything about a site's actual aliases.
async function aliases(row: NetworkRequestV3) {
  const host = "metrics.shop.example";
  const controls = [];
  for (const [index, target] of ["edge.shop.example", "shop.eulerian.net"].entries()) {
    const result = await runCnameProbeV3([{ ...row, domain: host, url: "https://" + host + "/",
      registrableDomain: "shop.example", thirdParty: false }], "www.shop.example", {
      registrableDomain: partyKey, shieldsMatchHost: () => false, resolveCnameChain: async name => {
        assert.equal(name, host);
        return { chain: [target], terminated: true };
      }
    });
    controls.push(score("cname", index + 1, index === 1, result.failedLookups || result.omittedCandidateCount || result.timedOut
      ? null : result.cloaks.some(c => c.host === host)));
  }
  return controls;
}

/** Compare waits on the same build. Schedule only after reaching the bottom.
 * The final timer deliberately outlasts both nominal windows. A busy host
 * may run timers late. Publish actual arrivals instead of requiring a win. */
async function scrollWindows() {
  const timersMs = [300, 1000, 1800, 2700, 4500];
  const passiveDwellMs = 720;
  const page = (prefix: string, port: number) => `<div style="height:6000px">
    This local test sends requests after reaching the bottom of the page.</div>
    <script>
      function endOfPage() {
        if (window.scrollY + innerHeight < document.documentElement.scrollHeight - 1) return;
        window.removeEventListener("scroll", endOfPage);
        for (const wait of ${JSON.stringify(timersMs)}) setTimeout(() =>
          fetch("http://a.localhost:${port}${prefix}asset-" + wait, {mode:"no-cors"}), wait);
      }
      window.addEventListener("scroll", endOfPage);
    </script>`;
  const pairs = [];
  for (const waitMs of [2000, 3000, 3000, 2000, 3000, 2000, 2000, 3000]) {
    const [run] = await visitSeries({ comparisons: ["gpc"], scrollCheck: true }, page,
      { passiveDwellMs, scrollDwellMs: waitMs === 2000 ? waitMs : undefined });
    const visits = run.arms.map((arm, i) => {
      const scroll = arm.phases.find(p => p.name === "scroll-interaction");
      assert.ok(scroll && scroll.status === "completed");
      const t = visitTiming(arm);
      assert.ok(t.attempt === 1 && t.networkCutoffMs !== null && !t.clocksDisagree);
      const received = run.receipts[i].flatMap(hit => {
        const timer = /\/asset-(\d+)$/.exec(hit.url);
        return timer ? [Number(timer[1])] : [];
      });
      assert.equal(arm.summary.thirdPartyRequests, received.length);
      assert.ok(received.every(wait => timersMs.includes(wait)));
      return { gpc: arm.conditions.gpcEnabled, launchOrder: t.launchOrder,
        windowFromScrollStartMs: t.networkCutoffMs - scroll.startedAtMs,
        receivedTimersMs: received, counted: arm.summary.thirdPartyRequests,
        countedInLast500Ms: t.countedRowsStartedInFinalHalfSecond };
    });
    pairs.push({ waitMs, visits });
  }
  return { timersMs, passiveDwellMs, pairs };
}

export async function controlledPairs() {
  const dwell = { passiveDwellMs: 850, inputDwellMs: 1250 };
  const posts = new Map<string, boolean>();
  const cases: Control[] = [];
  const pairs = [];
  try {
    const series = await visitSeries({ comparisons: ["gpc"], policyCheck: true, activeInputProbe: true }, page, {
      ...dwell, repetitions: 4, policyStatus: 200, policyHeading: true, statement,
      receivePost(path, data) {
        assert.ok(!posts.has(path) && /^sblcanary[0-9a-f]{15}[0-9a-f!]$/.test(data));
        posts.set(path, !data.endsWith("!"));
      }
    });
    for (const [index, { report, receipts, policyReceipts }] of series.entries()) {
      const round = index + 1;
      const display = toPublicScanReportV3(report, "display");
      const f = findingsV3(display);
      assert.equal(receipts.length, 2);
      assert.equal(policyReceipts.length, 1);
      assert.equal(policyReceipts[0].gpc, undefined);
      assert.deepEqual(f.visits.map(v => v.timing.launchOrder).sort(), [1, 2]);
      assert.equal(f.comparisons[0].delta?.requests, receipts[1].length - receipts[0].length);
      const visits = [display.leadArm, ...display.comparisonArms].map((arm, i) => {
        const slot = index * 2 + i + 1;
        const log = receipts[i];
        const gpc = i === 1;
        const expected = positive(round, gpc);
        const paths = log.map(hit => new URL(hit.url).pathname.split("/").pop());
        assert.ok(log.every(hit => hit.gpc === (gpc ? "1" : undefined)));
        assert.ok(paths.includes(gpc ? "gpc-on" : "gpc-off"));
        assert.equal(arm.gpcPageReadback, gpc);
        const typed = posts.get(new URL("typed", log[1].url).pathname);
        assert.equal(typed, expected);
        const optional = paths.includes("optional");
        const same = paths.includes("same");
        const event = log.some(hit => hit.url.endsWith("/g/collect?v=2&en=page_view"));
        assert.deepEqual([optional, same, event, paths.includes("other")], [expected, expected, expected, !expected]);
        const visit = f.visits[i];
        const check = (family: Family, truth: boolean, found: boolean) => {
          const reading = visit.checks.find(c => c.check === family)!;
          cases.push(score(family, slot, truth, reading.gaps.length ? null : found));
        };
        check("network", optional, arm.network.some(r => r.url.endsWith("/optional") && r.status === 200));
        check("keystrokes", typed, arm.keystrokes.leaks.some(l => l.domain === "a.localhost"));
        check("beacons", event, arm.beacons.some(b => b.format === "ga4" && b.events.includes("page_view")));
        check("fingerprinting", same, arm.fingerprinting.some(d => d.kind === "canvas"));
        check("consent", expected, arm.consent.banner.hasFirstLayerReject);
        if (!gpc) check("policy", round <= 2, Boolean(arm.policy?.claims.some(p => p.kind === "honors-gpc")));
        const t = visit.timing;
        assert.equal(t.countedRows, log.length);
        assert.equal(t.attempt, 1);
        assert.ok(t.networkCutoffMs !== null && !t.clocksDisagree);
        return { slot, gpc, received: log.length, counted: t.countedRows, timing: t };
      });
      pairs.push({ round, visits, difference: f.comparisons[0].delta?.requests });
    }
    cases.push(...await aliases(series[0].report.leadArm.network[0]));
    const { scannerVersion, engineVersions } = series[0].report.provenance;
    return {
      scope: "Four synthetic detector pairs and a separate scroll timing experiment. Fresh contexts, shared Chromium. The pages change by design. No field or participant results.",
      startedAt: series[0].report.scannedAt, scannerVersion, engineVersions, dwell,
      chromiumSandboxRequested: chromiumSandboxEnabled(), cases, pairs, scrollWindows: await scrollWindows(),
      detectors: families.map(family => ({ family, ...countDetectorCases(cases.filter(c => c.family === family)) }))
    };
  } finally {
    await closeSharedBrowserV3();
  }
}
