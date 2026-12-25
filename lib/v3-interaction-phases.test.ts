import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyConsentSummaryV3 } from "./v3/probes/consent-probe";
import { runConsentChoicePhaseV3 } from "./v3/scanner/consent-phase";
import type { InteractionPhaseV3 } from "./v3/scanner/interaction-phase";
import { runTypingPhaseV3 } from "./v3/scanner/typing-phase";
import type { KeystrokeSummaryV3, ScanArmV3 } from "./v3/schema";

function interaction(...frames: unknown[]) {
  const deadline = new AbortController();
  const records: Parameters<InteractionPhaseV3["finish"]>[0][] = [];
  const phase: InteractionPhaseV3 = {
    page: { mainFrame: () => frames[0], frames: () => frames } as InteractionPhaseV3["page"],
    signal: deadline.signal,
    get deadlineExceeded() { return deadline.signal.aborted; },
    loadOutcome: "ok",
    assertNotAborted() {},
    finish(outcome) { records.push(outcome); }
  };
  return { phase, records, deadline };
}

test("a witnessed consent click is available to the deadline checkpoint during the post-click wait", async () => {
  const controls = {
    metrics: { detected: true, cmp: "OneTrust", hasFirstLayerAccept: true },
    select: () => ({ actionable: true, point: { x: 1, y: 1 }, label: "Accept All" }),
    activate: () => true
  };
  const { phase, records, deadline } = interaction({
    parentFrame: () => null,
    isDetached: () => false,
    evaluateHandle: async () => ({
      evaluate: async (fn: (state: typeof controls) => unknown) => fn(controls),
      dispose: async () => {}
    })
  });
  let consent = emptyConsentSummaryV3("accept-all");
  const observed = Promise.withResolvers<void>();
  const evidence = {
    get consent() { return consent; },
    set consent(value) { consent = value; observed.resolve(); }
  };
  const probes: Pick<ScanArmV3["probes"], "consent"> = { consent: { status: "complete" } };
  let snapshots = 0;
  const run = runConsentChoicePhaseV3(phase, {
    nowCdpTimestampMs: async () => 42,
    snapshotPhaseState: async () => { snapshots++; }
  }, evidence, probes);
  // If the phase finished without saving the click, fail the assertions
  // immediately instead of waiting for an observation that cannot arrive.
  await Promise.race([observed.promise, run]);
  assert.equal(consent.interaction.clicked, true);
  assert.equal(consent.interaction.clickedAtMs, 42);
  assert.deepEqual(records, []);
  deadline.abort();
  await run;
  assert.equal(snapshots, 0);
  assert.deepEqual(records, [{ status: "partial", reason: "arm-deadline-exceeded" }]);
  assert.deepEqual(probes.consent, records[0]);
});

test("the next typing frame sees the remaining budget while prior results and all sentinels are retained", async () => {
  const sentinelsUsed: string[] = [];
  const keystrokes: KeystrokeSummaryV3 = {
    fieldsTyped: 0, iframeFieldsTyped: 0, shadowDomFieldsTyped: 0, fieldTypes: [], leaks: []
  };
  const probes: Pick<ScanArmV3["probes"], "network" | "keystrokes"> = {
    network: { status: "complete" }, keystrokes: { status: "complete" }
  };
  const pending = Promise.withResolvers<never>();
  const started = Promise.withResolvers<number>();
  const { phase, records, deadline } = interaction({
    url: () => "https://shop.example/",
    evaluate: async () => ({
      fieldsTyped: 2, fieldsAttempted: 2, shadowDomFieldsTyped: 1, readbackFailedFields: 0, fieldTypes: ["tel", "email"]
    })
  }, {
    url: () => "https://frame.example/",
    parentFrame: () => phase.page.mainFrame(),
    frameElement: async () => ({ evaluate: async () => true, dispose: async () => {} }),
    evaluate: (_fn: unknown, { maxFields }: { maxFields: number }) => {
      started.resolve(maxFields);
      return pending.promise;
    }
  });
  const run = runTypingPhaseV3(phase, {
    enabled: true, dwellMs: 0, collector: { snapshotPhaseState: async () => {} },
    probes, keystrokes, sentinelsUsed
  });
  assert.equal(await started.promise, 4);
  assert.equal(keystrokes.fieldsTyped, 2);
  assert.equal(keystrokes.shadowDomFieldsTyped, 1);
  assert.deepEqual(keystrokes.fieldTypes, ["email", "tel"]);
  assert.equal(new Set(sentinelsUsed).size, 2);
  assert.deepEqual(records, []);
  deadline.abort();
  pending.reject(new Error("frame closed"));
  // The frame may already have sent its value when the browser stopped
  // answering. Retain its matcher without crediting another exercised field.
  assert.deepEqual(await run, [
    { canary: sentinelsUsed[0], origin: "https://shop.example" },
    { canary: sentinelsUsed[1], origin: "https://frame.example" }
  ]);
  assert.equal(keystrokes.fieldsTyped, 2);
  assert.equal(keystrokes.iframeFieldsTyped, 0);
  assert.deepEqual(keystrokes.discovery?.limits, ["input-frame-unchecked"]);
  assert.deepEqual(records, [{ status: "partial", reason: "arm-deadline-exceeded" }]);
  assert.deepEqual(probes.keystrokes, records[0]);
  for (const value of sentinelsUsed) assert.equal(JSON.stringify(keystrokes).includes(value), false);
});
