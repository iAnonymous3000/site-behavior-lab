import type { Page } from "playwright";
import { partyRegistrableDomain } from "../../domain-utils";
import { reducedHost } from "../journey/evidence";
import type { Review } from "./review";

// Runs before site scripts on the top page only. Forward every assignment,
// including non-strings, unchanged and exactly once. Do not stringify a
// caller-supplied object, examine a stack, log cookie values or read a URL
// back into the evidence. Misses async callers, other frames and CookieStore.
export function observeAnalyticsWriter() {
  if (self !== top) return;
  const page = document;
  const descriptor = Object.getOwnPropertyDescriptor(Document.prototype, "cookie");
  const current = Object.getOwnPropertyDescriptor(Document.prototype, "currentScript")?.get;
  const source = Object.getOwnPropertyDescriptor(HTMLScriptElement.prototype, "src")?.get;
  if (!descriptor?.configurable || !descriptor.get || !descriptor.set || !current || !source) return;
  const { get, set } = descriptor;
  const apply = Reflect.apply;
  const NativeURL = URL;
  const originHost = Object.getOwnPropertyDescriptor(URL.prototype, "hostname")!.get!;
  const regex = RegExp.prototype.exec;
  const match = (re: RegExp, s: string) => apply(regex, re, [s]) !== null;
  const visible = () => match(/(?:^|;)[ \t]*_ga=[^;]+/, apply(get, page, []));
  let report = "none";
  const state = () => report;
  const setter = new Proxy(set, {
    apply(target, receiver, args) {
      const value = args[0];
      let track = false, absent = false;
      if (receiver === page && report === "none" && typeof value === "string" &&
          value.length <= 4096 && match(/^[ \t]*_ga[ \t]*=/, value)) {
        track = true;
        try { absent = !visible(); } catch { /* visibility unknown */ }
      }
      const result = apply(target, receiver, args);
      if (track) {
        report = "attempt:unknown";
        try {
          const signal = absent && visible() ? "appeared" : "attempt";
          report = signal + ":unknown";
          const script = apply(current, page, []);
          if (script) {
            const src = apply(source, script, []);
            if (!src) report = signal + ":inline";
            else if (src.length <= 32768 && match(/^https?:\/\//, src)) {
              report = signal + ":external:" + apply(originHost, new NativeURL(src), []);
            }
          }
        } catch { /* An unrecognized caller remains unknown. */ }
      }
      return result;
    }
  });
  Object.defineProperty(page, "__sblFirstAnalyticsWrite", { value: state });
  Object.defineProperty(Document.prototype, "cookie", { ...descriptor, set: setter });
}

export async function firstWriter(page: Page): Promise<Review["writer"]> {
  const value: unknown = await page.evaluate(() => {
    const read = (document as Document & { __sblFirstAnalyticsWrite?: () => string }).__sblFirstAnalyticsWrite;
    return read?.();
  });
  if (value === "none") return { source: "none", appeared: false, site: null };
  if (typeof value !== "string" || value.length > 280) return null;
  const parts = /^(appeared|attempt):(?:(inline|unknown)|external:([a-z0-9.-]{1,253}))$/.exec(value);
  if (!parts) return null;
  const appeared = parts[1] === "appeared";
  const site = parts[3] && partyRegistrableDomain(parts[3]);
  if (site) return { source: "external", site: reducedHost(site), appeared };
  return { source: parts[2] === "inline" ? "inline" : "unknown", site: null, appeared };
}
