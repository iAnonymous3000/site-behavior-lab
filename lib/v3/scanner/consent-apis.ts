import type { Page } from "playwright";
import { readTcfApiState } from "../../consent-verification";
import type { RawConsentApisSnapshotV3 } from "../probes/consent-probe";
import { withEvalTimeout } from "./interaction-phase";

type Supplemental = Pick<RawConsentApisSnapshotV3, "gpp" | "usp" | "incomplete">;

/** Capture only the primitives the reference TCF reader needs. No DOM
 * instrumentation, closed-root access, raw CMP strings or page timer IDs. */
export function installConsentApiRuntimeV3(): void {
  const NativePromise = Promise;
  const isArray = Array.isArray;
  const isInteger = Number.isSafeInteger;
  const hasOwn = Object.hasOwn;
  const getDescriptor = Object.getOwnPropertyDescriptor;
  const ownValue = (object: object, key: string) => {
    const descriptor = getDescriptor(object, key);
    return descriptor && hasOwn(descriptor, "value") ? descriptor.value as unknown : undefined;
  };
  const scheduler = (window as Window & {
    scheduler?: { postTask(callback: () => void, opts: { delay: number }): Promise<void> }
  }).scheduler;
  const post = scheduler?.postTask?.bind(scheduler);
  const setTimer = (callback: () => void, delay: number) => {
    if (!post || !isInteger(delay) || delay < 0 || delay > 4_000) return callback();
    void post(callback, { delay });
  };
  const makePromise = <T>(executor: (resolve: (value: T) => void) => void) => new NativePromise<T>(executor);

  function supplemental(timeoutMs: number): Promise<Supplemental> {
    const gpp = ownValue(window, "__gpp");
    const usp = ownValue(window, "__uspapi");
    const result: Supplemental = {
      gpp: { present: typeof gpp === "function", applicableSections: [], gppStringPresent: false },
      usp: { present: typeof usp === "function", uspString: null }
    };
    return makePromise(resolve => {
      let pending = (typeof gpp === "function" ? 1 : 0) + (typeof usp === "function" ? 1 : 0);
      if (!pending) return resolve(result);
      const read = (
        invoke: (callback: (data: unknown, success?: boolean) => void) => void,
        project: (data: object) => void
      ) => {
        let settled = false;
        const finish = (data: unknown, success?: boolean) => {
          if (settled) return;
          settled = true;
          try {
            if (success === false || !data || typeof data !== "object" || isArray(data)) result.incomplete = true;
            else project(data);
          } catch {
            result.incomplete = true;
          }
          if (--pending === 0) resolve(result);
        };
        try {
          setTimer(() => finish(null), timeoutMs);
          if (!settled) invoke(finish);
        } catch {
          finish(null);
        }
      };
      if (typeof gpp === "function") read(cb => gpp("ping", cb), data => {
        const sections = ownValue(data, "applicableSections");
        if (isArray(sections)) {
          const length = ownValue(sections, "length");
          if (typeof length !== "number" || length > 64) result.incomplete = true;
          for (let i = 0; i < 64 && typeof length === "number" && i < length; i++) {
            const id = ownValue(sections, `${i}`);
            if (typeof id === "number" && isInteger(id) && id > 0) {
              result.gpp.applicableSections[result.gpp.applicableSections.length] = id;
            }
          }
        }
        const encoded = ownValue(data, "gppString");
        result.gpp.gppStringPresent = typeof encoded === "string" && encoded.length > 0;
      });
      if (typeof usp === "function") read(cb => usp("getUSPData", 1, cb), data => {
        const raw = ownValue(data, "uspString");
        if (typeof raw !== "string" || raw.length !== 4 || raw[0] < "1" || raw[0] > "9") return;
        let text = raw[0];
        for (let i = 1; i <= 3; i++) {
          const c = raw[i];
          if (c === "Y" || c === "y") text += "Y";
          else if (c === "N" || c === "n") text += "N";
          else if (c === "-") text += c;
          else return;
        }
        result.usp.uspString = text;
      });
    });
  }

  Object.defineProperty(window, "__siteBehaviorLabConsentRuntimeV1", {
    value: Object.freeze({
      makePromise, hasOwn, ownValue, isArray, setTimer, supplemental,
      // A settled guard ignores a late scheduler task.
      clearTimer() {}
    }),
    writable: false, configurable: false, enumerable: false
  });
}

function readSupplementalInPage(timeoutMs: number): Promise<Supplemental> {
  return (window as unknown as {
    __siteBehaviorLabConsentRuntimeV1: { supplemental(timeoutMs: number): Promise<Supplemental> }
  }).__siteBehaviorLabConsentRuntimeV1.supplemental(timeoutMs);
}

export function emptyConsentApisV3(): RawConsentApisSnapshotV3 {
  return {
    tcf: { present: false, gdprApplies: null, eventStatus: null, purposeConsents: {} },
    gpp: { present: false, applicableSections: [], gppStringPresent: false },
    usp: { present: false, uspString: null }
  };
}

export async function readConsentApisV3(page: Pick<Page, "evaluate">): Promise<RawConsentApisSnapshotV3> {
  const empty = emptyConsentApisV3();
  const failed = { ...empty, incomplete: true };
  try {
    const reads = await withEvalTimeout(Promise.all([
      page.evaluate(readTcfApiState, 1_200), page.evaluate(readSupplementalInPage, 1_200)
    ]), 4_000, null);
    if (!reads) return failed;
    const [tcf, extra] = reads;
    if (tcf.status === "read") return { ...extra, tcf: { present: true, ...tcf } };
    if (tcf.status === "unavailable") return { ...extra, tcf: empty.tcf };
    return { ...extra, tcf: { ...empty.tcf, present: true }, incomplete: true };
  } catch {
    return failed;
  }
}
