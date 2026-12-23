import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as createNetServer } from "node:net";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import {
  DedicatedWorkerAttachSession,
  DedicatedWorkerWitness,
  devtoolsBrowserWebSocketUrl,
  openDevtoolsBrowserChannel,
  type AttachedWorker,
  type DevtoolsChannel,
  type DevtoolsEvent,
  type WorkerRealmInstaller
} from "./devtools-worker-channel";
import { collectFingerprintObservationsWithCoverage, fingerprintObserverInitScript } from "./fingerprint-observer";
import {
  SHARED_WORKER_ENDED_AT_ONCE_MS,
  SharedWorkerAttacher,
  type AttachedSharedWorker,
  type SharedWorkerLateReason,
  type SharedWorkerVisitChannel
} from "./shared-worker-attacher";
import {
  FingerprintWorkerRealmInstaller,
  MAX_WORKER_SNAPSHOT_PAYLOAD_CHARS,
  fingerprintObserverWorkerInstallExpression,
  type WorkerFingerprintRealmReadout
} from "./worker-fingerprint-realm";

/**
 * The fingerprint observer in paused dedicated worker realms, and in shared
 * worker realms held at their main script by the shared-worker attacher. The
 * browser tests run against real Chromium on local pages, from the compiled
 * output, never through tsx: the install evaluates the observer's serialized
 * source, and a transpiler that injects helpers into it changes what reaches
 * the realm.
 */

const FIXTURE_SITE_KEY = "127.0.0.1";

type SentCommand = {
  method: string;
  params: Record<string, unknown>;
  sessionId?: string;
};

function scriptedChannel(
  respond: (command: SentCommand) => Record<string, unknown> | Promise<Record<string, unknown>> | Error = () => ({})
) {
  const sent: SentCommand[] = [];
  const handlers: Array<(event: DevtoolsEvent) => void> = [];
  const closeHandlers: Array<() => void> = [];
  const channel: DevtoolsChannel = {
    async send(method, params = {}, sessionId) {
      const command: SentCommand = { method, params, ...(sessionId ? { sessionId } : {}) };
      sent.push(command);
      const result = await respond(command);
      if (result instanceof Error) throw result;
      return result;
    },
    onEvent(handler) {
      handlers.push(handler);
    },
    onClose(handler) {
      closeHandlers.push(handler);
    },
    close() {}
  };
  return {
    channel,
    sent,
    emit(event: DevtoolsEvent) {
      for (const handler of handlers) handler(event);
    },
    /** The transport going away underneath the session, as a browser crash would. */
    drop() {
      for (const handler of closeHandlers) handler();
    }
  };
}

/**
 * A scripted witness of `count` dedicated workers, every one at the address the
 * scripted attaches name, so the readout's join by address pairs them as the
 * count did.
 */
function witnessOf(count: number, url = "http://fixture.test/w.js") {
  return { count: () => count, urlCounts: () => new Map<string, number>(count > 0 ? [[url, count]] : []) };
}

function attachEvent(
  sessionId: string,
  type: "worker" | "shared_worker" = "worker",
  options: { arrivedOn?: string; waitingForDebugger?: boolean; ownerFrame?: string } = {}
): DevtoolsEvent {
  return {
    method: "Target.attachedToTarget",
    sessionId: options.arrivedOn ?? "page-session",
    params: {
      sessionId,
      targetInfo: {
        type,
        targetId: `${sessionId}-target`,
        url: "http://fixture.test/w.js",
        parentFrameId: options.ownerFrame ?? "main-frame"
      },
      waitingForDebugger: options.waitingForDebugger ?? true
    }
  };
}

function commandsFor(sent: readonly SentCommand[], sessionId: string): string[] {
  return sent
    .filter((command) => command.sessionId === sessionId)
    .map((command) => (command.method === "Runtime.evaluate" ? `Runtime.evaluate ${String(command.params.expression)}` : command.method));
}

test("the worker install expression is the document observer's own source, called with the site key and the worker realm", () => {
  const sink = { sinkName: "__sink", capability: "cap" };
  const expression = fingerprintObserverWorkerInstallExpression("example.com", sink);
  assert.equal(
    expression,
    `(${fingerprintObserverInitScript.toString()})("example.com", {"realm":"dedicated-worker","sinkName":"__sink","capability":"cap"})`,
    "a worker must run exactly the function documents run, not a second copy of it"
  );
  assert.ok(expression.startsWith(`(${fingerprintObserverInitScript.toString()})(`));
});

/**
 * One source for both realms. The worker module may take the observer's
 * function and its types, and nothing else: a wrapper, threshold or heuristic
 * restated beside the observer would let the two realms disagree while each
 * passes its own tests.
 */
test("the worker realm module takes nothing from the observer but its function and types", () => {
  const source = readFileSync(path.join(process.cwd(), "lib/worker-fingerprint-realm.ts"), "utf8");
  const observerImports = [...source.matchAll(/import\s+(type\s+)?\{([^}]*)\}\s*from\s*["']\.\/fingerprint-observer["']/g)];
  assert.equal(observerImports.length, 1, "exactly one import from the observer");
  const [, wholeTypeImport, names] = observerImports[0];
  const valueNames = wholeTypeImport
    ? []
    : names
        .split(",")
        .map((name) => name.trim())
        .filter((name) => name !== "" && !name.startsWith("type "));
  assert.deepEqual(valueNames, ["fingerprintObserverInitScript"]);
});

/** One emission on the sink, as the browser delivers it on the worker's session. */
function emission(
  installer: FingerprintWorkerRealmInstaller,
  sessionId: string,
  sequence: number,
  state: "open" | "closed",
  snapshot?: string,
  options: { capability?: string } = {}
): DevtoolsEvent {
  const header = `${options.capability ?? installer.capability}\n${sequence}\n${state}`;
  return {
    method: "Runtime.bindingCalled",
    sessionId,
    params: {
      name: installer.sinkName,
      payload: state === "closed" ? `${header}\n${snapshot ?? EMPTY_SNAPSHOT}` : header,
      executionContextId: 1
    }
  };
}

const EMPTY_SNAPSHOT = JSON.stringify({ detections: [], events: {} });
const READ_SNAPSHOT = JSON.stringify({ detections: [], events: { "canvas.getImageData": 1 } });
const LATER_SNAPSHOT = JSON.stringify({ detections: [], events: { "canvas.getImageData": 2 } });
const LATEST_SNAPSHOT = JSON.stringify({ detections: [], events: { "canvas.getImageData": 3 } });

test("the installer adds the sink and evaluates the one expression before each resume, reads the owner beside them, and counts only a true answer with its first snapshot", async () => {
  const installer = new FingerprintWorkerRealmInstaller(FIXTURE_SITE_KEY);
  const expression = fingerprintObserverWorkerInstallExpression(FIXTURE_SITE_KEY, installer);
  const answers: Record<string, Record<string, unknown> | Error> = {
    "answers-true": { result: { type: "boolean", value: true } },
    "true-without-snapshot": { result: { type: "boolean", value: true } },
    "answers-false": { result: { type: "boolean", value: false } },
    throws: {
      result: { type: "object", subtype: "error" },
      exceptionDetails: { exception: { description: "ReferenceError: window is not defined" } }
    },
    "transport-fails": new Error("Session with given id not found.")
  };
  const scripted = scriptedChannel((command) => {
    if (command.method === "Target.attachToTarget") return { sessionId: "page-session" };
    if (command.method === "Page.getFrameTree") return { frameTree: { frame: { id: "main-frame", loaderId: "loader-1" } } };
    if (command.method === "Runtime.evaluate") {
      // The realm's first closed snapshot goes out during the evaluation, so
      // the browser delivers it before the evaluation's answer.
      if (command.sessionId === "answers-true") scripted.emit(emission(installer, command.sessionId, 1, "closed"));
      return answers[command.sessionId!];
    }
    return {};
  });
  const session = new DedicatedWorkerAttachSession(scripted.channel, [installer]);
  await session.attachToPage("page-target-id");
  for (const sessionId of Object.keys(answers)) scripted.emit(attachEvent(sessionId));
  await session.settle(1_000);

  for (const sessionId of Object.keys(answers)) {
    const commands = commandsFor(scripted.sent, sessionId);
    assert.deepEqual(
      commands.filter((method) => method !== "Debugger.getScriptSource"),
      ["Target.setAutoAttach", "Runtime.addBinding", `Runtime.evaluate ${expression}`, "Runtime.runIfWaitingForDebugger"]
    );
    // The worker's one vouch for its owner read, whenever that answers.
    assert.equal(commands.filter((method) => method === "Debugger.getScriptSource").length, 1);
    const binding = scripted.sent.find((command) => command.sessionId === sessionId && command.method === "Runtime.addBinding");
    assert.deepEqual(binding?.params, { name: installer.sinkName });
  }
  // The owner read goes to the session each attach arrived on, once per worker.
  assert.equal(
    commandsFor(scripted.sent, "page-session").filter((method) => method === "Page.getFrameTree").length,
    Object.keys(answers).length
  );
  assert.deepEqual(installer.installDiagnostics(), { installedWorkerCount: 1, installFailedWorkerCount: 4 });
});

test("the sink name and capability are fresh per installer and never guessable from the site", () => {
  const first = new FingerprintWorkerRealmInstaller(FIXTURE_SITE_KEY);
  const second = new FingerprintWorkerRealmInstaller(FIXTURE_SITE_KEY);
  assert.notEqual(first.sinkName, second.sinkName);
  assert.notEqual(first.capability, second.capability);
  assert.match(first.capability, /^[0-9a-f]{48}$/);
  assert.equal(first.sinkName.includes(FIXTURE_SITE_KEY), false);
});

/**
 * An answer that comes back after the watchdog let the worker run cannot say
 * the observer preceded the worker's first statement: the worker may have run
 * uninstrumented for part of the window.
 */
test("an install answer arriving after the watchdog released the worker leaves it counted as failed", async () => {
  let answerEvaluate: (() => void) | null = null;
  const installer = new FingerprintWorkerRealmInstaller(FIXTURE_SITE_KEY);
  const scripted = scriptedChannel((command) => {
    if (command.method === "Target.attachToTarget") return { sessionId: "page-session" };
    if (command.method === "Runtime.evaluate") {
      return new Promise((resolve) => {
        answerEvaluate = () => {
          scripted.emit(emission(installer, "slow-worker", 1, "closed"));
          resolve({ result: { type: "boolean", value: true } });
        };
      });
    }
    return {};
  });
  const session = new DedicatedWorkerAttachSession(scripted.channel, [installer], { handshakeTimeoutMs: 50 });
  await session.attachToPage("page-target-id");
  scripted.emit(attachEvent("slow-worker"));
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.deepEqual(installer.installDiagnostics(), { installedWorkerCount: 0, installFailedWorkerCount: 1 });

  answerEvaluate!();
  await session.settle(1_000);
  assert.deepEqual(installer.installDiagnostics(), { installedWorkerCount: 0, installFailedWorkerCount: 1 });
  assert.equal(
    commandsFor(scripted.sent, "slow-worker").filter((method) => method === "Runtime.runIfWaitingForDebugger").length,
    1
  );
});

test("a shared worker attach gets nothing installed and no install record", async () => {
  const scripted = scriptedChannel((command) =>
    command.method === "Target.attachToTarget" ? { sessionId: "page-session" } : {}
  );
  const installer = new FingerprintWorkerRealmInstaller(FIXTURE_SITE_KEY);
  const session = new DedicatedWorkerAttachSession(scripted.channel, [installer]);
  await session.attachToPage("page-target-id");
  scripted.emit(attachEvent("shared-session", "shared_worker"));
  await session.settle(1_000);

  assert.deepEqual(commandsFor(scripted.sent, "shared-session"), [
    "Target.setAutoAttach",
    "Runtime.runIfWaitingForDebugger"
  ]);
  assert.deepEqual(installer.installDiagnostics(), { installedWorkerCount: 0, installFailedWorkerCount: 0 });
  assert.equal(session.attachCounts().attachedSharedWorkerCount, 1);
  const readout = await installer.readout({ session, witness: witnessOf(0), settleMs: 0 });
  assert.deepEqual([readout.readableSnapshots, readout.unreadRealms], [[], 0]);
});

/**
 * A scripted page with the production installer: each worker attaches on the
 * page session, its install answers true after its first closed snapshot, its
 * owner read is vouched for at once, and the page's frame tree is whatever the
 * test says it is now. The same command is the owner read's vouch before the
 * first readout and the readout's barrier from then on.
 */
async function scriptedWorkerRealms(
  options: {
    handshake?: (sessionId: string) => boolean;
    frameTree?: () => Record<string, unknown> | Error;
    /** The readout barrier's answer on a worker's session; by default at once. */
    barrier?: (sessionId: string) => Record<string, unknown> | Promise<Record<string, unknown>> | Error;
  } = {}
) {
  const installer = new FingerprintWorkerRealmInstaller(FIXTURE_SITE_KEY);
  let frameTree = options.frameTree ?? (() => ({ frame: { id: "main-frame", loaderId: "loader-1" } }));
  /** Commands sent before the first readout; everything after is the readouts'. */
  let sentBeforeReadout: number | null = null;
  const scripted = scriptedChannel((command) => {
    if (command.method === "Target.attachToTarget") return { sessionId: "page-session" };
    if (command.method === "Page.getFrameTree") {
      const tree = frameTree();
      return tree instanceof Error ? tree : { frameTree: tree };
    }
    if (command.method === "Debugger.getScriptSource") {
      if (sentBeforeReadout === null || !options.barrier) return { debuggerDisabled: true };
      return options.barrier(command.sessionId!);
    }
    if (command.method === "Runtime.evaluate") {
      if (options.handshake?.(command.sessionId!) !== false) {
        scripted.emit(emission(installer, command.sessionId!, 1, "closed"));
      }
      return { result: { type: "boolean", value: true } };
    }
    return {};
  });
  const session = new DedicatedWorkerAttachSession(scripted.channel, [installer]);
  await session.attachToPage("page-target-id");
  return {
    installer,
    session,
    scripted,
    async attach(...sessionIds: string[]) {
      for (const sessionId of sessionIds) scripted.emit(attachEvent(sessionId));
      await session.settle(1_000);
    },
    emit(sessionId: string, sequence: number, state: "open" | "closed", snapshot?: string) {
      scripted.emit(emission(installer, sessionId, sequence, state, snapshot));
    },
    detach(sessionId: string) {
      scripted.emit({ method: "Target.detachedFromTarget", sessionId: "page-session", params: { sessionId } });
    },
    setFrameTree(next: () => Record<string, unknown> | Error) {
      frameTree = next;
    },
    readout(observedDedicated: number, settleMs = 200): Promise<WorkerFingerprintRealmReadout> {
      sentBeforeReadout ??= scripted.sent.length;
      return installer.readout({ session, witness: witnessOf(observedDedicated), settleMs });
    },
    /** What the readouts sent, by method and session. */
    readoutCommands(method: string): Array<string | undefined> {
      return scripted.sent
        .slice(sentBeforeReadout ?? scripted.sent.length)
        .filter((command) => command.method === method)
        .map((command) => command.sessionId);
    }
  };
}

function readoutTerms(readout: WorkerFingerprintRealmReadout) {
  const { sharedWorkers, ...dedicated } = readout.diagnostics;
  const nonZero = Object.fromEntries(
    Object.entries(dedicated).filter(
      ([key, value]) => value !== 0 && key !== "observedDedicated" && key !== "attachedDedicated" && key !== "attachedNested"
    )
  );
  // Shared terms by name, apart from the dedicated ones they never move.
  const sharedNonZero = Object.fromEntries(
    Object.entries(sharedWorkers)
      .filter(([, value]) => value !== 0)
      .map(([key, value]) => [`shared.${key}`, value])
  );
  return {
    snapshots: readout.readableSnapshots,
    unread: readout.unreadRealms,
    ...(readout.unscopedSnapshots.length > 0 ? { unscoped: readout.unscopedSnapshots } : {}),
    ...(readout.sharedWorkersEndedAtOnce > 0 ? { endedAtOnce: readout.sharedWorkersEndedAtOnce } : {}),
    terms: { ...nonZero, ...sharedNonZero }
  };
}

/** A barrier each test answers by hand, per worker session. */
function heldBarriers() {
  const answers = new Map<string, () => void>();
  return {
    barrier: (sessionId: string) =>
      new Promise<Record<string, unknown>>((resolve) => {
        answers.set(sessionId, () => resolve({ debuggerDisabled: true }));
      }),
    answer(sessionId: string) {
      const answer = answers.get(sessionId);
      assert.ok(answer, `no barrier was sent to ${sessionId}`);
      answer();
    }
  };
}

/**
 * A running worker's freeze point is its answer to the barrier: what it
 * emitted before answering belongs to the freeze even when it reaches the
 * host after the readout began, and what it emits after answering does not,
 * even while the readout still waits on another worker.
 */
test("readout: a running worker is read at its last word when its barrier answer arrives, and what follows the answer does not move that freeze", async () => {
  const held = heldBarriers();
  const realms = await scriptedWorkerRealms({ barrier: held.barrier });
  await realms.attach("w1", "w2");
  for (const sessionId of ["w1", "w2"]) {
    realms.emit(sessionId, 2, "open");
    realms.emit(sessionId, 3, "closed", READ_SNAPSHOT);
  }
  const pending = realms.readout(2, 2_000);
  assert.deepEqual(
    realms.readoutCommands("Debugger.getScriptSource"),
    ["w1", "w2"],
    "each running worker gets one barrier on its own session"
  );
  // Emitted before w1 answered, though it reaches the host after the call.
  realms.emit("w1", 4, "open");
  realms.emit("w1", 5, "closed", LATER_SNAPSHOT);
  held.answer("w1");
  await new Promise((resolve) => setImmediate(resolve));
  // A later task, after w1's answer, while the readout still waits on w2.
  realms.emit("w1", 6, "open");
  realms.emit("w1", 7, "closed", LATEST_SNAPSHOT);
  held.answer("w2");
  assert.deepEqual(readoutTerms(await pending), {
    snapshots: [LATER_SNAPSHOT, READ_SNAPSHOT],
    unread: 0,
    terms: { readable: 2 }
  });
});

/**
 * Delivery lags the realm. The host holds a closed snapshot at the call, but
 * before answering the worker began a task that is still open: the older
 * snapshot is not its state at the freeze, so it waits for the task and, with
 * no closed snapshot by the bound, is cut off, never read at the older state.
 */
test("readout: a closed snapshot the host holds at the call is not read when the worker's answer shows a task begun before it", async () => {
  const held = heldBarriers();
  const realms = await scriptedWorkerRealms({ barrier: held.barrier });
  await realms.attach("w1");
  realms.emit("w1", 2, "open");
  realms.emit("w1", 3, "closed", EMPTY_SNAPSHOT);
  const pending = realms.readout(1, 50);
  realms.emit("w1", 4, "open");
  held.answer("w1");
  assert.deepEqual(readoutTerms(await pending), { snapshots: [], unread: 1, terms: { cutOff: 1 } });
});

test("readout: a running worker whose barrier answer does not come within the bound is cut off, never read at the host's older state", async () => {
  const realms = await scriptedWorkerRealms({ barrier: () => new Promise(() => undefined) });
  await realms.attach("w1");
  realms.emit("w1", 2, "open");
  realms.emit("w1", 3, "closed", READ_SNAPSHOT);
  assert.deepEqual(readoutTerms(await realms.readout(1, 50)), { snapshots: [], unread: 1, terms: { cutOff: 1 } });
});

/**
 * A worker that goes away can emit nothing more, so its detach answers its
 * barrier with the stream as received. A barrier that errors while the worker
 * is still attached answers nothing, and the worker waits out the bound.
 */
test("readout: a worker that goes away before answering is read as received, and a barrier error while attached is no answer", async () => {
  const realms = await scriptedWorkerRealms({
    barrier: (sessionId) => (sessionId === "errors" ? new Error("Internal error") : new Promise(() => undefined))
  });
  await realms.attach("leaves", "errors");
  for (const sessionId of ["leaves", "errors"]) {
    realms.emit(sessionId, 2, "open");
    realms.emit(sessionId, 3, "closed", READ_SNAPSHOT);
  }
  const pending = realms.readout(2, 100);
  realms.detach("leaves");
  assert.deepEqual(readoutTerms(await pending), {
    snapshots: [READ_SNAPSHOT],
    unread: 1,
    terms: { readable: 1, cutOff: 1 }
  });
});

test("readout: a worker open at the freeze is read at the first closed snapshot after it, which the drain waits for", async () => {
  const realms = await scriptedWorkerRealms();
  await realms.attach("w1");
  realms.emit("w1", 2, "open");
  const pending = realms.readout(1, 2_000);
  setTimeout(() => {
    realms.emit("w1", 3, "closed", READ_SNAPSHOT);
    realms.emit("w1", 4, "open");
    realms.emit("w1", 5, "closed", LATER_SNAPSHOT);
  }, 30);
  assert.deepEqual(readoutTerms(await pending), { snapshots: [READ_SNAPSHOT], unread: 0, terms: { readable: 1 } });
});

test("readout: a worker whose last word stays open is cut off and unread, never clean", async () => {
  const realms = await scriptedWorkerRealms();
  await realms.attach("w1");
  realms.emit("w1", 2, "open");
  assert.deepEqual(readoutTerms(await realms.readout(1, 50)), { snapshots: [], unread: 1, terms: { cutOff: 1 } });
});

test("readout: a gap, an oversized payload, a malformed payload or the realm's own null leaves the worker unread", async () => {
  const realms = await scriptedWorkerRealms();
  await realms.attach("gap", "oversize", "malformed", "null");
  realms.emit("gap", 3, "closed", READ_SNAPSHOT);
  realms.emit("oversize", 2, "closed", " ".repeat(MAX_WORKER_SNAPSHOT_PAYLOAD_CHARS));
  realms.scripted.emit({
    method: "Runtime.bindingCalled",
    sessionId: "malformed",
    params: { name: realms.installer.sinkName, payload: `${realms.installer.capability}\n2\nclosing` }
  });
  realms.emit("null", 2, "closed", "null");
  assert.deepEqual(readoutTerms(await realms.readout(4, 50)), { snapshots: [], unread: 4, terms: { streamBroken: 4 } });
});

test("readout: an emission without this scan's capability is ignored and breaks nothing", async () => {
  const realms = await scriptedWorkerRealms();
  await realms.attach("w1");
  realms.scripted.emit(emission(realms.installer, "w1", 2, "closed", LATER_SNAPSHOT, { capability: "forged" }));
  realms.emit("w1", 2, "open");
  realms.emit("w1", 3, "closed", READ_SNAPSHOT);
  assert.deepEqual(readoutTerms(await realms.readout(1)), { snapshots: [READ_SNAPSHOT], unread: 0, terms: { readable: 1 } });
});

test("readout: an install that answered true without its first snapshot leaves the worker unread", async () => {
  const realms = await scriptedWorkerRealms({ handshake: (sessionId) => sessionId !== "silent" });
  await realms.attach("silent");
  // The same snapshot arriving after the answer cannot rescue it.
  realms.emit("silent", 1, "closed", READ_SNAPSHOT);
  assert.deepEqual(readoutTerms(await realms.readout(1)), { snapshots: [], unread: 1, terms: { installFailed: 1 } });
});

test("readout: a closed channel leaves every worker still attached unread, and every witnessed worker it never attached", async () => {
  const realms = await scriptedWorkerRealms();
  await realms.attach("alive", "gone");
  realms.emit("alive", 2, "open");
  realms.emit("alive", 3, "closed", READ_SNAPSHOT);
  realms.emit("gone", 2, "open");
  realms.emit("gone", 3, "closed", READ_SNAPSHOT);
  realms.detach("gone");
  realms.scripted.drop();
  // Three witnessed: the two attached, and one that started after the drop.
  // The gone worker's stream is whole, but with no channel its owner cannot
  // be checked against the current frames, so it is handed over unscoped, and
  // the call it recorded makes it unread in the collection.
  const readout = await realms.readout(3);
  assert.deepEqual(readoutTerms(readout), {
    snapshots: [],
    unread: 2,
    unscoped: [READ_SNAPSHOT],
    terms: { channelLostAlive: 1, ownerUnknown: 1, unattachedDedicated: 1 }
  });
  const collection = await collectFingerprintObservationsWithCoverage([], readout);
  assert.deepEqual([collection.attemptedWorkerRealms, collection.readableWorkerRealms], [3, 0]);
});

test("readout: with no channel at all, every witnessed worker is unread", async () => {
  const installer = new FingerprintWorkerRealmInstaller(FIXTURE_SITE_KEY);
  const readout = await installer.readout({ session: null, witness: witnessOf(2), settleMs: 0 });
  assert.deepEqual(readoutTerms(readout), { snapshots: [], unread: 2, terms: { unattachedDedicated: 2 } });
});

/**
 * The witness: a shared worker the channel's discovery saw that the attacher
 * never reported (here there is no attacher at all, as on a visit whose
 * attacher could not start) is an unread realm, and a page that starts one
 * never reads clean. Counted from discovery, so an attach of the same worker
 * on the channel, should the browser ever deliver one, adds nothing and runs
 * no installer that names dedicated workers alone.
 */
test("readout: each shared worker the channel discovered and the attacher never reported is one unread realm, never counted again from an attach", async () => {
  const realms = await scriptedWorkerRealms();
  await realms.session.watchSharedWorkers("scan-context");
  for (const targetId of ["shared-a", "shared-b"]) {
    realms.scripted.emit({
      method: "Target.targetCreated",
      params: { targetInfo: { type: "shared_worker", targetId, browserContextId: "scan-context" } }
    });
  }
  realms.scripted.emit(attachEvent("shared-a", "shared_worker"));
  await realms.attach("dedicated");
  assert.deepEqual(readoutTerms(await realms.readout(1)), {
    snapshots: [EMPTY_SNAPSHOT],
    unread: 2,
    terms: { readable: 1, "shared.discovered": 2, "shared.unattached": 2 }
  });
  assert.equal(
    realms.scripted.sent.filter((command) => command.sessionId === "shared-a" && command.method !== "Target.setAutoAttach").length,
    1,
    "the channel's shared attach gets only its release: no installer names shared workers"
  );
});

test("readout: the drain waits for the channel's attaches to reach the witness, and what attaches in it was paused at the freeze", async () => {
  const realms = await scriptedWorkerRealms();
  const pending = realms.readout(1, 2_000);
  setTimeout(() => realms.scripted.emit(attachEvent("late-attach")), 30);
  assert.deepEqual(readoutTerms(await pending), { snapshots: [], unread: 0, terms: { pausedAtReadout: 1 } });
  // Without the wait, the witnessed worker would have read as never attached.
  const unattached = await (await scriptedWorkerRealms()).readout(1, 20);
  assert.deepEqual(readoutTerms(unattached), { snapshots: [], unread: 1, terms: { unattachedDedicated: 1 } });
});

test("readout: a worker still held for its installers at the freeze ran nothing and is excluded", async () => {
  let releaseInstall: (() => void) | null = null;
  const holding: WorkerRealmInstaller = {
    install: () =>
      new Promise<void>((resolve) => {
        releaseInstall = resolve;
      }),
    concluded() {}
  };
  const installer = new FingerprintWorkerRealmInstaller(FIXTURE_SITE_KEY);
  const scripted = scriptedChannel((command) => (command.method === "Target.attachToTarget" ? { sessionId: "page-session" } : {}));
  const session = new DedicatedWorkerAttachSession(scripted.channel, [holding, installer]);
  await session.attachToPage("page-target-id");
  scripted.emit(attachEvent("held"));
  await new Promise((resolve) => setTimeout(resolve, 20));
  const readout = await installer.readout({ session, witness: witnessOf(1), settleMs: 0 });
  assert.deepEqual(readoutTerms(readout), { snapshots: [], unread: 0, terms: { pausedAtReadout: 1 } });
  releaseInstall!();
  await session.settle(1_000);
});

test("readout: a worker already running when it attached gets nothing installed and is unread", async () => {
  const realms = await scriptedWorkerRealms();
  realms.scripted.emit(attachEvent("running", "worker", { waitingForDebugger: false }));
  await realms.session.settle(1_000);
  // Its owner is still read, and vouched for, so that it can be excluded
  // with a replaced document; nothing is evaluated in it.
  assert.deepEqual(
    commandsFor(realms.scripted.sent, "running").filter(
      (method) => method !== "Target.setAutoAttach" && method !== "Debugger.getScriptSource"
    ),
    ["Runtime.runIfWaitingForDebugger"]
  );
  assert.deepEqual(readoutTerms(await realms.readout(1)), { snapshots: [], unread: 1, terms: { attachedLate: 1 } });
});

test("readout: a worker that has gone is read only while its owner document is current", async () => {
  const realms = await scriptedWorkerRealms();
  await realms.attach("current", "replaced");
  for (const sessionId of ["current", "replaced"]) {
    realms.emit(sessionId, 2, "open");
    realms.emit(sessionId, 3, "closed", READ_SNAPSHOT);
    realms.detach(sessionId);
  }
  // The same frame, a new document: every worker recorded on loader-1 is gone
  // with its document.
  realms.setFrameTree(() => ({ frame: { id: "main-frame", loaderId: "loader-2" } }));
  assert.deepEqual(readoutTerms(await realms.readout(2)), { snapshots: [], unread: 0, terms: { ownerReplaced: 2 } });
  // A worker gone at the call can emit nothing more: it gets no barrier.
  assert.deepEqual(realms.readoutCommands("Debugger.getScriptSource"), []);
  realms.setFrameTree(() => ({ frame: { id: "main-frame", loaderId: "loader-1" } }));
  assert.deepEqual(readoutTerms(await realms.readout(2)), {
    snapshots: [READ_SNAPSHOT, READ_SNAPSHOT],
    unread: 0,
    terms: { readable: 2 }
  });
  // Current frames that cannot be read never exclude a worker silently, nor
  // credit it: each is handed over unscoped.
  realms.setFrameTree(() => new Error("Page.getFrameTree failed"));
  assert.deepEqual(readoutTerms(await realms.readout(2)), {
    snapshots: [],
    unread: 0,
    unscoped: [READ_SNAPSHOT, READ_SNAPSHOT],
    terms: { ownerUnknown: 2 }
  });
});

/**
 * A document's workers end with it, and a navigation can end one mid-task,
 * before its stream is whole. Such a worker ran no code of a current
 * document, so it is excluded like a replaced frame, never counted as a loss;
 * a gone worker whose document is still current keeps the term its stream
 * gives it.
 */
test("readout: a gone worker of a replaced document is excluded whatever state its stream was left in", async () => {
  let childLoader = "child-loader-1";
  let treesReadable = true;
  const realms = await scriptedWorkerRealms({
    handshake: (sessionId) => sessionId !== "failed-replaced",
    frameTree: () =>
      treesReadable
        ? {
            frame: { id: "main-frame", loaderId: "loader-1" },
            childFrames: [{ frame: { id: "child-frame", loaderId: childLoader } }]
          }
        : new Error("Page.getFrameTree failed")
  });
  for (const sessionId of ["open-replaced", "broken-replaced", "failed-replaced"]) {
    realms.scripted.emit(attachEvent(sessionId, "worker", { ownerFrame: "child-frame" }));
  }
  realms.scripted.emit(attachEvent("open-current"));
  await realms.session.settle(1_000);
  realms.emit("open-replaced", 2, "open");
  realms.emit("broken-replaced", 3, "closed", READ_SNAPSHOT);
  realms.emit("open-current", 2, "open");
  for (const sessionId of ["open-replaced", "broken-replaced", "failed-replaced", "open-current"]) realms.detach(sessionId);

  // The child frame now shows another document.
  childLoader = "child-loader-2";
  assert.deepEqual(readoutTerms(await realms.readout(4, 50)), {
    snapshots: [],
    unread: 1,
    terms: { ownerReplaced: 3, cutOff: 1 }
  });
  // Frames that cannot be read show nothing replaced: each worker keeps the
  // term its state gives it.
  treesReadable = false;
  assert.deepEqual(readoutTerms(await realms.readout(4, 50)), {
    snapshots: [],
    unread: 4,
    terms: { cutOff: 2, streamBroken: 1, installFailed: 1 }
  });
});

test("readout: a worker whose owner could not be recorded during its pause is unscoped, and its nested child inherits that", async () => {
  const realms = await scriptedWorkerRealms({ frameTree: () => new Error("Page.getFrameTree failed") });
  await realms.attach("orphan");
  realms.scripted.emit(attachEvent("child", "worker", { arrivedOn: "orphan" }));
  await realms.session.settle(1_000);
  // A nested worker's owner is its parent's: no frame tree is read for it.
  assert.equal(commandsFor(realms.scripted.sent, "orphan").includes("Page.getFrameTree"), false);
  realms.emit("orphan", 2, "open");
  realms.emit("orphan", 3, "closed", READ_SNAPSHOT);
  const readout = await realms.readout(2);
  assert.deepEqual(readoutTerms(readout), {
    snapshots: [],
    unread: 0,
    unscoped: [READ_SNAPSHOT, EMPTY_SNAPSHOT],
    terms: { ownerUnknown: 2 }
  });
  // The orphan recorded a call it cannot be credited with, so it is unread;
  // its child recorded nothing, so nothing of the child is unread.
  const collection = await collectFingerprintObservationsWithCoverage([], readout);
  assert.deepEqual([collection.attemptedWorkerRealms, collection.readableWorkerRealms], [1, 0]);
});

test("readout: a worker that died while held ran nothing and is excluded, although its install failed", async () => {
  let releaseHold: (() => void) | null = null;
  const holding: WorkerRealmInstaller = {
    install: () =>
      new Promise<void>((resolve) => {
        releaseHold = resolve;
      }),
    concluded() {}
  };
  const installer = new FingerprintWorkerRealmInstaller(FIXTURE_SITE_KEY);
  let died = false;
  const scripted = scriptedChannel((command) => {
    if (command.method === "Target.attachToTarget") return { sessionId: "page-session" };
    if (died && command.sessionId === "dies") return new Error("Session with given id not found.");
    return {};
  });
  const session = new DedicatedWorkerAttachSession(scripted.channel, [holding, installer]);
  await session.attachToPage("page-target-id");
  scripted.emit(attachEvent("dies"));
  await new Promise((resolve) => setTimeout(resolve, 20));
  died = true;
  scripted.emit({ method: "Target.detachedFromTarget", sessionId: "page-session", params: { sessionId: "dies" } });
  releaseHold!();
  await session.settle(1_000);
  assert.deepEqual(installer.installDiagnostics(), { installedWorkerCount: 0, installFailedWorkerCount: 1 });
  const readout = await installer.readout({ session, witness: witnessOf(1), settleMs: 0 });
  assert.deepEqual(readoutTerms(readout), { snapshots: [], unread: 0, terms: { diedPaused: 1 } });
});

/** A page frame tree each test answers by hand, and the worker vouches it drew. */
function heldFrameTrees() {
  const answers: Array<() => void> = [];
  return {
    frameTree: (tree: Record<string, unknown>) =>
      new Promise<Record<string, unknown>>((resolve) => {
        answers.push(() => resolve({ frameTree: tree }));
      }),
    answerAll() {
      for (const answer of answers.splice(0)) answer();
    }
  };
}

/**
 * The owner read is answered on the page's main thread, which a long task or
 * a pending navigation can hold for seconds. The worker's release and the
 * install's own count wait only for the install on the worker's session; the
 * owner lands on the record whenever its read answers, and until then a read
 * worker is handed over unscoped for want of an owner, never credited.
 */
test("the release and the install's count never wait for the owner read, whose answer lands whenever it comes", async () => {
  const installer = new FingerprintWorkerRealmInstaller(FIXTURE_SITE_KEY);
  const trees = heldFrameTrees();
  const tree = { frame: { id: "main-frame", loaderId: "loader-1" } };
  let frameTreeReads = 0;
  const scripted = scriptedChannel((command) => {
    if (command.method === "Target.attachToTarget") return { sessionId: "page-session" };
    // Only the install's owner read is held; every readout's own frame tree
    // read answers at once.
    if (command.method === "Page.getFrameTree") return frameTreeReads++ === 0 ? trees.frameTree(tree) : { frameTree: tree };
    if (command.method === "Runtime.evaluate") {
      scripted.emit(emission(installer, command.sessionId!, 1, "closed", READ_SNAPSHOT));
      return { result: { type: "boolean", value: true } };
    }
    return {};
  });
  const session = new DedicatedWorkerAttachSession(scripted.channel, [installer], { handshakeTimeoutMs: 1_000 });
  await session.attachToPage("page-target-id");
  scripted.emit(attachEvent("w1"));
  await new Promise((resolve) => setTimeout(resolve, 50));

  assert.ok(commandsFor(scripted.sent, "w1").includes("Runtime.runIfWaitingForDebugger"), "the worker must not wait for its owner read");
  assert.deepEqual(installer.installDiagnostics(), { installedWorkerCount: 1, installFailedWorkerCount: 0 });
  const readout = (settleMs: number) => installer.readout({ session, witness: witnessOf(1), settleMs });
  // The owner read is still held: the drain waits for it to its bound.
  assert.deepEqual(readoutTerms(await readout(50)), {
    snapshots: [],
    unread: 0,
    unscoped: [READ_SNAPSHOT],
    terms: { ownerUnknown: 1 }
  });
  // Answered and vouched for: the same worker is read.
  trees.answerAll();
  assert.deepEqual(readoutTerms(await readout(200)), { snapshots: [READ_SNAPSHOT], unread: 0, terms: { readable: 1 } });
});

/**
 * An owner answer describes the page's frame tree when the page's main thread
 * got to it, which can be after a navigation replaced the worker's owner. It
 * counts only when the worker answers a command sent once the answer is in
 * hand: a worker that has gone by then, whose command errors, or that goes
 * while its command is in flight leaves its owner unknown, never a guess that
 * credits or excludes it: it is handed over unscoped, and the collection
 * counts it unread, a disclosed loss, since each of these recorded a call.
 */
test("an owner answer counts only when the worker vouches for it after it arrives", async () => {
  const installer = new FingerprintWorkerRealmInstaller(FIXTURE_SITE_KEY);
  const trees = heldFrameTrees();
  const vouches = new Map<string, () => void>();
  let readingOut = false;
  const scripted = scriptedChannel((command) => {
    if (command.method === "Target.attachToTarget") return { sessionId: "page-session" };
    if (command.method === "Page.getFrameTree") return trees.frameTree({ frame: { id: "main-frame", loaderId: "loader-1" } });
    if (command.method === "Runtime.evaluate") {
      scripted.emit(emission(installer, command.sessionId!, 1, "closed", READ_SNAPSHOT));
      return { result: { type: "boolean", value: true } };
    }
    if (command.method === "Debugger.getScriptSource") {
      // The readout's own barrier answers at once; the vouch is up to the test.
      if (readingOut) return { debuggerDisabled: true };
      if (command.sessionId === "errors") return new Error("Internal error");
      if (command.sessionId === "goes-while-asked") return new Promise(() => undefined);
      return new Promise((resolve) => vouches.set(command.sessionId!, () => resolve({ debuggerDisabled: true })));
    }
    return {};
  });
  const session = new DedicatedWorkerAttachSession(scripted.channel, [installer]);
  await session.attachToPage("page-target-id");
  const workers = ["gone-first", "errors", "goes-while-asked", "vouched"];
  for (const sessionId of workers) scripted.emit(attachEvent(sessionId));
  await session.settle(1_000);
  const detach = (sessionId: string) =>
    scripted.emit({ method: "Target.detachedFromTarget", sessionId: "page-session", params: { sessionId } });

  detach("gone-first");
  trees.answerAll();
  await new Promise((resolve) => setImmediate(resolve));
  detach("goes-while-asked");
  vouches.get("vouched")!();
  await new Promise((resolve) => setImmediate(resolve));
  // The worker gone before the answer arrived gets no vouch to send.
  assert.equal(commandsFor(scripted.sent, "gone-first").includes("Debugger.getScriptSource"), false);

  readingOut = true;
  const pending = installer.readout({ session, witness: witnessOf(workers.length), settleMs: 100 });
  trees.answerAll();
  const readout = await pending;
  assert.deepEqual(readoutTerms(readout), {
    snapshots: [READ_SNAPSHOT],
    unread: 0,
    unscoped: [READ_SNAPSHOT, READ_SNAPSHOT, READ_SNAPSHOT],
    terms: { readable: 1, ownerUnknown: 3 }
  });
  const collection = await collectFingerprintObservationsWithCoverage([], readout);
  assert.deepEqual([collection.attemptedWorkerRealms, collection.readableWorkerRealms], [4, 1]);
});

/**
 * The October news sweep's commonest worker loss. A blob worker runs one job
 * and ends, often within a second, while the page's busy main thread holds the
 * owner read's frame tree; by the time the answer arrives the worker can no
 * longer vouch for it, so its owner stays unknown although its document never
 * changed. Its whole stream is in hand all the same. One that recorded nothing
 * has nothing to credit to any document and is no loss; one that recorded a
 * call stays one unread realm, never credited.
 */
test("readout: a worker gone before it could vouch for its owner read is no loss when it recorded nothing, and unread when it recorded a call", async () => {
  const installer = new FingerprintWorkerRealmInstaller(FIXTURE_SITE_KEY);
  const trees = heldFrameTrees();
  let readingOut = false;
  const scripted = scriptedChannel((command) => {
    if (command.method === "Target.attachToTarget") return { sessionId: "page-session" };
    if (command.method === "Page.getFrameTree") {
      const tree = { frame: { id: "main-frame", loaderId: "loader-1" } };
      return readingOut ? { frameTree: tree } : trees.frameTree(tree);
    }
    if (command.method === "Runtime.evaluate") {
      scripted.emit(emission(installer, command.sessionId!, 1, "closed"));
      return { result: { type: "boolean", value: true } };
    }
    return {};
  });
  const session = new DedicatedWorkerAttachSession(scripted.channel, [installer]);
  await session.attachToPage("page-target-id");
  for (const sessionId of ["quiet", "fingerprinted"]) scripted.emit(attachEvent(sessionId));
  await session.settle(1_000);
  scripted.emit(emission(installer, "fingerprinted", 2, "open"));
  scripted.emit(emission(installer, "fingerprinted", 3, "closed", READ_SNAPSHOT));
  // Both end before the held owner answer arrives: neither can vouch for it.
  for (const sessionId of ["quiet", "fingerprinted"]) {
    scripted.emit({ method: "Target.detachedFromTarget", sessionId: "page-session", params: { sessionId } });
  }
  trees.answerAll();
  await new Promise((resolve) => setImmediate(resolve));

  readingOut = true;
  const readout = await installer.readout({ session, witness: witnessOf(2), settleMs: 100 });
  const collection = await collectFingerprintObservationsWithCoverage([], readout);
  assert.deepEqual(
    [collection.attemptedWorkerRealms, collection.readableWorkerRealms],
    [1, 0],
    "only the worker that recorded a call is a loss"
  );
  assert.deepEqual(collection.observations, { events: [], detections: [] }, "an unscoped worker is never credited");
  assert.deepEqual(readoutTerms(readout), {
    snapshots: [],
    unread: 0,
    unscoped: [EMPTY_SNAPSHOT, READ_SNAPSHOT],
    terms: { ownerUnknown: 2 }
  });
});

/**
 * What the collection makes of an unscoped realm: unread whenever its whole
 * snapshot records anything at all (a call count, a detection, a withheld
 * summary) or is not one the observer emits, and no realm at all when it
 * records nothing. Never credited, and never read: one that recorded nothing
 * must not make a visit that read no frame look read.
 */
test("an unscoped worker realm is unread whenever its snapshot records anything, and no realm at all when it records nothing", async () => {
  const canvasDetection = {
    kind: "canvas-fingerprinting",
    heuristic: "openwpm-canvas-v1",
    count: 1,
    evidence: { readApis: ["canvas.getImageData"], maxCanvasWidth: 200, maxCanvasHeight: 60, maxDistinctTextCharacters: 30, maxTextWriteCalls: 1 }
  };
  const recordedSomething = [
    READ_SNAPSHOT,
    JSON.stringify({ detections: [canvasDetection], events: {} }),
    JSON.stringify({ detections: [], events: {}, canvasFontEvidenceBounded: true }),
    "not json",
    JSON.stringify({ detections: [], events: { "canvas.getImageData": 0 } })
  ];
  for (const snapshot of recordedSomething) {
    const collection = await collectFingerprintObservationsWithCoverage([], {
      readableSnapshots: [],
      unscopedSnapshots: [snapshot],
      unreadRealms: 0,
      sharedWorkersEndedAtOnce: 0
    });
    assert.deepEqual([collection.attemptedWorkerRealms, collection.readableWorkerRealms], [1, 0], snapshot);
    assert.deepEqual(collection.observations, { events: [], detections: [] }, `${snapshot}: never credited`);
  }
  const nothing = await collectFingerprintObservationsWithCoverage([], {
    readableSnapshots: [],
    unscopedSnapshots: [EMPTY_SNAPSHOT, EMPTY_SNAPSHOT],
    unreadRealms: 0,
    sharedWorkersEndedAtOnce: 0
  });
  assert.deepEqual([nothing.attemptedWorkerRealms, nothing.readableWorkerRealms], [0, 0]);
  // Beside a read realm and an unread one it moves neither count, and an
  // unscoped realm that recorded a call adds one unread realm and no evidence.
  const beside = await collectFingerprintObservationsWithCoverage([], {
    readableSnapshots: [READ_SNAPSHOT],
    unscopedSnapshots: [EMPTY_SNAPSHOT, LATER_SNAPSHOT],
    unreadRealms: 1,
    sharedWorkersEndedAtOnce: 0
  });
  assert.deepEqual([beside.attemptedWorkerRealms, beside.readableWorkerRealms], [3, 1]);
  assert.deepEqual(beside.observations.events, [{ api: "canvas.getImageData", count: 1 }]);
});

/**
 * fingerprint-observer@10: a shared worker that ended at once is passed
 * through as counted and is no realm at all, read or unread, beside realms of
 * either kind.
 */
test("shared workers that ended at once pass through the collection apart from every realm term", async () => {
  const alone = await collectFingerprintObservationsWithCoverage([], {
    readableSnapshots: [],
    unscopedSnapshots: [],
    unreadRealms: 0,
    sharedWorkersEndedAtOnce: 2
  });
  assert.deepEqual(
    [alone.attemptedWorkerRealms, alone.readableWorkerRealms, alone.sharedWorkersEndedAtOnce],
    [0, 0, 2]
  );
  const beside = await collectFingerprintObservationsWithCoverage([], {
    readableSnapshots: [READ_SNAPSHOT],
    unscopedSnapshots: [LATER_SNAPSHOT],
    unreadRealms: 1,
    sharedWorkersEndedAtOnce: 1
  });
  assert.deepEqual(
    [beside.attemptedWorkerRealms, beside.readableWorkerRealms, beside.sharedWorkersEndedAtOnce],
    [3, 1, 1]
  );
  assert.deepEqual(beside.observations.events, [{ api: "canvas.getImageData", count: 1 }]);
});

test("a nested worker's owner follows its parent's read, however late it answers", async () => {
  const installer = new FingerprintWorkerRealmInstaller(FIXTURE_SITE_KEY);
  const trees = heldFrameTrees();
  const scripted = scriptedChannel((command) => {
    if (command.method === "Target.attachToTarget") return { sessionId: "page-session" };
    if (command.method === "Page.getFrameTree") return trees.frameTree({ frame: { id: "main-frame", loaderId: "loader-1" } });
    if (command.method === "Runtime.evaluate") {
      scripted.emit(emission(installer, command.sessionId!, 1, "closed", READ_SNAPSHOT));
      return { result: { type: "boolean", value: true } };
    }
    return {};
  });
  const session = new DedicatedWorkerAttachSession(scripted.channel, [installer]);
  await session.attachToPage("page-target-id");
  scripted.emit(attachEvent("parent"));
  await session.settle(1_000);
  scripted.emit(attachEvent("child", "worker", { arrivedOn: "parent" }));
  await session.settle(1_000);
  // Only the parent's owner is read; the child waits on that read.
  assert.equal(commandsFor(scripted.sent, "parent").includes("Page.getFrameTree"), false);
  assert.equal(scripted.sent.filter((command) => command.method === "Page.getFrameTree").length, 1);

  const pending = installer.readout({ session, witness: witnessOf(2), settleMs: 500 });
  setTimeout(() => trees.answerAll(), 30);
  assert.deepEqual(readoutTerms(await pending), {
    snapshots: [READ_SNAPSHOT, READ_SNAPSHOT],
    unread: 0,
    terms: { readable: 2 }
  });
});

/**
 * Scope is judged at the freeze. A worker whose document was not in the
 * page's frames at the freeze is excluded even while it is still attached,
 * its detach not yet arrived; and a worker whose document was current at the
 * freeze keeps the term its state gives it when its frame navigates during
 * the drain and ends it.
 */
test("readout: each worker's scope is its owner document at the freeze, attached or gone", async () => {
  let childLoader = "child-loader-1";
  const realms = await scriptedWorkerRealms({
    frameTree: () => ({
      frame: { id: "main-frame", loaderId: "loader-1" },
      childFrames: [{ frame: { id: "child-frame", loaderId: childLoader } }]
    })
  });
  for (const sessionId of ["child-worker", "busy"]) {
    realms.scripted.emit(attachEvent(sessionId, "worker", { ownerFrame: sessionId === "busy" ? "main-frame" : "child-frame" }));
  }
  await realms.session.settle(1_000);
  realms.emit("child-worker", 2, "open");
  realms.emit("child-worker", 3, "closed", READ_SNAPSHOT);
  // The main document's worker is mid-task at the freeze, so the drain waits.
  realms.emit("busy", 2, "open");

  const pending = realms.readout(2, 1_000);
  // During the drain the child frame navigates, which ends its worker.
  childLoader = "child-loader-2";
  realms.detach("child-worker");
  setTimeout(() => realms.emit("busy", 3, "closed", LATER_SNAPSHOT), 30);
  assert.deepEqual(readoutTerms(await pending), {
    snapshots: [READ_SNAPSHOT, LATER_SNAPSHOT],
    unread: 0,
    terms: { readable: 2 }
  });

  // The child frame's document is not the worker's any more. A worker of it
  // still attached, its detach not yet arrived, is excluded all the same.
  childLoader = "child-loader-3";
  const stillAttached = await scriptedWorkerRealms({
    frameTree: () => ({
      frame: { id: "main-frame", loaderId: "loader-1" },
      childFrames: [{ frame: { id: "child-frame", loaderId: childLoader } }]
    })
  });
  childLoader = "child-loader-1";
  stillAttached.scripted.emit(attachEvent("attached", "worker", { ownerFrame: "child-frame" }));
  await stillAttached.session.settle(1_000);
  stillAttached.emit("attached", 2, "open");
  stillAttached.emit("attached", 3, "closed", READ_SNAPSHOT);
  childLoader = "child-loader-2";
  assert.deepEqual(readoutTerms(await stillAttached.readout(1)), { snapshots: [], unread: 0, terms: { ownerReplaced: 1 } });
});

/**
 * The worker realm path adds no merge of its own: a snapshot delivered as a
 * worker realm is normalized and merged exactly as the same text delivered as
 * a frame, and what the collection rejects for a frame it rejects for a
 * worker, counted as an unread realm.
 */
test("the same snapshot text merges identically as a frame and as a worker realm", async () => {
  const canvas = {
    kind: "canvas-fingerprinting",
    heuristic: "openwpm-canvas-v1",
    count: 1,
    evidence: { readApis: ["canvas.getImageData"], maxCanvasWidth: 200, maxCanvasHeight: 60, maxDistinctTextCharacters: 30, maxTextWriteCalls: 1 }
  };
  const first = JSON.stringify({ detections: [canvas], events: { "canvas.getImageData": 1 } });
  const second = JSON.stringify({
    detections: [{ ...canvas, evidence: { ...canvas.evidence, readApis: ["canvas.convertToBlob"], maxCanvasWidth: 300 } }],
    events: { "canvas.convertToBlob": 1, "canvas.getImageData": 2 }
  });
  const asFrames = await collectFingerprintObservationsWithCoverage([
    { evaluate: async () => first },
    { evaluate: async () => second }
  ]);
  const asFrameAndWorker = await collectFingerprintObservationsWithCoverage([{ evaluate: async () => first }], {
    readableSnapshots: [second],
    unscopedSnapshots: [],
    unreadRealms: 0,
    sharedWorkersEndedAtOnce: 0
  });
  const asWorkers = await collectFingerprintObservationsWithCoverage([], {
    readableSnapshots: [first, second],
    unscopedSnapshots: [],
    unreadRealms: 0,
    sharedWorkersEndedAtOnce: 0
  });
  assert.deepEqual(asFrameAndWorker.observations, asFrames.observations);
  assert.deepEqual(asWorkers.observations, asFrames.observations);
  assert.equal(asFrames.observations.detections[0].count, 2);
  assert.deepEqual(
    { ...asFrameAndWorker, observations: undefined },
    {
      observations: undefined,
      attemptedFrames: 1,
      readableFrames: 1,
      listenerAttributionLostFrames: 0,
      canvasEvidenceBoundedFrames: 0,
      canvasFontEvidenceBoundedFrames: 0,
      summaryWithheldFrames: 0,
      attemptedWorkerRealms: 1,
      readableWorkerRealms: 1,
      sharedWorkersEndedAtOnce: 0
    }
  );

  const rejected = await collectFingerprintObservationsWithCoverage([], {
    readableSnapshots: [
      "not json",
      JSON.stringify({ detections: [], events: { "canvas.toDataURL": 1 }, listenerAttributionLost: true }),
      // fingerprint-observer@7: a worker realm whose canvas or font
      // measurements overflowed a bound stays unread, as its null snapshot
      // made it before, rather than merging with the bounded summary missing.
      JSON.stringify({ detections: [], events: { "canvas.measureText": 200 }, canvasFontEvidenceBounded: true }),
      JSON.stringify({ detections: [], events: { "canvas.toDataURL": 1 }, canvasEvidenceBounded: true }),
      first
    ],
    unscopedSnapshots: [],
    unreadRealms: 2,
    sharedWorkersEndedAtOnce: 0
  });
  assert.deepEqual(
    { ...rejected, observations: undefined },
    {
      observations: undefined,
      attemptedFrames: 0,
      readableFrames: 0,
      listenerAttributionLostFrames: 0,
      canvasEvidenceBoundedFrames: 0,
      canvasFontEvidenceBoundedFrames: 0,
      summaryWithheldFrames: 0,
      attemptedWorkerRealms: 7,
      readableWorkerRealms: 1,
      sharedWorkersEndedAtOnce: 0
    }
  );
});

async function reserveLoopbackPort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const reservation = createNetServer();
    reservation.once("error", reject);
    reservation.listen(0, "127.0.0.1", () => {
      const bound = reservation.address();
      const port = bound && typeof bound === "object" ? bound.port : null;
      reservation.close(() => (port === null ? reject(new Error("no port")) : resolve(port)));
    });
  });
}

async function startFixtureServer(
  t: TestContext,
  handler: (request: IncomingMessage, response: ServerResponse) => void
): Promise<number> {
  const server = createServer(handler);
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
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return address.port;
}

type PausedWorkerHarness = {
  page: Page;
  channel: DevtoolsChannel;
  session: DedicatedWorkerAttachSession;
  installer: FingerprintWorkerRealmInstaller;
  /** Playwright's own record of the page's dedicated workers, as the scanner keeps it. */
  witness: DedicatedWorkerWitness;
  /** Every worker the channel attached, in attach order. */
  workers: AttachedWorker[];
  crashed: () => boolean;
  browser: Browser;
  devtoolsPort: number;
  /** The visit's shared-worker channel, when the harness registered one with an attacher. */
  sharedVisit: SharedWorkerVisitChannel | null;
  /** The channel's Target and Inspector events and the session's commands, in order (see traceChannel). */
  trace: readonly string[];
};

type SharedWorkerHarnessOptions = {
  /** Register the visit with this browser's shared-worker attacher, as the scanner does. */
  attacher?: SharedWorkerAttacher;
  /** Tests only: lose the attacher's race on purpose. */
  attachStepDelayMs?: number;
  /** Tests only: wait in each main-script pause before the install, so another client's release can land in it. */
  holdDelayMs?: number;
};

/**
 * A browser with a loopback DevTools port, one page, and the scanner's worker
 * realm channel attached to that page with the production fingerprint
 * installer and watching the page's browser context for shared workers,
 * exactly as the scanner opens it in an arm without GPC. A test may
 * put one installer ahead of it, as the GPC arm does. With `sharedWorkers`
 * it also opens the browser's shared-worker attacher on its own thread and
 * registers the visit's context with it, as the scanner does.
 */
async function openPausedWorkerHarness(
  t: TestContext,
  options: {
    before?: WorkerRealmInstaller;
    launchArgs?: string[];
    sharedWorkers?: boolean;
    attachStepDelayMs?: number;
    holdDelayMs?: number;
  } = {}
): Promise<PausedWorkerHarness> {
  const devtoolsPort = await reserveLoopbackPort();
  const browser = await chromium.launch({
    headless: true,
    args: [`--remote-debugging-port=${devtoolsPort}`, ...(options.launchArgs ?? [])]
  });
  t.after(() => browser.close());
  const attacher = options.sharedWorkers ? await openSharedWorkerAttacher(t, devtoolsPort) : undefined;
  return openVisitHarness(t, browser, devtoolsPort, {
    before: options.before,
    ...(attacher ? { attacher } : {}),
    ...(options.attachStepDelayMs !== undefined ? { attachStepDelayMs: options.attachStepDelayMs } : {}),
    ...(options.holdDelayMs !== undefined ? { holdDelayMs: options.holdDelayMs } : {})
  });
}

/** The browser's one shared-worker attacher, on its own thread, closed with the test. */
async function openSharedWorkerAttacher(t: TestContext, devtoolsPort: number): Promise<SharedWorkerAttacher> {
  const attacher = await SharedWorkerAttacher.open(await devtoolsBrowserWebSocketUrl(devtoolsPort));
  t.after(() => attacher.close());
  return attacher;
}

/** One visit on an already launched browser: its own context, page, channel and installer. */
async function openVisitHarness(
  t: TestContext,
  browser: Browser,
  devtoolsPort: number,
  options: { before?: WorkerRealmInstaller } & SharedWorkerHarnessOptions = {}
): Promise<PausedWorkerHarness> {
  const context = await browser.newContext();
  t.after(() => context.close().catch(() => undefined));
  const page = await context.newPage();
  let crashed = false;
  page.on("crash", () => {
    crashed = true;
  });
  const witness = new DedicatedWorkerWitness();
  page.on("worker", (worker) => witness.observe(worker.url()));
  const targetSession = await context.newCDPSession(page);
  const info = (await targetSession.send("Target.getTargetInfo")) as {
    targetInfo: { targetId: string; browserContextId: string };
  };
  await targetSession.detach();
  const channel = await openDevtoolsBrowserChannel(await devtoolsBrowserWebSocketUrl(devtoolsPort));
  const traced = traceChannel(channel);
  const installer = new FingerprintWorkerRealmInstaller(FIXTURE_SITE_KEY);
  const workers: AttachedWorker[] = [];
  // Records which workers were attached; the production installer runs after
  // it, unwrapped, so it hears every channel event and the channel's close.
  const attachRecorder: WorkerRealmInstaller = {
    async install(worker: AttachedWorker) {
      workers.push(worker);
    },
    concluded() {}
  };
  const installers = [attachRecorder, ...(options.before ? [options.before] : []), installer];
  const session = new DedicatedWorkerAttachSession(traced.channel, installers);
  t.after(() => session.close());
  await session.watchSharedWorkers(info.targetInfo.browserContextId);
  await session.attachToPage(info.targetInfo.targetId);
  let sharedVisit: SharedWorkerVisitChannel | null = null;
  if (options.attacher) {
    sharedVisit = await options.attacher.register({
      browserContextId: info.targetInfo.browserContextId,
      pageTargetId: info.targetInfo.targetId,
      installCommands: installer.sharedWorkerInstallCommands(),
      ...(options.attachStepDelayMs !== undefined ? { attachStepDelayMsForTests: options.attachStepDelayMs } : {}),
      ...(options.holdDelayMs !== undefined ? { holdDelayMsForTests: options.holdDelayMs } : {})
    });
    installer.watchSharedWorkers(sharedVisit);
    const registered = sharedVisit;
    t.after(() => registered.unregister());
  }
  return {
    page,
    channel,
    session,
    installer,
    witness,
    workers,
    crashed: () => crashed,
    browser,
    devtoolsPort,
    sharedVisit,
    trace: traced.lines
  };
}

const CHANNEL_TRACE_LINES = 300;

/**
 * The channel as the session sees it, writing down in order every command the
 * session sends and every Target and Inspector event the channel delivers, so
 * a test can say why a worker is missing. Only the first lines are kept.
 */
function traceChannel(channel: DevtoolsChannel): { channel: DevtoolsChannel; lines: string[] } {
  const startedAt = Date.now();
  const lines: string[] = [];
  const write = (line: string): void => {
    if (lines.length < CHANNEL_TRACE_LINES) lines.push(`${Date.now() - startedAt} ms ${line}`);
  };
  const short = (id: unknown): string => (typeof id === "string" ? id.slice(-8) : "-");
  channel.onEvent((event) => {
    if (!event.method.startsWith("Target.") && !event.method.startsWith("Inspector.")) return;
    const info = event.params.targetInfo as { type?: unknown; url?: unknown } | undefined;
    write(
      `event ${event.method} on ${short(event.sessionId)} session ${short(event.params.sessionId)} ` +
        `${String(info?.type ?? "")} ${String(info?.url ?? "")} waiting ${String(event.params.waitingForDebugger ?? "")}`
    );
  });
  return {
    lines,
    channel: {
      ...channel,
      async send(method, params, sessionId) {
        const sentAt = Date.now();
        try {
          const answer = await channel.send(method, params, sessionId);
          write(`command ${method} on ${short(sessionId)} answered after ${Date.now() - sentAt} ms`);
          return answer;
        } catch (error) {
          write(`command ${method} on ${short(sessionId)} failed after ${Date.now() - sentAt} ms: ${String(error)}`);
          throw error;
        }
      }
    }
  };
}

/**
 * What the harness saw when no recorded worker belongs to a script: the
 * beacons that arrived, the session's own attach records, the workers and
 * frames Playwright saw, whether the page crashed, and the channel trace. The frame test has failed
 * this way on hosted Linux runners, with its wait for both beacons running
 * out.
 */
function describeMissingWorker(
  harness: PausedWorkerHarness,
  done: readonly string[],
  scriptOf: ReadonlyMap<string, string>
): string {
  return JSON.stringify({
    beacons: done,
    scriptBySession: [...scriptOf].map(([sessionId, script]) => [sessionId.slice(-8), script]),
    recorded: harness.workers.map((worker) => worker.sessionId.slice(-8)),
    sessionRecords: harness.session.attachedDedicatedWorkers().map((worker) => ({
      session: worker.sessionId.slice(-8),
      waiting: worker.waitingForDebugger,
      released: worker.released,
      detached: worker.detached,
      detachedWhilePaused: worker.detachedWhilePaused
    })),
    sessionUrls: [...harness.session.attachedDedicatedUrlCounts()],
    channelLost: harness.session.isChannelLost(),
    playwrightWorkers: harness.page.workers().map((worker) => worker.url()),
    witnessUrls: [...harness.witness.urlCounts()],
    frames: harness.page.frames().map((frame) => frame.url()),
    pageCrashed: harness.crashed(),
    trace: harness.trace
  });
}

async function waitFor(condition: () => boolean, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** A follow-up evaluate answers only while the page's renderer is alive. */
async function pageStillAnswers(page: Page): Promise<boolean> {
  return Promise.race([
    page.evaluate(() => 1 + 1).then(
      (value) => value === 2,
      () => false
    ),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 5_000))
  ]);
}

/** The production readout at one freeze, with the scanner's witness and channel. */
function readWorkerRealms(harness: PausedWorkerHarness, settleMs = 2_000): Promise<WorkerFingerprintRealmReadout> {
  return harness.installer.readout({ session: harness.session, witness: harness.witness, settleMs });
}

/** One worker realm's snapshot through the collection every frame goes through. */
function collectWorkerSnapshot(snapshot: string) {
  return collectFingerprintObservationsWithCoverage([], {
    readableSnapshots: [snapshot],
    unscopedSnapshots: [],
    unreadRealms: 0,
    sharedWorkersEndedAtOnce: 0
  });
}

type WorkerFixtureRoutes = {
  page: string;
  scripts?: Record<string, string>;
  /** Deliver this worker's script body in a later network turn than its headers. */
  streamedScript?: string;
  /** Optional fixture action after sending the document to Chromium. */
  afterPageSent?: () => void;
  /** Serve the page and its scripts cross-origin isolated, so SharedArrayBuffer exists. */
  crossOriginIsolated?: boolean;
};

/** A local page and its worker scripts, with a `/done/<name>` beacon the scripts can call. */
async function startWorkerFixture(
  t: TestContext,
  routes: WorkerFixtureRoutes | (() => WorkerFixtureRoutes)
): Promise<{ origin: string; done: string[] }> {
  const done: string[] = [];
  const port = await startFixtureServer(t, (request, response) => {
    const url = new URL(request.url ?? "/", "http://fixture.test");
    if (url.pathname.startsWith("/done/")) {
      done.push(url.pathname.slice("/done/".length));
      response.writeHead(204);
      response.end();
      return;
    }
    const current = typeof routes === "function" ? routes() : routes;
    const isolation: Record<string, string> = current.crossOriginIsolated
      ? { "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" }
      : {};
    const script = current.scripts?.[url.pathname];
    if (script !== undefined) {
      response.writeHead(200, { "content-type": "text/javascript", ...isolation });
      if (url.pathname === current.streamedScript) {
        response.flushHeaders();
        setTimeout(() => response.end(script), 100);
        return;
      }
      response.end(script);
      return;
    }
    if (url.pathname !== "/") {
      response.writeHead(404);
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", ...isolation });
    response.end(current.page);
    current.afterPageSent?.();
  });
  return { origin: `http://127.0.0.1:${port}`, done };
}

/** 2D text on an OffscreenCanvas read back whole: the openwpm-canvas-v1 shape. */
const CANVAS_READ_SOURCE =
  "const canvas = new OffscreenCanvas(200, 60); const context = canvas.getContext('2d'); " +
  "context.fillText('abcdefghijklmnopqrstuvwxyz0123', 2, 20); context.getImageData(0, 0, 200, 60);";

/**
 * Design test 9, the paused-install crash guard. A worker paused before its
 * first statement has a partly initialized global, and reading a lazily
 * initialized worker global there (self.location) or creating a WebGL context
 * crashes the renderer, taking the measured page and all its workers with it,
 * in every arm. This installs the compiled observer through the production
 * installer into every dedicated worker shape the scanner can meet, including
 * the ones whose script fails to load or parse, and requires the page to
 * survive, every attached worker to be installed (its install answering true
 * after its first closed snapshot reached the sink), and every runnable
 * worker to run with the observer already in place.
 *
 * It runs in the unit suite, which CI runs on every pull request, including
 * each Playwright or Chromium bump: a new Chromium can make another global
 * lazy, and this is where that shows.
 */
test("real Chromium: installing the observer into paused workers of every shape never crashes the renderer", { timeout: 60_000 }, async (t) => {
  const beacons: string[] = [];
  // A worker's own testimony that the observer was in place before its first
  // statement: the offscreen getImageData it sees is no longer native.
  const beaconSource =
    "fetch(BEACON_ORIGIN + '/beacon/' + self.name + '?wrapped=' + String(!Function.prototype.toString.call(OffscreenCanvasRenderingContext2D.prototype.getImageData).includes('[native code]')));";
  const port = await startFixtureServer(t, (request, response) => {
    const url = new URL(request.url ?? "/", "http://fixture.test");
    if (url.pathname.startsWith("/beacon/")) {
      beacons.push(`${url.pathname.slice("/beacon/".length)}${url.search}`);
      response.writeHead(204);
      response.end();
      return;
    }
    const source = beaconSource.replace("BEACON_ORIGIN", JSON.stringify(`http://${request.headers.host}`));
    const scripts: Record<string, string> = {
      "/w.js": source,
      "/m.js": `import './dep.js';\n${source}`,
      "/dep.js": "export {};",
      "/nested.js": `${source} new Worker('/w.js', { name: 'nestedchild' });`,
      "/import-fails.js": `import './does-not-exist.js';\n${source}`,
      "/syntax.js": `${source} +++ ;;; {`
    };
    const script = scripts[url.pathname];
    if (script) {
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
    response.end(`<!doctype html><title>paused install crash guard</title><script>
      const source = ${JSON.stringify(beaconSource)}.replace("BEACON_ORIGIN", JSON.stringify(location.origin));
      new Worker('/w.js', { name: 'classic' });
      new Worker(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })), { name: 'blob' });
      new Worker('data:text/javascript,' + encodeURIComponent(source), { name: 'data' });
      new Worker('/m.js', { name: 'module', type: 'module' });
      new Worker('/nested.js', { name: 'nestedparent' });
      new Worker('/missing.js', { name: 'missing' });
      new Worker('/import-fails.js', { name: 'importfails', type: 'module' });
      new Worker('/syntax.js', { name: 'syntax' });
    </script>`);
  });

  const harness = await openPausedWorkerHarness(t);
  // Every shape above creates a worker target: the six that run, and the
  // three whose script 404s, fails an import or fails to parse.
  const expectedAttaches = 9;
  const runnableWorkers = ["blob", "classic", "data", "module", "nestedchild", "nestedparent"];
  await harness.page.goto(`http://127.0.0.1:${port}/`, { timeout: 10_000 }).catch(() => undefined);
  await waitFor(() => {
    const { installedWorkerCount, installFailedWorkerCount } = harness.installer.installDiagnostics();
    return installedWorkerCount + installFailedWorkerCount >= expectedAttaches && beacons.length >= runnableWorkers.length;
  }, 15_000);
  await harness.session.settle(5_000);

  assert.equal(harness.crashed(), false, "installing the observer into a paused worker crashed the renderer");
  assert.equal(await pageStillAnswers(harness.page), true, "the measured page must survive every paused install");
  assert.deepEqual(harness.session.attachCounts(), {
    attachedDedicatedWorkerCount: expectedAttaches,
    attachedNestedDedicatedWorkerCount: 1,
    attachedSharedWorkerCount: 0
  });
  assert.deepEqual(
    harness.installer.installDiagnostics(),
    { installedWorkerCount: expectedAttaches, installFailedWorkerCount: 0 },
    "every attached worker's install must run to its end inside the realm, reach the sink, and answer true"
  );
  assert.deepEqual(
    beacons.map((beacon) => beacon.split("?")[0]).sort(),
    runnableWorkers,
    "every runnable worker must still run after its paused install"
  );
  for (const beacon of beacons) {
    assert.match(beacon, /\?wrapped=true$/, `the observer must precede the worker's first statement: ${beacon}`);
  }
});

/**
 * One fingerprinting routine, OffscreenCanvas 2D text and readback with an
 * export, font measurement across ten fonts, and a WebGL renderer and pixel
 * read, run once in the page and once in a dedicated worker. The body is the
 * same source text in both realms.
 */
const PROBE_SOURCE = `
async function probe(name, origin) {
  const canvas = new OffscreenCanvas(200, 60);
  const context = canvas.getContext("2d");
  context.font = "14px Arial";
  context.fillText("abcdefghijklmnopqrstuvwxyz0123", 2, 20);
  context.getImageData(0, 0, 200, 60);
  await canvas.convertToBlob();
  const fontContext = new OffscreenCanvas(10, 10).getContext("2d");
  for (const font of ["Arial", "Courier New", "Georgia", "Times New Roman", "Verdana", "Tahoma", "Impact", "Comic Sans MS", "Trebuchet MS", "Palatino"]) {
    fontContext.font = "72px '" + font + "', monospace";
    fontContext.measureText("mmmmmmmmmmlli");
  }
  const gl = new OffscreenCanvas(16, 16).getContext("webgl");
  gl.getExtension('WEBGL_debug_renderer_info'); gl.getParameter(37446);
  gl.readPixels(0, 0, 16, 16, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(1024));
  await fetch(origin + "/done/" + name);
}
`;

/**
 * Worker-side events are recorded by the page realm's own wrappers and
 * heuristics, and read back through the production readout: the same routine
 * yields the same events and the same detections in a worker as in the page,
 * through the same collection.
 */
test("real Chromium: a dedicated worker records the same events and detections as the page for the same routine", { timeout: 60_000 }, async (t) => {
  const { origin, done } = await startWorkerFixture(t, {
    page: `<!doctype html><title>realm parity</title><script>${PROBE_SOURCE}
      probe("page", location.origin).then(() => new Worker("/probe.js", { name: "worker" }));
    </script>`,
    scripts: { "/probe.js": `${PROBE_SOURCE}\nprobe(self.name, self.location.origin);` }
  });

  const harness = await openPausedWorkerHarness(t);
  await harness.page.addInitScript(fingerprintObserverInitScript, FIXTURE_SITE_KEY);
  await harness.page.goto(`${origin}/`, { timeout: 10_000 });
  await waitFor(() => done.length >= 2, 15_000);
  assert.deepEqual(done.sort(), ["page", "worker"]);

  const pageCollection = await collectFingerprintObservationsWithCoverage([harness.page.mainFrame()]);
  const readout = await readWorkerRealms(harness);
  assert.equal(readout.unreadRealms, 0);
  assert.equal(readout.readableSnapshots.length, 1);
  const workerCollection = await collectFingerprintObservationsWithCoverage([], readout);

  assert.equal(pageCollection.readableFrames, 1);
  assert.equal(workerCollection.readableWorkerRealms, 1, "the worker realm's snapshot must be one the collection accepts");
  assert.deepEqual(
    workerCollection.observations,
    pageCollection.observations,
    "the worker realm must record exactly what the page records for the same routine"
  );
  assert.deepEqual(
    workerCollection.observations.detections.map((detection) => detection.heuristic).sort(),
    ["canvas-font-probing-v1", "openwpm-canvas-v1", "webgl-entropy-read-v1"]
  );
  const canvas = workerCollection.observations.detections.find((detection) => detection.kind === "canvas-fingerprinting");
  assert.deepEqual(canvas?.evidence, {
    readApis: ["canvas.convertToBlob", "canvas.getImageData"],
    maxCanvasWidth: 200,
    maxCanvasHeight: 60,
    maxDistinctTextCharacters: 30,
    maxTextWriteCalls: 1
  });
  assert.deepEqual(harness.installer.installDiagnostics(), { installedWorkerCount: 1, installFailedWorkerCount: 0 });

  // One collection over the page and the worker counts the routine twice,
  // once per realm, and nothing more.
  const both = await collectFingerprintObservationsWithCoverage([harness.page.mainFrame()], await readWorkerRealms(harness));
  const canvasReads = both.observations.events.find((event) => event.api === "canvas.getImageData");
  assert.equal(canvasReads?.count, 2);
  assert.equal(both.observations.detections.find((detection) => detection.kind === "canvas-fingerprinting")?.count, 2);
});

/** Design test 1: a blob: worker's text, readback and export, read back as one canvas detection. */
test("real Chromium: a blob worker's OffscreenCanvas text, readback and export reach the canvas heuristic", { timeout: 60_000 }, async (t) => {
  const workerSource = `(async () => { ${CANVAS_READ_SOURCE} await canvas.convertToBlob(); await fetch(ORIGIN + '/done/blob'); })();`;
  const { origin, done } = await startWorkerFixture(t, {
    page: `<!doctype html><title>blob worker</title><script>
      new Worker(URL.createObjectURL(new Blob([${JSON.stringify(workerSource)}.replace("ORIGIN", JSON.stringify(location.origin))], { type: "text/javascript" })));
    </script>`
  });
  const harness = await openPausedWorkerHarness(t);
  await harness.page.goto(`${origin}/`, { timeout: 10_000 });
  await waitFor(() => done.length >= 1, 15_000);

  const collection = await collectFingerprintObservationsWithCoverage([], await readWorkerRealms(harness));
  assert.deepEqual([collection.attemptedWorkerRealms, collection.readableWorkerRealms], [1, 1]);
  assert.deepEqual(collection.observations.detections, [
    {
      kind: "canvas-fingerprinting",
      heuristic: "openwpm-canvas-v1",
      count: 1,
      evidence: {
        readApis: ["canvas.convertToBlob", "canvas.getImageData"],
        maxCanvasWidth: 200,
        maxCanvasHeight: 60,
        maxDistinctTextCharacters: 30,
        maxTextWriteCalls: 1
      }
    }
  ]);
  assert.deepEqual(
    collection.observations.events.map((event) => event.api).sort(),
    ["canvas.convertToBlob", "canvas.getImageData"]
  );
});

test("real Chromium: a worker started by another worker is observed in its own realm", { timeout: 60_000 }, async (t) => {
  const { origin, done } = await startWorkerFixture(t, {
    page: `<!doctype html><title>nested worker</title><script>new Worker("/parent.js", { name: "parent" });</script>`,
    scripts: {
      "/parent.js":
        `const childSource = ${JSON.stringify(`${PROBE_SOURCE}\nprobe(self.name, ORIGIN);`)}.replace("ORIGIN", JSON.stringify(self.location.origin));\n` +
        "new Worker(URL.createObjectURL(new Blob([childSource], { type: 'text/javascript' })), { name: 'child' });\n" +
        "fetch(self.location.origin + '/done/parent');"
    }
  });

  const harness = await openPausedWorkerHarness(t);
  await harness.page.goto(`${origin}/`, { timeout: 10_000 });
  await waitFor(() => done.length >= 2, 15_000);
  assert.deepEqual(done.sort(), ["child", "parent"]);

  assert.deepEqual(
    harness.workers.map((worker) => worker.nested),
    [false, true]
  );
  const readout = await readWorkerRealms(harness);
  assert.equal(readout.unreadRealms, 0);
  assert.equal(readout.diagnostics.attachedNested, 1);
  const collections = await Promise.all(readout.readableSnapshots.map((snapshot) => collectWorkerSnapshot(snapshot)));
  assert.deepEqual(
    collections.map((collection) => collection.observations.detections.map((detection) => detection.heuristic).sort()),
    [[], ["canvas-font-probing-v1", "openwpm-canvas-v1", "webgl-entropy-read-v1"]],
    "the parent only starts the child, and the child's own calls are recorded in its own realm"
  );
  assert.deepEqual(collections[0].observations, { events: [], detections: [] });
  assert.deepEqual(harness.installer.installDiagnostics(), { installedWorkerCount: 2, installFailedWorkerCount: 0 });
});

/**
 * Design tests 5 and 7: a worker that fingerprints and then closes itself or
 * throws still delivers its task's closed snapshot, and a worker that throws
 * before any call is installed, read and clean.
 */
test("real Chromium: a worker that closes itself or throws right after fingerprinting is read, and one that throws first reads clean", { timeout: 60_000 }, async (t) => {
  const { origin, done } = await startWorkerFixture(t, {
    page: `<!doctype html><title>worker exits</title><script>
      const closes = new Worker("/closes.js");
      const throwsAfter = new Worker("/throws-after.js");
      const throwsFirst = new Worker("/throws-first.js");
      for (const [name, worker] of [["closes", closes], ["throwsafter", throwsAfter], ["throwsfirst", throwsFirst]]) {
        worker.onerror = (event) => { event.preventDefault(); fetch("/done/" + name); };
      }
      setTimeout(() => fetch("/done/closes"), 500);
    </script>`,
    scripts: {
      "/closes.js": `${CANVAS_READ_SOURCE} self.close();`,
      "/throws-after.js": `${CANVAS_READ_SOURCE} throw new Error("after");`,
      "/throws-first.js": `throw new Error("first");`
    }
  });
  const harness = await openPausedWorkerHarness(t);
  await harness.page.goto(`${origin}/`, { timeout: 10_000 });
  await waitFor(() => done.length >= 3, 15_000);
  assert.deepEqual(done.sort(), ["closes", "throwsafter", "throwsfirst"]);

  const readout = await readWorkerRealms(harness);
  assert.equal(readout.unreadRealms, 0, JSON.stringify(readout.diagnostics));
  assert.equal(readout.diagnostics.readable, 3);
  const heuristics = (
    await Promise.all(readout.readableSnapshots.map((snapshot) => collectWorkerSnapshot(snapshot)))
  ).map((collection) => collection.observations.detections.map((detection) => detection.heuristic).join(","));
  assert.deepEqual(heuristics.sort(), ["", "openwpm-canvas-v1", "openwpm-canvas-v1"]);
});

/**
 * Design test 6, as this Chromium behaves. A worker whose task is still
 * running at the freeze has said "open" and nothing since, so it reads as
 * unread, never as the clean state before its task began. The drain waits for
 * the task's closed snapshot, so a task that ends within the bound is read,
 * and a task that outlasts it is read at the next freeze once it has ended.
 *
 * The design measured a page's worker.terminate() mid-task as a realm that
 * never delivers its closed snapshot. Chromium 153 lets the terminated task
 * run to its end, or forcibly ends it after about two seconds, and in both
 * cases runs the task's microtask checkpoint, so the closed snapshot arrives
 * just before the target detaches. What a freeze can cut off is a task still
 * running when the drain ends, which this test pins.
 */
test("real Chromium: a worker mid-task at the freeze is unread until its task's closed snapshot arrives", { timeout: 60_000 }, async (t) => {
  const { origin, done } = await startWorkerFixture(t, {
    page: `<!doctype html><title>workers mid-task</title><script>
      for (const name of ["long", "short"]) {
        const worker = new Worker("/" + name + ".js");
        worker.onmessage = () => fetch("/done/" + name);
      }
    </script>`,
    scripts: {
      "/long.js": `${CANVAS_READ_SOURCE} postMessage("read"); const until = Date.now() + 3000; while (Date.now() < until) {}`,
      "/short.js": `${CANVAS_READ_SOURCE} postMessage("read"); const until = Date.now() + 300; while (Date.now() < until) {}`
    }
  });
  const harness = await openPausedWorkerHarness(t);
  await harness.page.goto(`${origin}/`, { timeout: 10_000 });
  await waitFor(() => done.length >= 2, 15_000);

  // Both tasks are running at the freeze. The short one ends inside the
  // drain; the long one does not.
  const midTask = await readWorkerRealms(harness, 1_000);
  assert.equal(midTask.unreadRealms, 1, `the worker still mid-task must be unread: ${JSON.stringify(midTask.diagnostics)}`);
  assert.equal(midTask.diagnostics.cutOff, 1);
  assert.equal(midTask.diagnostics.readable, 1);
  const [short] = await Promise.all(midTask.readableSnapshots.map((snapshot) => collectWorkerSnapshot(snapshot)));
  assert.deepEqual(
    short.observations.detections.map((detection) => detection.heuristic),
    ["openwpm-canvas-v1"],
    "the drain must wait for the task that ends inside it"
  );

  // Once the long task has ended, its closed snapshot is its last word.
  await new Promise((resolve) => setTimeout(resolve, 2_500));
  const afterTask = await readWorkerRealms(harness, 1_000);
  assert.deepEqual([afterTask.readableSnapshots.length, afterTask.unreadRealms], [2, 0]);
  const collection = await collectFingerprintObservationsWithCoverage([], afterTask);
  assert.deepEqual([collection.attemptedWorkerRealms, collection.readableWorkerRealms], [2, 2]);
  assert.equal(collection.observations.detections[0]?.count, 2);
});

/**
 * Delivery lags the realm. Two workers flood the channel with emissions, and a
 * third fingerprints once while its emissions queue behind theirs, so at the
 * freeze the host may still hold that worker's state from before it
 * fingerprinted. Its barrier's answer queues behind the same backlog, so it is
 * read with its fingerprinting or, when the backlog outlasts the bound, cut
 * off; never read at the older, clean state. Every realm read here must show
 * its own worker's work.
 *
 * This also pins the platform assumption the barrier rests on: a worker's
 * answer reaches the host behind every emission the worker made before it.
 */
test("real Chromium: a worker whose emissions queue behind a backlog at the freeze is never read at an older state", { timeout: 60_000 }, async (t) => {
  // 45,000 measureText calls, each followed by a microtask turn: 90,000
  // emissions, below the realm's emission cap.
  const floodSource =
    "(async () => { const context = new OffscreenCanvas(1, 1).getContext('2d'); " +
    "context.measureText('flood'); postMessage('started'); await null; " +
    "for (let index = 1; index < 45000; index += 1) { context.measureText('flood'); await null; } })();";
  const { origin, done } = await startWorkerFixture(t, {
    page: `<!doctype html><title>emission backlog</title><script>
      const first = new Worker("/flood.js");
      first.onmessage = () => fetch("/done/first");
      new Worker("/fingerprint.js");
      const last = new Worker("/flood.js");
      last.onmessage = () => fetch("/done/last");
    </script>`,
    scripts: {
      "/flood.js": floodSource,
      "/fingerprint.js": `setTimeout(() => { ${CANVAS_READ_SOURCE} fetch(self.location.origin + "/done/fingerprint"); }, 300);`
    }
  });
  const harness = await openPausedWorkerHarness(t);
  await harness.page.goto(`${origin}/`, { timeout: 10_000 });
  // A busy browser can still hold a flood worker when the fingerprint is
  // done. Such a worker ran nothing and is correctly excluded at the freeze.
  // Require the first measurement in each worker before testing the backlog.
  const allStarted = () => ["first", "fingerprint", "last"].every(name => done.includes(name));
  await waitFor(allStarted, 15_000);
  assert.ok(allStarted(), `missing worker activity before the freeze, received ${JSON.stringify(done)}`);
  await new Promise((resolve) => setTimeout(resolve, 100));

  const readout = await readWorkerRealms(harness, 500);
  assert.equal(readout.diagnostics.readable + readout.unreadRealms, 3, JSON.stringify(readout.diagnostics));
  const collections = await Promise.all(readout.readableSnapshots.map((snapshot) => collectWorkerSnapshot(snapshot)));
  let fingerprintingRead = 0;
  for (const collection of collections) {
    const flooded = collection.observations.events.some((event) => event.api === "canvas.measureText");
    const fingerprinted = collection.observations.detections.some((detection) => detection.heuristic === "openwpm-canvas-v1");
    assert.ok(
      flooded || fingerprinted,
      `a worker was read at a state from before its own work: ${JSON.stringify(collection.observations)}`
    );
    if (fingerprinted) fingerprintingRead += 1;
  }
  assert.ok(
    fingerprintingRead === 1 || readout.unreadRealms >= 1,
    `the fingerprinting worker must be read with its fingerprinting or counted unread: ${JSON.stringify(readout.diagnostics)}`
  );
});

/**
 * The realm's own bound on its stream. A worker that records in a microtask
 * loop emits twice per turn; at the 100,000th emission the realm marks its
 * coverage lost, sends one final closed `null`, and falls silent, so an
 * emission flood ends as an unread realm rather than unbounded host work.
 */
test("real Chromium: a worker past the emission cap ends its stream with its own null and is unread", { timeout: 60_000 }, async (t) => {
  // 50,100 turns, each one open and one closed: past 100,000 emissions.
  const { origin, done } = await startWorkerFixture(t, {
    page: `<!doctype html><title>emission cap</title><script>
      const worker = new Worker("/flood.js");
      worker.onmessage = () => fetch("/done/flooded");
    </script>`,
    scripts: {
      "/flood.js":
        "(async () => { const context = new OffscreenCanvas(1, 1).getContext('2d'); " +
        "for (let index = 0; index < 50100; index += 1) { context.measureText('flood'); await null; } postMessage('flooded'); })();"
    }
  });
  const harness = await openPausedWorkerHarness(t);
  let highestSequence = 0;
  let finalPayload = "";
  harness.channel.onEvent((event) => {
    if (event.method !== "Runtime.bindingCalled" || event.params.name !== harness.installer.sinkName) return;
    const [, sequence, ...rest] = String(event.params.payload).split("\n");
    if (Number(sequence) > highestSequence) {
      highestSequence = Number(sequence);
      finalPayload = rest.join("\n");
    }
  });
  await harness.page.goto(`${origin}/`, { timeout: 10_000 });
  await waitFor(() => done.length >= 1 && highestSequence >= 100_000, 30_000);
  assert.deepEqual(done, ["flooded"], "the worker must run its whole loop");
  // Anything the realm sent after its final emission would have arrived by now.
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(highestSequence, 100_000, "the realm must fall silent at its emission cap");
  assert.equal(finalPayload, "closed\nnull", "the realm's final emission is its own null");

  const readout = await readWorkerRealms(harness, 500);
  assert.deepEqual([readout.readableSnapshots, readout.unreadRealms], [[], 1]);
  assert.equal(readout.diagnostics.streamBroken, 1);
});

/**
 * A thread-pool worker spends its idle time blocked in Atomics.wait. The
 * barrier is answered by interrupt, so such a worker is read within the bound
 * at the state it reached before it blocked. A barrier that waited for the
 * worker's task to end, as Runtime.evaluate does, would cut every idle pool
 * worker off.
 */
test("real Chromium: a worker blocked in Atomics.wait at the freeze is read within the bound", { timeout: 60_000 }, async (t) => {
  const { origin, done } = await startWorkerFixture(t, {
    crossOriginIsolated: true,
    page: `<!doctype html><title>idle pool worker</title><script>
      const worker = new Worker("/pool.js");
      worker.onmessage = (event) => fetch("/done/" + event.data);
    </script>`,
    scripts: {
      "/pool.js":
        `${CANVAS_READ_SOURCE} ` +
        "setTimeout(() => { const cell = new Int32Array(new SharedArrayBuffer(4)); postMessage('waiting'); Atomics.wait(cell, 0, 0, 20000); }, 0);"
    }
  });
  const harness = await openPausedWorkerHarness(t);
  await harness.page.goto(`${origin}/`, { timeout: 10_000 });
  await waitFor(() => done.length >= 1, 15_000);
  assert.deepEqual(done, ["waiting"], "the worker must reach its Atomics.wait");
  assert.equal(await harness.page.evaluate(() => crossOriginIsolated), true);
  await new Promise((resolve) => setTimeout(resolve, 100));

  const readout = await readWorkerRealms(harness, 500);
  assert.equal(readout.unreadRealms, 0, JSON.stringify(readout.diagnostics));
  const collection = await collectFingerprintObservationsWithCoverage([], readout);
  assert.deepEqual(
    collection.observations.detections.map((detection) => detection.heuristic),
    ["openwpm-canvas-v1"]
  );
});

/**
 * Design test 10. The page terminates a worker while the channel still holds
 * it: the worker never ran a statement, so it is excluded, not a loss,
 * although its fingerprint install necessarily failed.
 */
test("real Chromium: a worker the page terminates while the channel holds it is excluded, not a loss", { timeout: 60_000 }, async (t) => {
  const { origin, done } = await startWorkerFixture(t, {
    page: `<!doctype html><title>died paused</title><script>
      const worker = new Worker("/w.js");
      setTimeout(() => { worker.terminate(); fetch("/done/terminated"); }, 300);
    </script>`,
    scripts: { "/w.js": `${CANVAS_READ_SOURCE}` }
  });
  // An installer ahead of the observer holds each worker for a second, as a
  // slow GPC handshake would.
  const delay: WorkerRealmInstaller = {
    install: () => new Promise<void>((resolve) => setTimeout(resolve, 1_000)),
    concluded() {}
  };
  const harness = await openPausedWorkerHarness(t, { before: delay });
  await harness.page.goto(`${origin}/`, { timeout: 10_000 });
  await waitFor(() => done.length >= 1 && harness.installer.installDiagnostics().installFailedWorkerCount >= 1, 15_000);
  await harness.session.settle(5_000);

  assert.equal(harness.crashed(), false);
  assert.deepEqual(harness.installer.installDiagnostics(), { installedWorkerCount: 0, installFailedWorkerCount: 1 });
  const readout = await readWorkerRealms(harness, 500);
  assert.equal(readout.diagnostics.diedPaused, 1);
  assert.deepEqual([readout.readableSnapshots, readout.unreadRealms], [[], 0]);
});

/**
 * Design test 11, owner-document scope. The first document starts a worker
 * that fingerprints, then navigates the page to a second document of the same
 * site, which ends the first worker with its document. The second document's
 * worker fingerprints differently and closes itself at once. Only the current
 * document's worker is credited, and the replaced one is not a loss.
 */
test("real Chromium: a worker of a document the page navigated away from is not credited, and a current document's closed worker is", { timeout: 60_000 }, async (t) => {
  const webglSource =
    "const gl = new OffscreenCanvas(16, 16).getContext('webgl'); gl.getExtension('WEBGL_debug_renderer_info'); gl.getParameter(37446); " +
    "gl.readPixels(0, 0, 16, 16, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(1024));";
  const { origin, done } = await startWorkerFixture(t, {
    page: `<!doctype html><title>owner scope</title><script>
      if (location.search === "") {
        const worker = new Worker("/first.js");
        worker.onmessage = () => { location.href = "/?second"; };
      } else {
        new Worker("/second.js");
        fetch("/done/second-document");
      }
    </script>`,
    scripts: {
      "/first.js": `${CANVAS_READ_SOURCE} postMessage("read");`,
      "/second.js": `${webglSource} fetch(self.location.origin + "/done/second-worker"); self.close();`
    }
  });
  const harness = await openPausedWorkerHarness(t);
  await harness.page.goto(`${origin}/`, { timeout: 10_000 });
  await waitFor(() => done.length >= 2 && harness.workers.every((worker) => worker.detached), 15_000);
  assert.deepEqual(done.sort(), ["second-document", "second-worker"]);
  assert.equal(harness.workers.length, 2);

  const readout = await readWorkerRealms(harness);
  assert.equal(readout.unreadRealms, 0, JSON.stringify(readout.diagnostics));
  assert.equal(readout.diagnostics.ownerReplaced, 1);
  const collection = await collectFingerprintObservationsWithCoverage([], readout);
  assert.deepEqual(
    collection.observations.detections.map((detection) => detection.heuristic),
    ["webgl-entropy-read-v1"],
    "only the current document's worker may be credited"
  );
});

/**
 * The navigation ends the first document's worker in the middle of a long
 * task, after it has fingerprinted and said "open", so its task's closed
 * snapshot never comes. Its document is gone, so it is excluded, not cut off:
 * a busy worker of an interstitial that navigates to the site never counts
 * against the site's evidence.
 */
test("real Chromium: a worker ended mid-task by its document's navigation is excluded, not cut off", { timeout: 60_000 }, async (t) => {
  const { origin, done } = await startWorkerFixture(t, {
    page: `<!doctype html><title>owner scope mid-task</title><script>
      if (location.search === "") {
        const worker = new Worker("/busy.js");
        worker.onmessage = () => { location.href = "/?second"; };
      } else {
        fetch("/done/second-document");
      }
    </script>`,
    scripts: {
      "/busy.js": `${CANVAS_READ_SOURCE} postMessage("read"); const until = Date.now() + 5000; while (Date.now() < until) {}`
    }
  });
  const harness = await openPausedWorkerHarness(t);
  await harness.page.goto(`${origin}/`, { timeout: 10_000 });
  await waitFor(() => done.length >= 1 && harness.workers.length === 1 && harness.workers[0].detached, 15_000);
  assert.deepEqual(done, ["second-document"]);
  assert.equal(harness.workers[0].detached, true, "the navigation must end the first document's worker");

  const readout = await readWorkerRealms(harness, 300);
  assert.equal(readout.unreadRealms, 0, JSON.stringify(readout.diagnostics));
  assert.equal(readout.diagnostics.ownerReplaced, 1);
  assert.equal(readout.diagnostics.cutOff, 0);
  assert.deepEqual(readout.readableSnapshots, []);
});

/**
 * Owner scope across processes. With every site in its own process, a
 * cross-site iframe is its own target: its workers attach on its session, and
 * their owner is read from its frame tree, at the pause and at the readout.
 * The iframe's first worker closes itself at once and is credited while its
 * document is current; once the iframe navigates, only the new document's
 * worker is.
 */
test("real Chromium: a cross-site iframe's workers are scoped to the iframe's current document", { timeout: 60_000 }, async (t) => {
  let port = 0;
  // The fixture serves one page, top and frame alike; only the top embeds.
  const { origin, done } = await startWorkerFixture(t, () => ({
    page: `<!doctype html><title>cross-site frame</title><body><script>
      if (window === top) {
        const frame = document.createElement("iframe");
        frame.src = "http://localhost:${port}/?frame=1";
        document.body.append(frame);
      }
    </script>`,
    scripts: {
      "/closing.js": `${CANVAS_READ_SOURCE} fetch(self.location.origin + "/done/" + self.name); self.close();`
    }
  }));
  port = Number(new URL(origin).port);
  const harness = await openPausedWorkerHarness(t, { launchArgs: ["--site-per-process"] });
  const frameTargetSessions: string[] = [];
  harness.channel.onEvent((event) => {
    const targetInfo = event.params.targetInfo as { type?: unknown } | undefined;
    if (event.method === "Target.attachedToTarget" && targetInfo?.type === "iframe") {
      frameTargetSessions.push(String(event.params.sessionId));
    }
  });
  await harness.page.goto(`${origin}/`, { timeout: 10_000 });
  await waitFor(() => harness.page.frames().length === 2, 10_000);
  const frame = harness.page.frames()[1];
  assert.match(frame.url(), /^http:\/\/localhost:/);
  await frame.evaluate(() => {
    new Worker("/closing.js", { name: "first" });
  });
  await waitFor(() => done.length >= 1 && harness.workers.length === 1 && harness.workers[0].detached, 15_000);
  assert.ok(
    frameTargetSessions.includes(String(harness.workers[0].arrivedOnSessionId)),
    "the worker must attach on the out-of-process frame's own session"
  );

  const current = await readWorkerRealms(harness, 300);
  assert.deepEqual([current.diagnostics.readable, current.unreadRealms], [1, 0], JSON.stringify(current.diagnostics));

  await frame.evaluate(() => {
    location.search = "?frame=2";
  });
  await waitFor(() => harness.page.frames()[1]?.url().endsWith("?frame=2") === true, 10_000);
  await harness.page.frames()[1].evaluate(() => {
    new Worker("/closing.js", { name: "second" });
  });
  await waitFor(() => done.length >= 2 && harness.workers.length === 2 && harness.workers[1].detached, 15_000);
  assert.deepEqual(done, ["first", "second"]);
  const replaced = await readWorkerRealms(harness, 300);
  assert.deepEqual(
    [replaced.diagnostics.readable, replaced.diagnostics.ownerReplaced, replaced.unreadRealms],
    [1, 1, 0],
    JSON.stringify(replaced.diagnostics)
  );
});

/**
 * The owner read is answered on the page's main thread, after its current
 * task. A worker that attaches while the page is in a long task runs at once
 * all the same, in parallel with the page as it would for any visitor, and is
 * installed and read: the release waits for the install on the worker's own
 * session only. The task starts ahead of the observer's install, from an
 * installer placed before it as the GPC installer is in its arm, so that the
 * page is busy when the owner read is sent. Once with a task shorter than the
 * pause's watchdog, and once with one longer, where a release that waited for
 * the owner read would count the install as failed.
 */
test("real Chromium: a worker that attaches during the page's long task runs at once and is installed and read", { timeout: 60_000 }, async (t) => {
  for (const taskMs of [1_000, 3_500]) {
    const { origin, done } = await startWorkerFixture(t, {
      page: `<!doctype html><title>busy page</title><script>new Worker("/busy-page.js");</script>`,
      scripts: {
        // "drawn" follows the canvas work in the same task: "first" reaches
        // the server as soon as it is dispatched, which on a loaded machine
        // can be before the worker thread has run the next statement, and a
        // read taken then correctly freezes the worker before its canvas work.
        "/busy-page.js": `fetch(self.location.origin + "/done/first"); ${CANVAS_READ_SOURCE} fetch(self.location.origin + "/done/drawn"); setInterval(() => undefined, 1000);`
      }
    });
    const longTask: WorkerRealmInstaller = {
      async install(worker, channel) {
        const expression =
          `fetch("/done/task-start"); const until = Date.now() + ${taskMs}; let half = false; ` +
          `while (Date.now() < until) { if (!half && Date.now() > until - ${taskMs / 2}) { half = true; fetch("/done/task-half"); } } ` +
          `fetch("/done/task-end");`;
        void channel.send("Runtime.evaluate", { expression }, worker.arrivedOnSessionId ?? undefined).catch(() => undefined);
        await waitFor(() => done.includes("task-start"), 5_000);
      },
      concluded() {}
    };
    const harness = await openPausedWorkerHarness(t, { before: longTask });
    await harness.page.goto(`${origin}/`, { timeout: 10_000 });
    await waitFor(() => done.includes("task-end") && done.includes("drawn"), 15_000);

    assert.ok(
      done.includes("first") && done.indexOf("first") < done.indexOf("task-half"),
      `the worker must run during the page's ${taskMs} ms task, not after it: ${done.join(", ")}`
    );
    assert.deepEqual(harness.installer.installDiagnostics(), { installedWorkerCount: 1, installFailedWorkerCount: 0 });
    const readout = await readWorkerRealms(harness);
    assert.deepEqual([readout.diagnostics.readable, readout.unreadRealms], [1, 0], JSON.stringify(readout.diagnostics));
    const collection = await collectFingerprintObservationsWithCoverage([], readout);
    assert.deepEqual(
      collection.observations.detections.map((detection) => detection.heuristic),
      ["openwpm-canvas-v1"]
    );
  }
});

/**
 * A document that starts a worker while its own navigation is pending. The
 * owner read is held until the navigation commits, and then describes the
 * next document. The worker runs at once all the same, and the owner answer
 * that comes with the commit is never taken for its owner: the worker has
 * gone with its document by then and cannot vouch for it. It is not credited
 * to the next document. Nor is it excluded, since nothing the scanner can
 * read shows its document replaced rather than merely busy: it is unread for
 * want of an owner, a disclosed loss. The navigation is held longer than the
 * pause's watchdog, which a release that waited for the owner read would
 * reach.
 */
test("real Chromium: a worker started during its document's pending navigation runs at once and is never credited to the next document", { timeout: 60_000 }, async (t) => {
  const beacons: Array<{ name: string; at: number }> = [];
  let nextRequestedAt = 0;
  const port = await startFixtureServer(t, (request, response) => {
    const url = new URL(request.url ?? "/", "http://fixture.test");
    if (url.pathname.startsWith("/done/")) {
      beacons.push({ name: url.pathname.slice("/done/".length), at: Date.now() });
      response.writeHead(204);
      response.end();
      return;
    }
    if (url.pathname === "/interstitial.js") {
      response.writeHead(200, { "content-type": "text/javascript" });
      response.end(`fetch(self.location.origin + "/done/first"); ${CANVAS_READ_SOURCE} setInterval(() => undefined, 1000);`);
      return;
    }
    if (url.pathname === "/next") {
      nextRequestedAt = Date.now();
      setTimeout(() => {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end("<!doctype html><title>next document</title>");
      }, 3_500);
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html><title>interstitial</title><script>location.href = "/next"; new Worker("/interstitial.js");</script>`);
  });
  const harness = await openPausedWorkerHarness(t);
  await harness.page.goto(`http://127.0.0.1:${port}/`, { timeout: 10_000 }).catch(() => undefined);
  await waitFor(() => harness.page.url().endsWith("/next") && harness.workers.length === 1 && harness.workers[0].detached, 15_000);
  assert.equal(harness.workers[0]?.detached, true, "the navigation must end the interstitial's worker");

  const first = beacons.find((beacon) => beacon.name === "first");
  assert.ok(first, "the interstitial's worker must have run");
  assert.ok(
    first.at - nextRequestedAt < 1_000,
    `the worker must run while the navigation is pending, not at its commit: ${first.at - nextRequestedAt} ms`
  );
  assert.deepEqual(harness.installer.installDiagnostics(), { installedWorkerCount: 1, installFailedWorkerCount: 0 });

  const readout = await readWorkerRealms(harness, 500);
  assert.deepEqual(
    [readout.diagnostics.readable, readout.diagnostics.ownerUnknown, readout.unscopedSnapshots.length, readout.unreadRealms],
    [0, 1, 1, 0],
    JSON.stringify(readout.diagnostics)
  );
  const collection = await collectFingerprintObservationsWithCoverage([], readout);
  assert.deepEqual(collection.observations.detections, [], "the interstitial's worker must not be credited to the next document");
  assert.deepEqual(
    [collection.attemptedWorkerRealms, collection.readableWorkerRealms],
    [1, 0],
    "the interstitial's worker fingerprinted, so it is one unread realm"
  );
});

/**
 * The vouch, both ways. A navigation that never commits (a 204, a download)
 * holds the owner read as a committing one does, and its late answer
 * describes the worker's own document, which is still current: the worker is
 * still running, vouches for it, and is read. A cross-site navigation that
 * commits ends the worker before the held answer arrives, so the answer, which
 * describes the next document, is never taken for its owner.
 */
test("real Chromium: a held owner answer is vouched after a 204 or a download, and never after a cross-site commit", { timeout: 90_000 }, async (t) => {
  for (const pending of ["no-content", "download", "cross-site"] as const) {
    const beacons: Array<{ name: string; at: number }> = [];
    let navigationRequestedAt = 0;
    let navigationAnsweredAt = 0;
    let port = 0;
    const answerLater = (answer: () => void) => {
      navigationRequestedAt = Date.now();
      setTimeout(() => {
        navigationAnsweredAt = Date.now();
        answer();
      }, 1_500);
    };
    port = await startFixtureServer(t, (request, response) => {
      const url = new URL(request.url ?? "/", "http://fixture.test");
      if (url.pathname.startsWith("/done/")) {
        beacons.push({ name: url.pathname.slice("/done/".length), at: Date.now() });
        response.writeHead(204);
        response.end();
        return;
      }
      if (url.pathname === "/held.js") {
        response.writeHead(200, { "content-type": "text/javascript" });
        response.end(`fetch(self.location.origin + "/done/first"); ${CANVAS_READ_SOURCE} setInterval(() => undefined, 1000);`);
        return;
      }
      if (url.pathname === "/no-content") {
        answerLater(() => {
          response.writeHead(204);
          response.end();
        });
        return;
      }
      if (url.pathname === "/download") {
        answerLater(() => {
          response.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": "attachment; filename=held.bin" });
          response.end("x");
        });
        return;
      }
      if (url.pathname === "/next") {
        answerLater(() => {
          response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
          response.end("<!doctype html><title>next site</title>");
        });
        return;
      }
      const target = pending === "cross-site" ? `http://localhost:${port}/next` : `/${pending}`;
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(`<!doctype html><title>held navigation</title><script>location.href = ${JSON.stringify(target)}; new Worker("/held.js");</script>`);
    });
    const harness = await openPausedWorkerHarness(t);
    await harness.page.goto(`http://127.0.0.1:${port}/`, { timeout: 10_000 }).catch(() => undefined);
    await waitFor(() => navigationAnsweredAt > 0 && harness.workers.length === 1, 15_000);
    if (pending === "cross-site") {
      await waitFor(() => harness.page.url().startsWith("http://localhost:") && harness.workers[0].detached, 10_000);
    } else {
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    const first = beacons.find((beacon) => beacon.name === "first");
    assert.ok(first && first.at - navigationRequestedAt < 1_000, `${pending}: the worker must run while the navigation is pending`);

    const readout = await readWorkerRealms(harness);
    const collection = await collectFingerprintObservationsWithCoverage([], readout);
    const heuristics = collection.observations.detections.map((detection) => detection.heuristic);
    if (pending === "cross-site") {
      assert.deepEqual(
        [readout.diagnostics.readable, readout.diagnostics.ownerUnknown, readout.unscopedSnapshots.length, readout.unreadRealms],
        [0, 1, 1, 0],
        `${pending}: ${JSON.stringify(readout.diagnostics)}`
      );
      assert.deepEqual(heuristics, [], "the replaced document's worker must not be credited to the next site");
      assert.deepEqual(
        [collection.attemptedWorkerRealms, collection.readableWorkerRealms],
        [1, 0],
        "the replaced document's worker fingerprinted, so it is one unread realm"
      );
    } else {
      assert.equal(harness.workers[0].detached, false, `${pending}: the navigation never committed, so the worker lives on`);
      assert.deepEqual(
        [readout.diagnostics.readable, readout.unreadRealms],
        [1, 0],
        `${pending}: the late answer must be vouched for: ${JSON.stringify(readout.diagnostics)}`
      );
      assert.deepEqual(heuristics, ["openwpm-canvas-v1"]);
    }
  }
});

/**
 * The race the October news sweep lost most, in real Chromium. A navigation
 * that never commits (a 204) holds the owner read's frame tree as a news
 * page's busy main thread does, and two workers run their one job and end
 * themselves before the answer arrives, so neither can vouch for it. The
 * document stays current throughout, and each worker's whole stream is in
 * hand: the one that recorded nothing is no loss, and the one that drew and
 * read a canvas first is one unread realm, never credited, since nothing shows
 * whose it was. Through fingerprint-observer@8 both were unread. The test
 * answers the navigation only once both workers have ended, so the owner
 * read's answer always comes after them, however slow the machine.
 */
test("real Chromium: a worker that ends before it can vouch for its owner read is no loss when it recorded nothing, and unread when it fingerprinted", { timeout: 60_000 }, async (t) => {
  let navigationAnsweredAt = 0;
  const held: { answer: (() => void) | null } = { answer: null };
  const port = await startFixtureServer(t, (request, response) => {
    const url = new URL(request.url ?? "/", "http://fixture.test");
    if (url.pathname === "/quiet.js" || url.pathname === "/fingerprints.js") {
      response.writeHead(200, { "content-type": "text/javascript" });
      response.end(url.pathname === "/quiet.js" ? "self.close();" : `${CANVAS_READ_SOURCE} self.close();`);
      return;
    }
    if (url.pathname === "/no-content") {
      held.answer = () => {
        held.answer = null;
        navigationAnsweredAt = Date.now();
        response.writeHead(204);
        response.end();
      };
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(
      `<!doctype html><title>short-lived workers</title><script>location.href = "/no-content"; new Worker("/quiet.js"); new Worker("/fingerprints.js");</script>`
    );
  });
  // A worker that never ends must fail the assertions below, not hang the
  // held navigation.
  const fallback = setTimeout(() => held.answer?.(), 20_000);
  t.after(() => clearTimeout(fallback));
  const harness = await openPausedWorkerHarness(t);
  await harness.page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "commit", timeout: 10_000 }).catch(() => undefined);
  await waitFor(() => harness.workers.length === 2 && harness.workers.every((worker) => worker.detached), 15_000);
  held.answer?.();
  await waitFor(() => navigationAnsweredAt > 0, 15_000);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(harness.workers.length, 2, "both workers must have attached");
  assert.ok(
    harness.workers.every((worker) => worker.released && worker.detached && !worker.detachedWhilePaused),
    "both workers must have run and then ended on their own"
  );
  assert.equal(harness.crashed(), false);

  const readout = await readWorkerRealms(harness);
  const collection = await collectFingerprintObservationsWithCoverage([], readout);
  assert.deepEqual(
    [collection.attemptedWorkerRealms, collection.readableWorkerRealms],
    [1, 0],
    `only the worker that fingerprinted is a loss: ${JSON.stringify(readout.diagnostics)}`
  );
  assert.deepEqual(collection.observations.detections, [], "an unscoped worker's canvas readback must not be credited");
  assert.deepEqual(
    [readout.diagnostics.readable, readout.diagnostics.ownerUnknown, readout.unscopedSnapshots.length, readout.unreadRealms],
    [0, 2, 2, 0],
    JSON.stringify(readout.diagnostics)
  );
});

/**
 * Scope is taken at the freeze. An iframe's document starts a worker that
 * fingerprints and stays alive, and the main document's worker is mid-task
 * at the freeze, so the drain stays open. The iframe navigates after the
 * readout is called and before it returns, which ends its worker. That
 * worker's document was current at the freeze, so it is read, exactly as the
 * iframe's page realm would be at the same freeze; judging its scope after
 * the drain would drop it with no loss at all.
 */
test("real Chromium: a frame that navigates while a readout drains keeps the worker its document had at the freeze", { timeout: 60_000 }, async (t) => {
  const { origin, done } = await startWorkerFixture(t, () => ({
    page: `<!doctype html><title>freeze scope</title><body><script>
      if (location.pathname === "/" && window === top) {
        const frame = document.createElement("iframe");
        frame.src = "/?frame";
        document.body.append(frame);
        window.mainWorker = new Worker("/busy-main.js");
        window.mainWorker.onmessage = (event) => fetch("/done/" + event.data);
      }
    </script>`,
    scripts: {
      "/frame-worker.js": `${CANVAS_READ_SOURCE} postMessage("read"); setInterval(() => undefined, 1000);`,
      // On the test's word, one task that records a call and then stays open
      // for a second, telling the page once it is inside it.
      "/busy-main.js":
        "const context = new OffscreenCanvas(10, 10).getContext('2d'); postMessage('main-started'); " +
        "onmessage = () => { context.measureText('x'); postMessage('main-open'); const until = Date.now() + 1000; while (Date.now() < until) {} };"
    }
  }));
  const harness = await openPausedWorkerHarness(t);
  const scriptOf = new Map<string, string>();
  harness.channel.onEvent((event) => {
    const targetInfo = event.params.targetInfo as { type?: unknown; url?: unknown } | undefined;
    if (event.method === "Target.attachedToTarget" && targetInfo?.type === "worker") {
      scriptOf.set(String(event.params.sessionId), new URL(String(targetInfo.url)).pathname);
    }
  });
  await harness.page.goto(`${origin}/`, { timeout: 10_000 });
  const frame = harness.page.frames().find((candidate) => candidate.url().endsWith("/?frame"));
  assert.ok(frame, "the iframe must be loaded");
  // Start the iframe's worker once the iframe document has loaded (as the
  // cross-site frame test above does). Spawning it inside the iframe's inline
  // parser script during initial navigation intermittently drops the worker in
  // headless Linux Chromium under CPU contention, even without our CDP channel.
  await frame.evaluate(() => {
    const worker = new Worker("/frame-worker.js");
    worker.onmessage = () => fetch("/done/frame-read");
    (window as unknown as { frameWorker?: Worker }).frameWorker = worker;
  });
  await waitFor(() => done.includes("frame-read") && done.includes("main-started"), 15_000);
  const frameWorker = harness.workers.find((worker) => scriptOf.get(worker.sessionId) === "/frame-worker.js");
  if (!frameWorker) assert.fail(`no recorded worker of /frame-worker.js: ${describeMissingWorker(harness, done, scriptOf)}`);

  // The main document's worker is inside its task when the readout is
  // called, so the drain stays open for up to a second.
  await harness.page.evaluate(() => (window as unknown as { mainWorker: Worker }).mainWorker.postMessage("go"));
  await waitFor(() => done.includes("main-open"), 5_000);
  const pending = readWorkerRealms(harness, 3_000);
  await frame.evaluate(() => {
    location.href = "/?second";
  });
  const readout = await pending;
  assert.equal(frameWorker.detached, true, "the iframe's navigation must end its worker before the readout returns");

  assert.deepEqual(
    [readout.diagnostics.readable, readout.diagnostics.ownerReplaced, readout.unreadRealms],
    [2, 0, 0],
    JSON.stringify(readout.diagnostics)
  );
  const collection = await collectFingerprintObservationsWithCoverage([], readout);
  assert.ok(
    collection.observations.detections.some((detection) => detection.heuristic === "openwpm-canvas-v1"),
    "the worker of the iframe's document at the freeze must be read"
  );
});

/**
 * The WebGL reads the real sites' shared workers make (the unmasked GPU vendor
 * and renderer through the debug renderer extension) and a canvas readback,
 * with a beacon saying whether the observer preceded the worker's first
 * statement and whether a shared worker has a Worker constructor at all.
 */
const SHARED_FINGERPRINT_SOURCE =
  "const gl = new OffscreenCanvas(16, 16).getContext('webgl'); gl.getExtension('WEBGL_debug_renderer_info'); " +
  "gl.getParameter(37445); gl.getParameter(37446); " +
  CANVAS_READ_SOURCE;
// The beacon's path carries the facts, since the fixture records paths only:
// /done/<worker name>/<observer in place>/<typeof Worker>.
const SHARED_BEACON_SOURCE =
  "fetch(self.location.origin + '/done/' + self.name + '/' + " +
  "String(!Function.prototype.toString.call(OffscreenCanvasRenderingContext2D.prototype.getImageData).includes('[native code]')) + " +
  "'/' + typeof Worker);";

/** The shared workers a visit's attacher reported, by worker name in the URL query or the script path. */
function sharedWorkersOf(harness: PausedWorkerHarness): readonly AttachedSharedWorker[] {
  assert.ok(harness.sharedVisit, "the harness registered no shared-worker visit");
  return harness.sharedVisit.workers();
}

function sharedWorkerConcluded(worker: AttachedSharedWorker): boolean {
  return worker.hold === "released" || worker.hold === "late" || worker.detached;
}

/**
 * The attacher races the automation layer for each shared worker: its hold
 * at the main script races the layer's own release of the worker, and a
 * worker that ends at once can end before the attacher sees its target. On a
 * laptop the attacher almost never loses; on CI runners it loses often
 * enough to fail a test that needs it to win (2026-10-28: several such tests
 * failed across runs of 766554f4 and its successors, a different one each
 * time). Such a test therefore tries its visit up to SHARED_HOLD_TRIES
 * times. A try the attacher lost must show the honest outcome (a late
 * worker with a documented reason, or no ended-at-once report, and the
 * readout counting the worker unread), and only a try it won is held to the
 * test's own assertions. A test whose every try was lost fails, so the
 * attacher must still win.
 *
 * One exception, which a test takes only by asking for it: under
 * translation (an amd64 image built on an arm64 Mac runs every process
 * through Rosetta), a test that opts in and loses every try reports its
 * coverage as not obtained, a skip with that reason, instead of failing.
 * Each of its tries is still held to the accounting above, and wherever the
 * translation signal does not read translated, natively included, it fails
 * as every other test here does. 2026-11-04: in two emulated amd64 builds of
 * the image, the ended-at-once test lost all four tries; natively it wins.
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

type TranslationSignal = { readonly translated: boolean; readonly reading: string };

/**
 * Whether this process runs translated by Rosetta rather than on the CPU it
 * was built for, from positive evidence of translation only: a Linux x64
 * process with Rosetta's runtime mapped into it (a file named rosetta in
 * /proc/self/maps, /run/rosetta/rosetta under Docker Desktop) and the CPU
 * Rosetta presents in /proc/cpuinfo (vendor_id VirtualApple). Being x64 is
 * no such evidence, since a native amd64 runner is x64 too. Anything else,
 * a file that cannot be read, or one of the two marks without the other,
 * reads native, which holds a test that asks to its stricter rule. QEMU's
 * user-mode translation is not recognized, and reads native.
 */
function translationSignalOf(facts: {
  platform: string;
  arch: string;
  maps: string | null;
  cpuinfo: string | null;
}): TranslationSignal {
  if (facts.platform !== "linux" || facts.arch !== "x64") {
    return { translated: false, reading: `native: a ${facts.platform} ${facts.arch} process` };
  }
  const rosettaMapped =
    facts.maps !== null &&
    facts.maps.split("\n").some((line) => path.posix.basename(line.trim().split(/\s+/).slice(5).join(" ")) === "rosetta");
  const vendor = facts.cpuinfo?.match(/^vendor_id\s*:\s*(.*)$/m)?.[1]?.trim() ?? null;
  const translated = rosettaMapped && vendor === "VirtualApple";
  return {
    translated,
    reading:
      `${translated ? "translated" : "native"}: a linux x64 process, ` +
      `${rosettaMapped ? "Rosetta mapped in" : "no Rosetta in"} /proc/self/maps, cpuinfo vendor ${vendor ?? "unread"}`
  };
}

function translationSignal(): TranslationSignal {
  const read = (file: string): string | null => {
    try {
      return readFileSync(file, "utf8");
    } catch {
      return null;
    }
  };
  const linux = process.platform === "linux";
  return translationSignalOf({
    platform: process.platform,
    arch: process.arch,
    maps: linux ? read("/proc/self/maps") : null,
    cpuinfo: linux ? read("/proc/cpuinfo") : null
  });
}

type SharedRaceOptions = {
  /** Under translation only, a run whose every try was lost is a skip that says coverage was not obtained. */
  readonly coverageNotObtainedWhenTranslated?: true;
  /** The signal's reader, translationSignal unless the helper's own test stands one in. */
  readonly readTranslation?: () => TranslationSignal;
};

async function untilSharedWorkerRaceWon(
  t: TestContext,
  attempt: (tryNumber: number) => Promise<boolean>,
  options: SharedRaceOptions = {}
): Promise<void> {
  const translation = options.coverageNotObtainedWhenTranslated ? (options.readTranslation ?? translationSignal)() : null;
  if (translation) t.diagnostic(`translation signal: ${translation.reading}`);
  for (let tryNumber = 1; tryNumber <= SHARED_HOLD_TRIES; tryNumber += 1) {
    if (await attempt(tryNumber)) {
      if (translation) t.diagnostic(`the attacher won its race with a shared worker on try ${tryNumber}`);
      return;
    }
    t.diagnostic(`the attacher lost its race with a shared worker on try ${tryNumber}`);
  }
  if (translation?.translated) {
    t.skip(
      `coverage not obtained: the attacher lost its race with a shared worker on every one of ${SHARED_HOLD_TRIES} tries, ` +
        `under translation (${translation.reading})`
    );
    return;
  }
  assert.fail(
    `the attacher lost its race with a shared worker on every one of ${SHARED_HOLD_TRIES} tries` +
      (translation ? ` (translation signal: ${translation.reading})` : "")
  );
}

test("the translation signal reads translated only on both marks of Rosetta in a Linux x64 process, and native otherwise", () => {
  const rosettaMaps = [
    "555555554000-555555556000 r--p 00000000 00:2a 1048601                    /usr/bin/node",
    "7ffffe000000-7ffffe200000 r-xp 00000000 00:1d 7                          /run/rosetta/rosetta",
    "7fffff000000-7fffff021000 rw-p 00000000 00:00 0                          [heap]"
  ].join("\n");
  const plainMaps = [
    "555555554000-555555556000 r--p 00000000 00:2a 1048601                    /usr/bin/node",
    "7fffff000000-7fffff021000 rw-p 00000000 00:00 0                          [heap]"
  ].join("\n");
  const nearMissMaps = `${plainMaps}\n7ffffe000000-7ffffe200000 r-xp 00000000 00:1d 9                          /opt/rosetta-tools/librosetta.so`;
  const cpu = (vendor: string) => `processor\t: 0\nvendor_id\t: ${vendor}\ncpu family\t: 6\n`;
  const armCpu = "processor\t: 0\nBogoMIPS\t: 48.00\nFeatures\t: fp asimd\nCPU implementer\t: 0x61\n";
  const cases: ReadonlyArray<readonly [string, Parameters<typeof translationSignalOf>[0], boolean]> = [
    ["Rosetta under Docker Desktop", { platform: "linux", arch: "x64", maps: rosettaMaps, cpuinfo: cpu("VirtualApple") }, true],
    ["a native Intel runner", { platform: "linux", arch: "x64", maps: plainMaps, cpuinfo: cpu("GenuineIntel") }, false],
    ["a native AMD runner", { platform: "linux", arch: "x64", maps: plainMaps, cpuinfo: cpu("AuthenticAMD") }, false],
    ["Rosetta mapped, another CPU", { platform: "linux", arch: "x64", maps: rosettaMaps, cpuinfo: cpu("GenuineIntel") }, false],
    ["Rosetta's CPU, nothing mapped", { platform: "linux", arch: "x64", maps: plainMaps, cpuinfo: cpu("VirtualApple") }, false],
    ["a file whose path only contains rosetta", { platform: "linux", arch: "x64", maps: nearMissMaps, cpuinfo: cpu("VirtualApple") }, false],
    ["maps unread", { platform: "linux", arch: "x64", maps: null, cpuinfo: cpu("VirtualApple") }, false],
    ["cpuinfo unread", { platform: "linux", arch: "x64", maps: rosettaMaps, cpuinfo: null }, false],
    ["an x64 process seeing an ARM CPU, as QEMU shows it", { platform: "linux", arch: "x64", maps: plainMaps, cpuinfo: armCpu }, false],
    ["a native arm64 Linux process", { platform: "linux", arch: "arm64", maps: rosettaMaps, cpuinfo: cpu("VirtualApple") }, false],
    ["macOS x64", { platform: "darwin", arch: "x64", maps: null, cpuinfo: null }, false],
    ["macOS x64, whatever the files say", { platform: "darwin", arch: "x64", maps: rosettaMaps, cpuinfo: cpu("VirtualApple") }, false],
    ["macOS arm64", { platform: "darwin", arch: "arm64", maps: null, cpuinfo: null }, false]
  ];
  for (const [name, facts, translated] of cases) {
    const signal = translationSignalOf(facts);
    assert.equal(signal.translated, translated, `${name}: ${signal.reading}`);
    assert.equal(signal.reading.startsWith(translated ? "translated: " : "native: "), true, `${name}: ${signal.reading}`);
  }
});

test("the race helper fails a run of lost tries unless the test asked and the signal reads translated, and every try keeps its assertions", async () => {
  const translated: TranslationSignal = { translated: true, reading: "translated: a stand-in" };
  const native: TranslationSignal = { translated: false, reading: "native: a stand-in" };
  const run = async (results: ReadonlyArray<boolean | Error>, options: SharedRaceOptions) => {
    const skips: string[] = [];
    let tries = 0;
    const context = { diagnostic: () => undefined, skip: (message: string) => skips.push(message) } as unknown as TestContext;
    const outcome = await untilSharedWorkerRaceWon(
      context,
      async () => {
        const result = results[tries++];
        if (result instanceof Error) throw result;
        return result;
      },
      options
    ).then(
      () => "returned",
      (error: Error) => `threw: ${error.message}`
    );
    return [outcome, tries, skips.map((skip) => skip.slice(0, skip.indexOf(":")))];
  };
  const lost = Array.from({ length: SHARED_HOLD_TRIES }, () => false);
  const failed = `threw: the attacher lost its race with a shared worker on every one of ${SHARED_HOLD_TRIES} tries`;
  const asked = { coverageNotObtainedWhenTranslated: true } as const;

  const unasked = await run(lost, { readTranslation: () => translated });
  assert.deepEqual(unasked, [failed, SHARED_HOLD_TRIES, []], "a test that did not ask fails, translated or not");
  const nativeRun = await run(lost, { ...asked, readTranslation: () => native });
  assert.deepEqual([String(nativeRun[0]).startsWith(failed), nativeRun[1], nativeRun[2]], [true, SHARED_HOLD_TRIES, []], "natively the race must be won");
  assert.deepEqual(await run(lost, { ...asked, readTranslation: () => translated }), ["returned", SHARED_HOLD_TRIES, ["coverage not obtained"]]);
  assert.deepEqual(await run([false, true], { ...asked, readTranslation: () => translated }), ["returned", 2, []], "a won try ends the run");
  assert.deepEqual(
    await run([false, false, new Error("an accounting assertion")], { ...asked, readTranslation: () => translated }),
    ["threw: an accounting assertion", 3, []],
    "a lost try's accounting fails the test, under translation too"
  );
});

/**
 * Whether the attacher held every one of these concluded shared workers.
 * When it did not, each it lost must be late with a documented reason and
 * counted late by the installer, never installed.
 */
function sharedWorkersHeld(harness: PausedWorkerHarness, workers: readonly AttachedSharedWorker[]): boolean {
  const lost = workers.filter((worker) => worker.hold !== "released");
  for (const worker of lost) {
    assert.equal(worker.hold, "late", `${worker.url}: a shared worker not released after its hold is late`);
    assert.ok(documentedLateReason(worker.lateReason), `${worker.url}: late for ${worker.lateReason}`);
  }
  if (lost.length === 0) return true;
  assert.equal(
    harness.installer.sharedInstallDiagnostics().installedWorkerCount,
    workers.length - lost.length,
    "a lost hold installs nothing"
  );
  return false;
}

/**
 * On and off. A page starts a shared worker, twice with the same script and
 * name, which is one shared worker, while a second browser context in the
 * same browser, as a concurrent scan would be, starts its own. With the
 * attacher, the page's shared worker is held at its main script, installed
 * and read, credited to the page's document; without it, the same worker is
 * one unread realm, as every shared worker was before fingerprint-observer@10.
 * Either way the other context's worker is not this scan's.
 */
test("real Chromium: a shared worker the page starts is read when the attacher holds it, one unread realm without it, and another context's is never counted", { timeout: 60_000 }, async (t) => {
  const { origin, done } = await startWorkerFixture(t, {
    page: `<!doctype html><title>shared worker</title><script>
      for (let i = 0; i < 2; i++) new SharedWorker("/shared.js", { name: "one" }).port.start();
    </script>`,
    scripts: {
      "/shared.js": `${SHARED_FINGERPRINT_SOURCE} ${SHARED_BEACON_SOURCE}`
    }
  });
  // One visit: this context's shared worker, and a concurrent context's.
  const visit = async (attached: boolean) => {
    done.length = 0;
    const harness = await openPausedWorkerHarness(t, { sharedWorkers: attached });
    await harness.page.goto(`${origin}/`, { timeout: 10_000 });
    const concurrent = await harness.browser.newContext();
    t.after(() => concurrent.close().catch(() => undefined));
    await (await concurrent.newPage()).goto(`${origin}/`, { timeout: 10_000 });
    await waitFor(() => done.length >= 2, 15_000);
    assert.equal(done.length, 2, "one shared worker ran in each context");
    const readout = await readWorkerRealms(harness, 1_000);
    assert.deepEqual([readout.diagnostics.observedDedicated, readout.diagnostics.attachedDedicated], [0, 0]);
    assert.equal(harness.session.attachCounts().attachedSharedWorkerCount, 0, "the channel witnesses a shared worker, never attaches it");
    assert.equal(readout.diagnostics.sharedWorkers.discovered, 1, "the other context's worker is not witnessed");
    return { harness, readout };
  };

  await untilSharedWorkerRaceWon(t, async () => {
    const { harness, readout } = await visit(true);
    assert.equal(sharedWorkersOf(harness).length, 1, "the visit hears only its own context's worker");
    if (!sharedWorkersHeld(harness, sharedWorkersOf(harness))) {
      // Lost: the worker ran with no observer and is one unread realm.
      assert.deepEqual(readoutTerms(readout).terms, { "shared.discovered": 1, "shared.attached": 1, "shared.attachedLate": 1 });
      assert.equal(readout.unreadRealms, 1);
      assert.deepEqual(done, ["one/false/undefined", "one/false/undefined"]);
      await harness.browser.close();
      return false;
    }
    assert.deepEqual(readoutTerms(readout).terms, { "shared.discovered": 1, "shared.attached": 1, "shared.readable": 1 });
    assert.equal(readout.unreadRealms, 0);
    assert.deepEqual(
      done.sort(),
      ["one/false/undefined", "one/true/undefined"],
      "the observer preceded this context's worker, and never the other context's"
    );
    const collection = await collectFingerprintObservationsWithCoverage([], readout);
    assert.deepEqual(
      collection.observations.events.filter((event) => event.api.includes("UNMASKED")),
      [
        { api: "webgl.getParameter.UNMASKED_RENDERER_WEBGL", count: 1 },
        { api: "webgl.getParameter.UNMASKED_VENDOR_WEBGL", count: 1 }
      ],
      "the shared worker's unmasked GPU reads must be read back"
    );
    assert.ok(collection.observations.detections.some((detection) => detection.heuristic === "openwpm-canvas-v1"));
    return true;
  });

  const { readout: unattached } = await visit(false);
  assert.deepEqual(readoutTerms(unattached), {
    snapshots: [],
    unread: 1,
    terms: { "shared.discovered": 1, "shared.unattached": 1 }
  });
  assert.deepEqual(done, ["one/false/undefined", "one/false/undefined"]);
});

/**
 * Design test 9 for shared workers, the paused-install crash guard, at the
 * main-script pause the attacher holds: a classic blob worker, an http(s)
 * worker, a module worker, a classic worker that imports a second script, a
 * worker that tries to start a dedicated worker, and one whose first
 * statement closes it. Each is installed at its pause without crashing the
 * renderer, and each runnable one runs with the observer already in place.
 * The importing worker's two scripts each run a `debugger;` statement after
 * the release: the debugger is off by then, so neither can pause it (V5).
 * A module worker with a static import is the one shape the main-script rule
 * cannot hold, since its first script to run is the import: it gets nothing
 * installed, is reported late and runs unwrapped, without a crash.
 *
 * Every other hold races the automation layer's own release of the worker,
 * so any of them can be lost: on CI runners several were, in four runs of
 * 2026-10-28, where a laptop holds all six. A lost hold is late with a
 * documented reason, nothing installed and unread, which is what the
 * scanner then reports; the test holds that accounting for every worker,
 * logs each hold, and still fails a run where no runnable shape was held.
 *
 * Chromium 153 gives a shared worker no Worker constructor, natively: a
 * control browser with no DevTools client of the scanner's shows it too. If
 * a Chromium bump adds one, this fails, since a dedicated worker started
 * inside a shared worker would then be a realm no record covers.
 */
test("real Chromium: installing the observer at the main-script pause of shared workers of every shape never crashes the renderer", { timeout: 90_000 }, async (t) => {
  const scripts: Record<string, string> = {
    "/classic.js": `${SHARED_FINGERPRINT_SOURCE} ${SHARED_BEACON_SOURCE}`,
    "/module.js": `${SHARED_FINGERPRINT_SOURCE} ${SHARED_BEACON_SOURCE}`,
    "/module-import.js": `import "./dep.js";\n${SHARED_FINGERPRINT_SOURCE} ${SHARED_BEACON_SOURCE}`,
    "/dep.js": "export const dependency = 1;",
    "/imports.js": `debugger; importScripts("/imported.js"); ${SHARED_BEACON_SOURCE}`,
    "/imported.js": `debugger; ${SHARED_FINGERPRINT_SOURCE}`,
    "/nested.js": `try { new Worker("/classic.js"); } catch (error) { self.nestedError = String(error); } ${SHARED_BEACON_SOURCE}`,
    "/close.js": "close();"
  };
  const { origin, done } = await startWorkerFixture(t, {
    page: `<!doctype html><title>shared worker shapes</title><script>
      const blobSource = ${JSON.stringify(`${SHARED_FINGERPRINT_SOURCE} ${SHARED_BEACON_SOURCE}`)};
      new SharedWorker(URL.createObjectURL(new Blob([blobSource], { type: "text/javascript" })), { name: "blob" }).port.start();
      new SharedWorker("/classic.js", { name: "http" }).port.start();
      new SharedWorker("/module.js", { name: "module", type: "module" }).port.start();
      new SharedWorker("/module-import.js", { name: "moduleimport", type: "module" }).port.start();
      new SharedWorker("/imports.js", { name: "importscripts" }).port.start();
      new SharedWorker("/nested.js", { name: "nestedtry" }).port.start();
      new SharedWorker("/close.js", { name: "closefirst" }).port.start();
    </script>`,
    // A burst of entirely local responses can let every script beat the
    // breakpoint. Give one real worker a streamed HTTP response so the
    // installer also exercises its positive path. All other shapes still
    // race at full speed, including the worker that closes immediately.
    streamedScript: "/classic.js",
    scripts
  });
  const harness = await openPausedWorkerHarness(t, { sharedWorkers: true });
  await harness.page.goto(`${origin}/`, { timeout: 10_000 });
  const runnable = ["blob", "http", "importscripts", "module", "moduleimport", "nestedtry"];
  await waitFor(() => done.length >= runnable.length && sharedWorkersOf(harness).length >= 7, 20_000);
  // Every attached worker has concluded: released, late, or gone. A worker
  // never held (one that ended before its hold could land) is in no install
  // bucket, so waiting for no held worker alone could read the counts early.
  await waitFor(() => sharedWorkersOf(harness).every(sharedWorkerConcluded), 5_000);
  const workers = sharedWorkersOf(harness);
  // Each worker's hold, on every run: the hold races the automation layer's
  // own release of the worker, at a rate CI runners do not share with a
  // laptop, so the log says which held and why any did not.
  const holds = workers.map((worker) => ({
    url: worker.url.startsWith("blob:") ? "blob:" : new URL(worker.url).pathname,
    hold: worker.hold,
    lateReason: worker.lateReason,
    holdMs: worker.holdMs,
    detached: worker.detached
  }));
  t.diagnostic(`shared worker holds: ${JSON.stringify(holds)}`);

  assert.equal(harness.crashed(), false, "installing the observer at a shared worker's pause crashed the renderer");
  assert.equal(await pageStillAnswers(harness.page), true, "the measured page must survive every paused install");
  assert.equal(workers.every(sharedWorkerConcluded), true, `every attached shared worker concludes: ${JSON.stringify(holds)}`);
  const released = workers.filter((worker) => worker.hold === "released");
  const late = workers.filter((worker) => worker.hold === "late");
  // The hold is a race the scanner can lose: a worker it loses is late, gets
  // nothing installed and is unread, never read as observed. Each loss must
  // carry a documented reason, the static-import module worker is always
  // late, and at least one other shape must be held, so a run where every
  // hold fails cannot pass.
  assert.deepEqual(
    harness.installer.sharedInstallDiagnostics(),
    { installedWorkerCount: released.length, installFailedWorkerCount: 0, lateWorkerCount: late.length },
    `every held shape is installed at its main-script pause: ${JSON.stringify(holds)}`
  );
  const moduleImport = workers.find((worker) => worker.url.endsWith("/module-import.js"));
  assert.equal(moduleImport?.hold, "late", "the module worker with a static import is late");
  for (const worker of late) {
    assert.ok(documentedLateReason(worker.lateReason), `${worker.url}: a late worker carries a documented reason, not ${worker.lateReason}`);
  }
  assert.ok(
    released.some((worker) => !worker.url.endsWith("/module-import.js") && !worker.url.endsWith("/close.js")),
    `at least one runnable shape is held and installed: ${JSON.stringify(holds)}`
  );
  const nameOf = (worker: AttachedSharedWorker): string | null =>
    worker.url.startsWith("blob:")
      ? "blob"
      : ({ "/classic.js": "http", "/module.js": "module", "/module-import.js": "moduleimport", "/imports.js": "importscripts", "/nested.js": "nestedtry" } as Record<string, string>)[new URL(worker.url).pathname] ?? null;
  const releasedNames = new Set(released.map(nameOf).filter((name): name is string => name !== null));
  const byName = new Map(done.map((beacon) => [beacon.slice(0, beacon.indexOf("/")), beacon.slice(beacon.indexOf("/") + 1)]));
  assert.deepEqual([...byName.keys()].sort(), runnable, "every runnable shared worker must still run after its install");
  for (const name of runnable) {
    const [observed, nested] = (byName.get(name) ?? "").split("/");
    assert.equal(nested, "undefined", `${name}: ran to its beacon`);
    // Held and installed: the observer was in place before its first statement.
    if (releasedNames.has(name)) assert.equal(observed, "true", `${name}: the observer must precede the first statement of a worker held at its main script`);
  }
  assert.equal(byName.get("moduleimport")?.split("/")[0], "false", "the module worker with a static import runs unwrapped");
  // V5: the debugger was off when each held worker was let run, and the
  // hold lasted only as long as the install.
  for (const worker of released) {
    assert.equal(worker.debuggerOffAtRelease, true, `${worker.url}: the debugger must be off at the release`);
    assert.ok(worker.holdMs !== null && worker.holdMs < 1_000, `${worker.url}: held ${worker.holdMs} ms`);
  }

  const readout = await readWorkerRealms(harness, 1_000);
  assert.equal(readout.diagnostics.sharedWorkers.attachedLate, late.length, "every late worker is unread");
  assert.equal(readout.diagnostics.sharedWorkers.readable, released.length, JSON.stringify(readout.diagnostics.sharedWorkers));
  const collection = await collectFingerprintObservationsWithCoverage([], readout);
  const fingerprinting = ["blob", "http", "module", "importscripts"].filter((name) => releasedNames.has(name)).length;
  assert.equal(
    collection.observations.events.find((event) => event.api === "webgl.getParameter.UNMASKED_RENDERER_WEBGL")?.count ?? 0,
    fingerprinting,
    "each held blob, http, module and importing worker reads the unmasked renderer once, and no late one is read"
  );

  // The control: a browser no scanner client attaches to, with the same
  // worker, has no Worker constructor in its shared workers either.
  const control = await chromium.launch({ headless: true });
  t.after(() => control.close());
  const controlBeacons = done.length;
  await (await (await control.newContext()).newPage()).goto(`${origin}/`, { timeout: 10_000 });
  await waitFor(() => done.slice(controlBeacons).some((beacon) => beacon.startsWith("nestedtry/")), 10_000);
  assert.deepEqual(
    done.slice(controlBeacons).filter((beacon) => beacon.startsWith("nestedtry/")),
    ["nestedtry/false/undefined"],
    "Chromium gives a shared worker no Worker constructor of its own accord"
  );
});

/**
 * V2: an attacher that sets its breakpoint only after the worker started, on
 * purpose, as one that lost the race to Playwright's release would. The
 * worker runs uninstrumented, gets nothing installed and is unread.
 */
test("real Chromium: a shared worker the attacher reaches only after it started is late, gets nothing installed and is unread", { timeout: 60_000 }, async (t) => {
  const { origin, done } = await startWorkerFixture(t, {
    page: `<!doctype html><title>late shared worker</title><script>
      new SharedWorker("/shared.js", { name: "late" }).port.start();
    </script>`,
    scripts: { "/shared.js": `${SHARED_FINGERPRINT_SOURCE} ${SHARED_BEACON_SOURCE} onconnect = () => {};` }
  });
  const harness = await openPausedWorkerHarness(t, { sharedWorkers: true, attachStepDelayMs: 300 });
  await harness.page.goto(`${origin}/`, { timeout: 10_000 });
  await waitFor(() => done.length >= 1 && sharedWorkersOf(harness).some((worker) => worker.hold === "late"), 10_000);
  assert.deepEqual(done, ["late/false/undefined"], "the worker ran before the breakpoint");
  const [worker] = sharedWorkersOf(harness);
  assert.equal(worker.hold, "late");
  assert.equal(worker.lateReason, "ran-before-breakpoint");
  assert.deepEqual(harness.installer.sharedInstallDiagnostics(), {
    installedWorkerCount: 0,
    installFailedWorkerCount: 0,
    lateWorkerCount: 1
  });
  const readout = await readWorkerRealms(harness, 500);
  assert.deepEqual(readoutTerms(readout), {
    snapshots: [],
    unread: 1,
    terms: { "shared.discovered": 1, "shared.attached": 1, "shared.attachedLate": 1 }
  });
});

/**
 * The twin of the test above, with its window pinned. That test's worker runs
 * for a few milliseconds, so its 300 ms delay lands after the script on a
 * quiet machine and inside it on a slow one. This worker spins on the wall
 * clock for RUNNING_SCRIPT_SPIN_MS, so the breakpoint lands while its main
 * script is still running wherever its start took less than the delay.
 *
 * It is the order a browser's event timing decides. Chromium 156 sends the
 * running script's parse ahead of the breakpoint's answer. Chromium 158 holds
 * that parse back until the script's task ends, so an attacher that read the
 * order of the two left this worker pending, with the debugger on, for as
 * long as its script ran. The attacher asks instead: the question behind the
 * breakpoint lists the script, and the probe finds no pause.
 *
 * WHAT IT PINS, ON WHICH BROWSER. On Chromium 156 this test passes without
 * the question too, since the parse arrives ahead of the answer and the older
 * rule read it: there it pins the window and the debugger's time on. On
 * Chromium 158 it fails without the question, with the worker left pending.
 * The self-named twin below fails without the question on both.
 *
 * THE DEBUGGER'S TIME ON. docs/limitations.md and the methodology page say a
 * worker reached late runs with the debugger on "for a few milliseconds". The
 * test checks the worker's own disabled-debugger response during the
 * spin and repeats the check after its beacon. On Chromium 160+ an
 * interrupt can be answered before a queued enable, so the first reply
 * alone cannot establish that the later disable also completed. A
 * debugger left on at the end of the spin would also pause at the
 * debugger statement before that beacon.
 *
 * DEBUGGER_ON_BOUND_MS is 250. Measured on one machine under load (macOS
 * arm64, Chromium 156 and 158, 400 visits, design note of 2026-11-10), the
 * debugger was on 1.6 to 9.9 ms in all but one visit, and 140.7 ms in one
 * that a host stall held. The bound is above that one and an eighth of the
 * script's spin, so it tells a debugger turned off in the script from one
 * left on until the script ends. Under translation every answer takes tens
 * of milliseconds (45 to 404 ms in two emulated linux/amd64 runs), so there
 * the test holds only that the debugger went off before the script ended,
 * and says what it measured.
 *
 * A RACE, REPEATED. Two things can keep a visit from the case and are no
 * defect: the worker's script had not started when the breakpoint went in
 * (it is then held, or, self-named, late at a first pause that reads as
 * another script's; 2 of 96 emulated visits at a 200 ms delay), and a stall
 * of the host that carries the debugger's time on past the bound or past the
 * script's end. Such a visit is a lost try, as in untilSharedWorkerRaceWon:
 * it must still show the honest outcome, and the visit is tried again, up to
 * SHARED_HOLD_TRIES times. A worker left pending is the defect itself and
 * fails at once, with no other try. Every try lost fails wherever the
 * translation signal does not read translated, and says what each measured.
 */
const RUNNING_SCRIPT_SPIN_MS = 2_000;
const RUNNING_SCRIPT_ATTACH_DELAY_MS = 300;
const DEBUGGER_ON_BOUND_MS = 250;

function spinningSharedScript(sourceUrlComment = ""): string {
  return (
    `const spinUntil = Date.now() + ${RUNNING_SCRIPT_SPIN_MS}; while (Date.now() < spinUntil) {} ` +
    // A debugger still on stops the worker here for good, and the beacon behind it never comes.
    `debugger; ` +
    `${SHARED_BEACON_SOURCE} onconnect = () => {};${sourceUrlComment}`
  );
}

/** A visit whose shared worker is reached RUNNING_SCRIPT_ATTACH_DELAY_MS after its release, and when the main thread heard what. */
async function reachWhileItsScriptRuns(t: TestContext, name: string, script: string) {
  const { origin, done } = await startWorkerFixture(t, {
    page: `<!doctype html><title>shared worker reached while it runs</title><script>
      new SharedWorker("/shared.js", { name: ${JSON.stringify(name)} }).port.start();
    </script>`,
    scripts: { "/shared.js": script }
  });
  const harness = await openPausedWorkerHarness(t, { sharedWorkers: true, attachStepDelayMs: RUNNING_SCRIPT_ATTACH_DELAY_MS });
  const visit = harness.sharedVisit;
  assert.ok(visit, "the harness registered no shared-worker visit");
  const heard: { attachedAt: number | null; lateAt: number | null; debuggerOffBy: number | null; beaconsAtDebuggerOff: number | null } = {
    attachedAt: null,
    lateAt: null,
    debuggerOffBy: null,
    beaconsAtDebuggerOff: null
  };
  visit.onWorkerChange((worker, change) => {
    if (change === "attached" && heard.attachedAt === null) heard.attachedAt = performance.now();
    if (change !== "late" || heard.lateAt !== null) return;
    heard.lateAt = performance.now();
    // Read the debugger state directly, even while the script is busy.
    void visit.channel.send("Debugger.getScriptSource", { scriptId: "0" }, worker.sessionId).then(
      () => {
        heard.debuggerOffBy = performance.now();
        heard.beaconsAtDebuggerOff = done.length;
      },
      () => undefined
    );
  });
  await harness.page.goto(`${origin}/`, { timeout: 10_000 });
  return { harness, done, heard };
}

type MidScriptFacts = {
  readonly hold: AttachedSharedWorker["hold"];
  readonly lateReason: SharedWorkerLateReason | null;
  /** Time to observing an inactive debugger during the spin. A second check follows the script. */
  readonly debuggerOnMs: number | null;
  readonly beaconsAtDebuggerOff: number | null;
  readonly holdsTheBound: boolean;
  readonly translated: boolean;
};

/**
 * What one try showed. `reached`: late as a worker that ran before the
 * breakpoint, with the debugger off before its script ended and, where the
 * bound is held and the process is not translated, within
 * DEBUGGER_ON_BOUND_MS. `not-reached`: its script had not started when the
 * breakpoint went in, so it was held, or late at its first pause. `stalled`:
 * reached, but the debugger's time on passed the bound or the script's end,
 * or the barrier was never answered. A worker left pending is none of these:
 * it is the defect, and throws.
 */
function midScriptTry(facts: MidScriptFacts): "reached" | "not-reached" | "stalled" {
  assert.notEqual(facts.hold, "pending", "left waiting for a pause that cannot come, with the debugger on, while its script ran");
  if (facts.hold !== "late" || facts.lateReason !== "ran-before-breakpoint") return "not-reached";
  if (facts.debuggerOnMs === null || facts.beaconsAtDebuggerOff !== 0) return "stalled";
  if (facts.holdsTheBound && !facts.translated && facts.debuggerOnMs > DEBUGGER_ON_BOUND_MS) return "stalled";
  return "reached";
}

test("a try at reaching a worker mid-script is reached, not reached or stalled, and a worker left pending is never a lost try", () => {
  const reached: MidScriptFacts = { hold: "late", lateReason: "ran-before-breakpoint", debuggerOnMs: 9.9, beaconsAtDebuggerOff: 0, holdsTheBound: true, translated: false };
  assert.equal(midScriptTry(reached), "reached");
  assert.equal(midScriptTry({ ...reached, debuggerOnMs: DEBUGGER_ON_BOUND_MS }), "reached", "the bound itself is within it");
  // Its script had not started: held and released, or late at a first pause, or a hold another client broke.
  assert.equal(midScriptTry({ ...reached, hold: "released", lateReason: null }), "not-reached");
  assert.equal(midScriptTry({ ...reached, lateReason: "other-script" }), "not-reached");
  assert.equal(midScriptTry({ ...reached, lateReason: "resumed-while-held" }), "not-reached");
  // A stall: past the bound where it is held natively, past the script's end, or a barrier never answered.
  assert.equal(midScriptTry({ ...reached, debuggerOnMs: DEBUGGER_ON_BOUND_MS + 0.1 }), "stalled");
  assert.equal(midScriptTry({ ...reached, debuggerOnMs: DEBUGGER_ON_BOUND_MS + 0.1, translated: true }), "reached", "under translation the bound is not held");
  assert.equal(midScriptTry({ ...reached, debuggerOnMs: DEBUGGER_ON_BOUND_MS + 0.1, holdsTheBound: false }), "reached", "a test that does not hold the bound");
  assert.equal(midScriptTry({ ...reached, beaconsAtDebuggerOff: 1 }), "stalled");
  assert.equal(midScriptTry({ ...reached, beaconsAtDebuggerOff: 1, translated: true }), "stalled", "translated or not, the debugger must be off before the script ends");
  assert.equal(midScriptTry({ ...reached, debuggerOnMs: null, beaconsAtDebuggerOff: null }), "stalled");
  // The defect itself, whatever else the try showed.
  assert.throws(() => midScriptTry({ ...reached, hold: "pending", lateReason: null, debuggerOnMs: null, beaconsAtDebuggerOff: null }), /left waiting for a pause/);
  assert.throws(() => midScriptTry({ ...reached, hold: "pending", lateReason: null, translated: true }), /left waiting for a pause/);
});

/**
 * One try at reaching a shared worker while its main script runs. Whatever
 * the try shows is held to the honest outcome: a worker left pending fails
 * here, a held one must have had its observer first, and a late one must be
 * late for a documented reason, run unobserved and be counted unread. Only a
 * try midScriptTry calls reached is won.
 */
async function reachedMidScript(
  t: TestContext,
  name: string,
  script: string,
  options: { holdsTheBound: boolean; translation: TranslationSignal }
): Promise<{ won: boolean; measured: string }> {
  const { harness, done, heard } = await reachWhileItsScriptRuns(t, name, script);
  const workerNow = (): AttachedSharedWorker | undefined => sharedWorkersOf(harness)[0];
  // Wait for the debugger state, a hold or the end of the script.
  await waitFor(() => heard.debuggerOffBy !== null || workerNow()?.hold === "held" || workerNow()?.hold === "released" || done.length >= 1, 15_000);
  // A hold ends released, or late if another client broke it.
  if (workerNow()?.hold === "held") await waitFor(() => workerNow()?.hold !== "held", 10_000);
  const worker = workerNow();
  assert.ok(worker, "the visit heard of its shared worker");
  const debuggerOnMs = heard.attachedAt !== null && heard.debuggerOffBy !== null ? heard.debuggerOffBy - heard.attachedAt - RUNNING_SCRIPT_ATTACH_DELAY_MS : null;
  // A worker left pending throws here: the defect is never a lost try.
  const verdict = midScriptTry({
    hold: worker.hold,
    lateReason: worker.lateReason,
    debuggerOnMs,
    beaconsAtDebuggerOff: heard.beaconsAtDebuggerOff,
    holdsTheBound: options.holdsTheBound,
    translated: options.translation.translated
  });
  await waitFor(() => done.length >= 1, 10_000);
  if (verdict === "reached") {
    // The beacon can arrive before Chromium processes the queued enable
    // and disable. Require the disable's own answer, then independently
    // check inactivity again. The first, mid-spin bound is unchanged.
    await waitFor(() => workerNow()?.lateDisableAcknowledged !== undefined, 5_000);
    assert.equal(workerNow()?.lateDisableAcknowledged, true, "the queued disable never succeeded");
    assert.ok(harness.sharedVisit);
    assert.deepEqual(await harness.sharedVisit.channel.send("Debugger.getScriptSource", { scriptId: "0" }, worker.sessionId), { debuggerDisabled: true });
  }
  if (worker.hold === "released") {
    // The race was not reached: the script had not started when the breakpoint went in, and the observer preceded it.
    assert.deepEqual(done, [`${name}/true/undefined`], "a worker held at its main script ran with its observer in place");
    await harness.browser.close();
    return { won: false, measured: `the worker had not started ${RUNNING_SCRIPT_ATTACH_DELAY_MS} ms after its release, and was held and read` };
  }
  assert.equal(worker.hold, "late");
  assert.ok(documentedLateReason(worker.lateReason), `an undocumented late reason: ${String(worker.lateReason)}`);
  assert.deepEqual(done, [`${name}/false/undefined`], "the worker ran with no observer");
  assert.deepEqual(harness.installer.sharedInstallDiagnostics(), {
    installedWorkerCount: 0,
    installFailedWorkerCount: 0,
    lateWorkerCount: 1
  });
  const readout = await readWorkerRealms(harness, 500);
  assert.deepEqual(readoutTerms(readout), {
    snapshots: [],
    unread: 1,
    terms: { "shared.discovered": 1, "shared.attached": 1, "shared.attachedLate": 1 }
  });
  const measured =
    `${verdict}: late as ${String(worker.lateReason)}; ` +
    (debuggerOnMs === null ? "the barrier behind the disable was not answered" : `debugger on for at most ${debuggerOnMs.toFixed(1)} ms after the breakpoint step`) +
    `; ${String(heard.beaconsAtDebuggerOff)} of its script's beacons in by then (${options.translation.reading})`;
  if (verdict === "reached") return { won: true, measured };
  await harness.browser.close();
  return { won: false, measured };
}

/** The tries, as untilSharedWorkerRaceWon makes them, with what each measured said if every one is lost. */
async function untilReachedMidScript(t: TestContext, name: string, script: string, holdsTheBound: boolean): Promise<void> {
  const translation = translationSignal();
  const measured: string[] = [];
  try {
    await untilSharedWorkerRaceWon(
      t,
      async (tryNumber) => {
        const result = await reachedMidScript(t, name, script, { holdsTheBound, translation });
        measured.push(`try ${tryNumber}: ${result.measured}`);
        t.diagnostic(`try ${tryNumber}: ${result.measured}`);
        return result.won;
      },
      { coverageNotObtainedWhenTranslated: true }
    );
  } catch (error) {
    // Every try lost: say what each measured. Any other failure is a try's own assertion, and stands as it is.
    if (measured.length === SHARED_HOLD_TRIES && error instanceof Error) throw new assert.AssertionError({ message: `${error.message}. ${measured.join(". ")}` });
    throw error;
  }
}

test("real Chromium: a shared worker the attacher reaches while its main script still runs is late before that script ends, has the debugger off within the bound the pages claim, and is unread", { timeout: 120_000 }, async (t) => {
  await untilReachedMidScript(t, "running", spinningSharedScript(), true);
});

/**
 * A main script that names itself. With a `sourceURL` comment a script is
 * parsed, and pauses, under the name it gave itself, never under the
 * worker's own address, so its parse is not the main script's to the
 * attacher. Reached while it ran, such a worker gave the parse-order rule
 * nothing on either browser and stayed pending for the visit with the
 * debugger on. The question lists a script whatever its name. (In the
 * production order such a worker is still never held: its first pause reads
 * as another script's. That half is a coverage question of its own, in
 * docs/limitations.md.)
 */
test("real Chromium: a shared worker whose main script names itself, reached while it runs, is late before the script ends and is unread", { timeout: 120_000 }, async (t) => {
  await untilReachedMidScript(t, "self-named", spinningSharedScript("\n//# sourceURL=named-by-the-page.js"), false);
});

/**
 * The broken hold, made certain. The attacher holds the shared worker at its
 * main script and, on purpose, waits there before sending the install; a
 * second DevTools client attached to the same worker sends it a release
 * (Runtime.runIfWaitingForDebugger) inside that wait, as Playwright's detach
 * of the worker, or the attacher's own release reaching a worker another
 * client already started, does by chance (impl/hold-rate, 2026-10-27: 3 to 9
 * of 60 unloaded loads, each reported installed until this was fixed). The
 * release ends the pause: the worker runs its main script, which
 * fingerprints, with no observer. It is late, the install is never sent, and
 * the readout counts it unread and credits none of its calls.
 */
test("real Chromium: a shared worker another client lets run while it is held is late, never installed, and unread", { timeout: 60_000 }, async (t) => {
  const { origin, done } = await startWorkerFixture(t, {
    page: `<!doctype html><title>broken hold</title><script>
      new SharedWorker("/shared.js", { name: "broken" }).port.start();
    </script>`,
    scripts: { "/shared.js": `${SHARED_FINGERPRINT_SOURCE} ${SHARED_BEACON_SOURCE} onconnect = () => {};` }
  });
  // The scenario needs the hold to land before the other client breaks it;
  // a try where the attacher never held the worker is late for another
  // documented reason and proves nothing here, so it is tried again.
  await untilSharedWorkerRaceWon(t, async () => {
    done.length = 0;
    const harness = await openPausedWorkerHarness(t, { sharedWorkers: true, holdDelayMs: 500 });
    const other = await openDevtoolsBrowserChannel(await devtoolsBrowserWebSocketUrl(harness.devtoolsPort));
    t.after(() => other.close());
    const releases: string[] = [];
    other.onEvent((event) => {
      if (event.method !== "Target.attachedToTarget") return;
      const params = event.params as { sessionId?: unknown; targetInfo?: { type?: unknown } };
      if (params.targetInfo?.type !== "shared_worker" || typeof params.sessionId !== "string") return;
      const sessionId = params.sessionId;
      // Inside the attacher's wait in the worker's main-script pause.
      setTimeout(() => {
        other.send("Runtime.runIfWaitingForDebugger", {}, sessionId).then(
          () => releases.push(sessionId),
          () => undefined
        );
      }, 200);
    });
    await other.send("Target.setAutoAttach", {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: true,
      filter: [{ type: "shared_worker", exclude: false }, { exclude: true }]
    });
    await harness.page.goto(`${origin}/`, { timeout: 10_000 });
    await waitFor(() => done.length >= 1 && sharedWorkersOf(harness).some((worker) => worker.hold === "late"), 10_000);
    assert.deepEqual(done, ["broken/false/undefined"], "the main script ran with no observer");
    const [worker] = sharedWorkersOf(harness);
    assert.equal(worker.hold, "late");
    if (worker.lateReason !== "resumed-while-held") {
      assert.ok(documentedLateReason(worker.lateReason), `late for ${worker.lateReason}`);
      other.close();
      await harness.browser.close();
      return false;
    }
    assert.equal(releases.length, 1, "the other client's release was sent");
    assert.deepEqual([worker.hold, worker.lateReason, worker.holdMs], ["late", "resumed-while-held", null]);
    // Past the attacher's wait: the install it would have sent never goes out.
    await new Promise((resolve) => setTimeout(resolve, 600));
    assert.deepEqual(harness.installer.sharedInstallDiagnostics(), {
      installedWorkerCount: 0,
      installFailedWorkerCount: 0,
      lateWorkerCount: 1
    });
    const readout = await readWorkerRealms(harness, 500);
    assert.deepEqual(readoutTerms(readout), {
      snapshots: [],
      unread: 1,
      terms: { "shared.discovered": 1, "shared.attached": 1, "shared.attachedLate": 1 }
    });
    return true;
  });
});

/**
 * V6: two concurrent visits in one browser, each registered with the
 * browser's one attacher, and a third context no visit registered, all
 * loading the same page at once. Each visit holds, installs into and reads
 * its own context's shared worker only. The third context's worker is
 * detached in its attach event's own step and runs untouched.
 */
test("real Chromium: two concurrent visits each hold and read only their own shared worker, and an unregistered context's worker is only detached", { timeout: 60_000 }, async (t) => {
  const { origin, done } = await startWorkerFixture(t, {
    page: `<!doctype html><title>concurrent shared workers</title><script>
      new SharedWorker("/shared.js", { name: "w" + location.search.slice(1) }).port.start();
    </script>`,
    streamedScript: "/shared.js",
    scripts: { "/shared.js": `${SHARED_FINGERPRINT_SOURCE} ${SHARED_BEACON_SOURCE}` }
  });
  await untilSharedWorkerRaceWon(t, async () => {
    done.length = 0;
    const devtoolsPort = await reserveLoopbackPort();
    const browser = await chromium.launch({ headless: true, args: [`--remote-debugging-port=${devtoolsPort}`] });
    t.after(() => browser.close());
    const attacher = await openSharedWorkerAttacher(t, devtoolsPort);
    const first = await openVisitHarness(t, browser, devtoolsPort, { attacher });
    const second = await openVisitHarness(t, browser, devtoolsPort, { attacher });
    const unregistered = await browser.newContext();
    t.after(() => unregistered.close().catch(() => undefined));
    const thirdPage = await unregistered.newPage();
    await Promise.all([
      first.page.goto(`${origin}/?a`, { timeout: 10_000 }),
      second.page.goto(`${origin}/?b`, { timeout: 10_000 }),
      thirdPage.goto(`${origin}/?c`, { timeout: 10_000 })
    ]);
    // Beacons and attacher records arrive through different channels.
    const detaches = () => attacher.foreignDetachesForTests().filter((detach) => detach.browserContextId !== null);
    await waitFor(() => done.length >= 3 && detaches().length > 0 &&
      [first, second].every(visit => sharedWorkersOf(visit).some(sharedWorkerConcluded)), 15_000);
    const foreign = detaches();
    assert.equal(foreign.length, 1, "the unregistered context's worker was detached, and no other");
    assert.ok(foreign[0].detachSentAfterMs < 50, `the detach went out ${foreign[0].detachSentAfterMs} ms after the attach`);
    let held = true;
    for (const [visit, name] of [[first, "wa"], [second, "wb"]] as const) {
      assert.equal(sharedWorkersOf(visit).length, 1, `${name}: a visit hears only its own context's worker`);
      const readout = await readWorkerRealms(visit, 1_000);
      if (sharedWorkersHeld(visit, sharedWorkersOf(visit))) {
        assert.ok(done.includes(`${name}/true/undefined`), `${name}: the observer preceded its worker`);
        assert.deepEqual(
          [readout.diagnostics.sharedWorkers.readable, readout.unreadRealms, readout.readableSnapshots.length],
          [1, 0, 1],
          `${name}: ${JSON.stringify(readout.diagnostics.sharedWorkers)}`
        );
      } else {
        held = false;
        assert.deepEqual([readout.diagnostics.sharedWorkers.attachedLate, readout.unreadRealms], [1, 1], `${name}: a lost hold is unread`);
      }
    }
    assert.ok(done.includes("wc/false/undefined"), "the unregistered context's worker runs untouched");
    assert.equal(done.length, 3);
    if (!held) await browser.close();
    return held;
  });
});

/**
 * Call 4, the ownership rule. A shared worker is credited to the visit's main
 * document only when its script's origin is that document's origin and it was
 * created after that document committed; otherwise it is unscoped, never
 * excluded, and unread when it recorded anything. Here: a cross-origin
 * iframe's blob shared worker that fingerprints is unscoped and unread, and
 * an idle one beside it is unscoped and no realm at all; and a document that
 * started a fingerprinting shared worker and then navigated to another
 * document of its origin leaves an unscoped, unread realm, not zero.
 */
test("real Chromium: a shared worker is credited only to the main document current at its creation, of its own origin, and otherwise unscoped", { timeout: 60_000 }, async (t) => {
  let busy = false;
  const frameServer = await startWorkerFixture(t, {
    afterPageSent() {
      // Blob scripts have no network response to stage. After a lost race,
      // exercise the attacher's dedicated thread while Playwright's loop is
      // occupied. Chromium and the attacher keep running independently.
      if (busy) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120);
    },
    page: `<!doctype html><title>frame</title><script>
      const source = ${JSON.stringify(`${SHARED_FINGERPRINT_SOURCE} ${SHARED_BEACON_SOURCE}`)};
      new SharedWorker(URL.createObjectURL(new Blob([source], { type: "text/javascript" })), { name: "framed" }).port.start();
      new SharedWorker(URL.createObjectURL(new Blob(["onconnect = () => {};"], { type: "text/javascript" })), { name: "idle" }).port.start();
    </script>`
  });
  // The same server answers on "localhost", another origin than 127.0.0.1.
  const framePort = new URL(frameServer.origin).port;
  let navigated = false;
  const { origin, done } = await startWorkerFixture(t, () => ({
    page: navigated
      ? `<!doctype html><title>next document</title><p>after</p>`
      : `<!doctype html><title>first document</title><script>
          if (location.search === "?frame") {
            const frame = document.createElement("iframe");
            frame.src = "http://localhost:${framePort}/";
            document.documentElement.appendChild(frame);
          } else {
            new SharedWorker("/shared.js", { name: "replaced" }).port.start();
          }
        </script>`,
    streamedScript: "/shared.js",
    scripts: { "/shared.js": `${SHARED_FINGERPRINT_SOURCE} ${SHARED_BEACON_SOURCE}` }
  }));

  // The ownership rule applies to workers that were held and read; a lost
  // hold is unread before ownership is asked.
  await untilSharedWorkerRaceWon(t, async tryNumber => {
    busy = tryNumber > 1;
    frameServer.done.length = 0;
    const framed = await openPausedWorkerHarness(t, { sharedWorkers: true });
    await framed.page.goto(`${origin}/?frame`, { timeout: 10_000 });
    await waitFor(() => frameServer.done.length >= 1 && sharedWorkersOf(framed).length >= 2, 10_000);
    await waitFor(() => sharedWorkersOf(framed).every(sharedWorkerConcluded), 5_000);
    const framedReadout = await readWorkerRealms(framed, 1_000);
    if (!sharedWorkersHeld(framed, sharedWorkersOf(framed))) {
      assert.ok(framedReadout.diagnostics.sharedWorkers.attachedLate >= 1, JSON.stringify(framedReadout.diagnostics.sharedWorkers));
      assert.equal(framedReadout.diagnostics.sharedWorkers.readable, 0, "a frame's worker is never credited to the page");
      await framed.browser.close();
      return false;
    }
    assert.deepEqual(
      [framedReadout.diagnostics.sharedWorkers.readable, framedReadout.diagnostics.sharedWorkers.ownerUnscoped],
      [0, 2],
      JSON.stringify(framedReadout.diagnostics.sharedWorkers)
    );
    for (const worker of sharedWorkersOf(framed)) {
      assert.equal(worker.creationDocument?.securityOrigin, origin, "the attacher saw the actual main document");
      assert.equal(new URL(worker.url).origin, `http://localhost:${framePort}`, "the blob belongs to the iframe");
    }
    const framedCollection = await collectFingerprintObservationsWithCoverage([], framedReadout);
    assert.deepEqual(
      [framedCollection.attemptedWorkerRealms, framedCollection.readableWorkerRealms],
      [1, 0],
      "the fingerprinting iframe worker is one unread realm, and the idle one is none"
    );
    assert.deepEqual(framedCollection.observations, { events: [], detections: [] }, "never credited to the page");
    return true;
  });

  await untilSharedWorkerRaceWon(t, async () => {
    done.length = 0;
    navigated = false;
    const replaced = await openPausedWorkerHarness(t, { sharedWorkers: true });
    await replaced.page.goto(`${origin}/`, { timeout: 10_000 });
    await waitFor(() => done.length >= 1, 10_000);
    navigated = true;
    await replaced.page.goto(`${origin}/?next`, { timeout: 10_000 });
    await waitFor(() => sharedWorkersOf(replaced).every((worker) => worker.detached), 10_000);
    const replacedReadout = await readWorkerRealms(replaced, 1_000);
    if (!sharedWorkersHeld(replaced, sharedWorkersOf(replaced))) {
      assert.deepEqual(
        [replacedReadout.diagnostics.sharedWorkers.readable, replacedReadout.diagnostics.sharedWorkers.attachedLate],
        [0, 1],
        JSON.stringify(replacedReadout.diagnostics.sharedWorkers)
      );
      await replaced.browser.close();
      return false;
    }
    assert.deepEqual(
      [replacedReadout.diagnostics.sharedWorkers.readable, replacedReadout.diagnostics.sharedWorkers.ownerUnscoped],
      [0, 1],
      JSON.stringify(replacedReadout.diagnostics.sharedWorkers)
    );
    const replacedCollection = await collectFingerprintObservationsWithCoverage([], replacedReadout);
    assert.deepEqual([replacedCollection.attemptedWorkerRealms, replacedCollection.readableWorkerRealms], [1, 0]);
    return true;
  });
});

/**
 * Call 3: a shared worker that ends at once. A page starts a blob shared
 * worker from a frame and removes the frame in the same task, so the worker's
 * only document is gone at once and the browser ends it within a millisecond
 * of creating it, as the real sites' never-ran workers end. The attacher
 * never reaches it, so it is never read, and it is reported apart from the
 * realms that ran unread, as ended at once when its life, by the attacher's
 * own receive times, fits the bound.
 */
test("real Chromium: a shared worker the attacher never reached that ends at once is reported apart and never read", { timeout: 60_000 }, async (t) => {
  const port = await startFixtureServer(t, (_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html><title>shared worker ended at once</title><script>
      const frame = document.createElement("iframe");
      document.documentElement.appendChild(frame);
      new frame.contentWindow.SharedWorker(URL.createObjectURL(new Blob(["onconnect = () => {};"], { type: "text/javascript" })), { name: "gone" });
      frame.remove();
    </script>`);
  });
  // The worker lives under a millisecond, so on a busy runner the attacher
  // can miss its target altogether, or see it live past the bound. A try
  // that did not see it end at once must not report it so, and must count a
  // shared worker any part of the visit saw as unread. Under translation,
  // where two emulated image builds lost every try, a run of lost tries is
  // coverage not obtained; natively it still fails.
  await untilSharedWorkerRaceWon(t, async () => {
    const harness = await openPausedWorkerHarness(t, { sharedWorkers: true });
    await harness.page.goto(`http://127.0.0.1:${port}/`, { timeout: 10_000 });
    await waitFor(() => sharedWorkersOf(harness).length >= 1 && sharedWorkersOf(harness).every((worker) => worker.detached), 5_000);
    const [worker] = sharedWorkersOf(harness);
    const readout = await readWorkerRealms(harness, 500);
    const seenEndedAtOnce =
      worker !== undefined &&
      worker.detached &&
      worker.lifetimeMs !== null &&
      worker.lifetimeMs <= SHARED_WORKER_ENDED_AT_ONCE_MS;
    if (!seenEndedAtOnce) {
      assert.equal(readout.sharedWorkersEndedAtOnce, 0, "a worker not seen to end at once is never reported so");
      const seen = sharedWorkersOf(harness).length + readout.diagnostics.sharedWorkers.discovered;
      assert.equal(readout.unreadRealms > 0, seen > 0, `seen ${seen} time(s): ${JSON.stringify(readout.diagnostics.sharedWorkers)}`);
      t.diagnostic(
        worker === undefined
          ? `not seen to end at once: the attacher heard no shared worker, seen ${seen} time(s)`
          : `not seen to end at once: lifetime ${worker.lifetimeMs} ms, detached ${worker.detached}, unread ${readout.unreadRealms}`
      );
      await harness.browser.close();
      return false;
    }
    assert.equal(worker.hold, "pending", "it was never paused");
    assert.equal(worker.endedUnreached, true, "no script of it was seen");
    assert.deepEqual(
      [readout.sharedWorkersEndedAtOnce, readout.unreadRealms, readout.readableSnapshots.length],
      [1, 0, 0],
      `lifetime ${worker.lifetimeMs} ms`
    );
    return true;
  }, { coverageNotObtainedWhenTranslated: true });
});

/**
 * Design test 12 at the realm level. The channel goes away while a worker it
 * installed is alive, and the page then starts another worker the channel can
 * no longer reach. Neither can be read, and the page never reads clean.
 */
test("real Chromium: a dropped channel leaves its live worker and every later worker unread", { timeout: 60_000 }, async (t) => {
  const { origin, done } = await startWorkerFixture(t, {
    page: `<!doctype html><title>dropped channel</title><script>new Worker("/first.js");</script>`,
    scripts: {
      "/first.js": `${CANVAS_READ_SOURCE} fetch(self.location.origin + "/done/first");`,
      "/late.js": `${CANVAS_READ_SOURCE} fetch(self.location.origin + "/done/late");`
    }
  });
  const harness = await openPausedWorkerHarness(t);
  await harness.page.goto(`${origin}/`, { timeout: 10_000 });
  await waitFor(() => done.length >= 1, 15_000);
  harness.session.close();
  await harness.page.evaluate(() => {
    new Worker("/late.js");
  });
  await waitFor(() => done.length >= 2, 15_000);
  assert.deepEqual(done.sort(), ["first", "late"]);

  const readout = await readWorkerRealms(harness, 200);
  assert.deepEqual(readout.readableSnapshots, []);
  assert.equal(readout.unreadRealms, 2);
  assert.equal(readout.diagnostics.channelLostAlive, 1);
  assert.equal(readout.diagnostics.unattachedDedicated, 1);
});

/**
 * A worker that turns hostile after the install: it looks for the sink and
 * calls it by its name, replaces the canvas and size getters and the
 * collection and serialization intrinsics, deletes createImageBitmap from its
 * global, poisons Promise.prototype.then and the promise constructor lookup
 * the observer's checkpoint would meet, and then fingerprints through a bitmap
 * drawn from a text canvas into a second canvas that it reads. The observer
 * captured everything it uses at install, its createImageBitmap wrapper sits
 * on WorkerGlobalScope.prototype, where the delete does not reach, and the
 * sink was deleted before the worker's first statement.
 */
test("real Chromium: a worker that poisons its realm after install still has its fingerprinting read back", { timeout: 60_000 }, async (t) => {
  let sinkName = "";
  const hostile = () => `
    const surfaces = Object.getOwnPropertyNames(self).filter((name) => name.includes("siteBehaviorLab"));
    const sinkType = typeof self[${JSON.stringify(sinkName)}];
    let sinkCall = "none";
    try { self[${JSON.stringify(sinkName)}]("forged"); sinkCall = "called"; } catch { sinkCall = "threw"; }
    const nativeGetImageData = OffscreenCanvasRenderingContext2D.prototype.getImageData;
    Object.defineProperty(OffscreenCanvasRenderingContext2D.prototype, "canvas", { get() { return null; }, configurable: true });
    Object.defineProperty(OffscreenCanvas.prototype, "width", { get() { return 1; }, configurable: true });
    Object.defineProperty(OffscreenCanvas.prototype, "height", { get() { return 1; }, configurable: true });
    Set.prototype.add = function () { return this; };
    Map.prototype.get = function () { return undefined; };
    Map.prototype.set = function () { return this; };
    JSON.stringify = () => "{}";
    Object.keys = () => [];
    self.queueMicrotask = () => {};
    const deleted = delete self.createImageBitmap;
    const createBitmap = self.createImageBitmap;
    const nativeFetch = fetch;
    const origin = self.location.origin;
    const reflectApply = Reflect.apply;
    const report = "/done/" + String(deleted) + "-" + String(typeof createBitmap) + "-" + surfaces.length + "-" + sinkType + "-" + sinkCall;
    (async () => {
      const source = new OffscreenCanvas(200, 60);
      source.getContext("2d").fillText("abcdefghijklmnopqrstuvwxyz0123", 2, 20);
      const bitmap = await createBitmap(source);
      // Poisoned once nothing of the worker's own awaits the promise lookups.
      Promise.prototype.then = function () { throw new Error("then poisoned"); };
      Object.defineProperty(Promise.prototype, "constructor", { get() { throw new Error("constructor poisoned"); }, configurable: true });
      Reflect.apply = () => undefined;
      Function.prototype.call = function () { return undefined; };
      const target = new OffscreenCanvas(200, 60);
      const context = target.getContext("2d");
      context.drawImage(bitmap, 0, 0);
      reflectApply(nativeGetImageData, context, [0, 0, 200, 60]);
      nativeFetch(origin + report);
    })();
  `;
  const { origin, done } = await startWorkerFixture(t, () => ({
    page: `<!doctype html><title>hostile worker</title><script>new Worker("/hostile.js", { name: "hostile" });</script>`,
    scripts: { "/hostile.js": hostile() }
  }));

  const harness = await openPausedWorkerHarness(t);
  sinkName = harness.installer.sinkName;
  await harness.page.goto(`${origin}/`, { timeout: 10_000 });
  await waitFor(() => done.length >= 1, 15_000);
  // The delete succeeded and the worker still found a createImageBitmap: the
  // one on the prototype, which is the observer's wrapper. Nothing of the
  // observer is on the worker's global, and the sink is neither there nor
  // callable by its name.
  assert.deepEqual(done, ["true-function-0-undefined-threw"]);

  const readout = await readWorkerRealms(harness);
  assert.equal(readout.unreadRealms, 0, JSON.stringify(readout.diagnostics));
  const collection = await collectFingerprintObservationsWithCoverage([], readout);
  assert.equal(collection.readableWorkerRealms, 1);
  assert.deepEqual(collection.observations.detections, [
    {
      kind: "canvas-fingerprinting",
      heuristic: "openwpm-canvas-v1",
      count: 1,
      evidence: {
        readApis: ["canvas.getImageData"],
        maxCanvasWidth: 200,
        maxCanvasHeight: 60,
        maxDistinctTextCharacters: 30,
        maxTextWriteCalls: 1
      }
    }
  ]);
});

/**
 * Listener coverage is a document fact: a worker has no user input to listen
 * to. A worker's addEventListener therefore stays native, and its
 * registrations capture no stacks and never reach the interaction summaries.
 */
test("real Chromium: a worker realm keeps its native addEventListener", { timeout: 60_000 }, async (t) => {
  const { origin, done } = await startWorkerFixture(t, {
    page: `<!doctype html><title>worker listeners</title><script>new Worker("/listener.js", { name: "listener" });</script>`,
    scripts: {
      "/listener.js":
        "for (const type of ['message', 'keydown', 'input', 'click', 'scroll']) self.addEventListener(type, () => undefined);\n" +
        "fetch(self.location.origin + '/done/' + String(Function.prototype.toString.call(EventTarget.prototype.addEventListener).includes('[native code]')));"
    }
  });

  const harness = await openPausedWorkerHarness(t);
  await harness.page.goto(`${origin}/`, { timeout: 10_000 });
  await waitFor(() => done.length >= 1, 15_000);
  assert.deepEqual(done, ["true"], "the worker's addEventListener must be the native one");
  const collection = await collectFingerprintObservationsWithCoverage([], await readWorkerRealms(harness));
  assert.deepEqual(collection.observations, { events: [], detections: [] });
  assert.deepEqual([collection.attemptedWorkerRealms, collection.readableWorkerRealms], [1, 1]);
  assert.equal(collection.listenerAttributionLostFrames, 0);
  assert.deepEqual(harness.installer.installDiagnostics(), { installedWorkerCount: 1, installFailedWorkerCount: 0 });
});

/**
 * A wrapped call in a worker schedules its task's closed snapshot for the
 * microtask checkpoint. Scheduling it through a promise's `then` looks up the
 * promise's constructor and that constructor's species, which the worker's
 * own code can replace with getters, and so shows the observer to the worker
 * by a side effect a document never has: a document's wrappers schedule
 * nothing. The checkpoint runs no lookup the worker can reach, and the task's
 * closed snapshot still arrives.
 */
test("real Chromium: a wrapped worker call runs no getter the worker put on Promise", { timeout: 60_000 }, async (t) => {
  const { origin, done } = await startWorkerFixture(t, {
    page: `<!doctype html><title>promise getters</title><script>new Worker("/counting.js", { name: "counting" });</script>`,
    scripts: {
      "/counting.js": `
        let hits = 0;
        const NativePromise = Promise;
        Object.defineProperty(Promise.prototype, "constructor", { configurable: true, get() { hits += 1; return NativePromise; } });
        Object.defineProperty(Promise, Symbol.species, { configurable: true, get() { hits += 1; return NativePromise; } });
        new OffscreenCanvas(10, 10).getContext("2d").measureText("x");
        const duringCall = hits;
        setTimeout(() => fetch(self.location.origin + "/done/" + duringCall + "-" + hits), 0);
      `
    }
  });

  const harness = await openPausedWorkerHarness(t);
  await harness.page.goto(`${origin}/`, { timeout: 10_000 });
  await waitFor(() => done.length >= 1, 15_000);
  assert.deepEqual(done, ["0-0"], "neither the wrapped call nor its checkpoint may run a getter the worker defined");

  const readout = await readWorkerRealms(harness);
  assert.deepEqual([readout.diagnostics.readable, readout.unreadRealms], [1, 0], JSON.stringify(readout.diagnostics));
  const collection = await collectFingerprintObservationsWithCoverage([], readout);
  assert.ok(
    collection.observations.events.some((event) => event.api === "canvas.measureText"),
    `the task's closed snapshot must still carry its call: ${JSON.stringify(collection.observations.events)}`
  );
});
