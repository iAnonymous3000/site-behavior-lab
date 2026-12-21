import type { Frame, Page, Worker } from "playwright";
import { partyRegistrableDomain } from "../../domain-utils";
import { reducedHost } from "../journey/evidence";
import { bool, list, object, oneOf, optional } from "../journey/shape";
import { raceTimeout } from "../scanner/cdp-read";

const LIMIT = 32;
const context = object({
  kind: oneOf("frame", "dedicated-worker", "service-worker"),
  site: optional(reducedHost), gpc: oneOf("on", "off", "unset", "unknown")
});
export const contexts = object({ rows: list(context, LIMIT), limited: bool });
export type Contexts = ReturnType<typeof contexts>;

export function contextSite(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    const host = partyRegistrableDomain(url.hostname);
    return host ? reducedHost(host) : null;
  } catch { return null; }
}

// Read only the exposed boolean. A page or worker can change its own
// property. Do not inject a shim into workers to make this test pass.
function exposed() {
  try {
    if (!("globalPrivacyControl" in navigator)) return "unset";
    const value = navigator.globalPrivacyControl;
    if (typeof value === "boolean") return value ? "on" : "off";
  } catch { /* Inaccessible, changed or opaque. */ }
  return "unknown";
}

function read(scope: { evaluate(fn: typeof exposed): Promise<string> }) {
  return scope.evaluate(exposed);
}

export function watchContexts(page: Page) {
  const browser = page.context();
  const found = new Map<Frame | Worker, { kind: "frame" | "dedicated-worker" | "service-worker" }>();
  let limited = false;
  function remember(item: Frame | Worker, kind: "frame" | "dedicated-worker" | "service-worker") {
    if (found.has(item)) return;
    if (found.size >= LIMIT) { limited = true; return; }
    found.set(item, { kind });
  }
  const service = (worker: Worker) => remember(worker, "service-worker");
  const dedicated = (worker: Worker) => remember(worker, "dedicated-worker");
  const frame = (child: Frame) => { if (child !== page.mainFrame()) remember(child, "frame"); };
  browser.on("serviceworker", service);
  page.on("worker", dedicated);
  page.on("frameattached", frame);
  browser.serviceWorkers().forEach(service);
  page.workers().forEach(dedicated);
  page.frames().forEach(frame);
  function detach() {
    browser.off("serviceworker", service);
    page.off("worker", dedicated);
    page.off("frameattached", frame);
    page.off("close", detach);
  }
  page.on("close", detach);
  return async (): Promise<Contexts> => {
    detach();
    const rows = await Promise.all([...found].map(async ([item, { kind }]) => {
      const address = item.url();
      try {
        const gpc = await raceTimeout(read(item), 600, "unknown");
        if (item.url() === address && gpc !== "unknown") return context({ kind, site: contextSite(address), gpc });
      } catch { /* Detached or unresponsive. */ }
      limited = true;
      return context({ kind, site: null, gpc: "unknown" });
    }));
    return { rows, limited };
  };
}
