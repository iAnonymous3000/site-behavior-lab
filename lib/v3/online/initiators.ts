import { createHash } from "node:crypto";
import { partyKey, partyRegistrableDomain } from "../../domain-utils";
import { MAX_REQUESTS, MAX_ROWS, reducedHost, type Observation } from "../journey/evidence";
import type { Detail, Initiator } from "./record";

type Caller = { scriptId: string; url: string; lineNumber: number; columnNumber: number };
type Candidate = Omit<Initiator, "status" | "source"> & { id: string; match: string };
const resourceTypes = new Map<string, Initiator["resource"]>([
  ["Fetch", "fetch"], ["XHR", "xhr"], ["Ping", "ping"], ["Image", "image"], ["Script", "script"]
]);

function siteOf(url: string) {
  if (url.length > 32768) return null;
  const u = new URL(url);
  return ["https:", "http:"].includes(u.protocol) && partyRegistrableDomain(u.hostname)
    ? reducedHost(partyKey(u.hostname)) : null;
}

// Ephemeral equality only. Never export script paths, a hash of a potentially
// personalized URL, raw script IDs, stack strings, query data or source text.
const key = (url: string) => createHash("sha256").update(url).digest("hex");

/** Direct top stack frame on the very same CDP request. A script's URL
 * may be supplied by the page (sourceURL). A unique earlier script load
 * corroborates its label, but it never supplies the target response or
 * identifies a person, a legal processor or the author of a frame signal. */
export function captureInitiators(detail: Detail) {
  const ids = new Map<string, number>();
  const sources = new Map<string, { id: string; position: number } | null>();
  const rows: Candidate[] = [];
  let inspected = 0;

  function request(position: number, id: string, url: string, method: string, type: string | undefined, caller?: Caller) {
    if (method === "OPTIONS" || position > MAX_REQUESTS) return;
    try {
      if (type === "Script") {
        const hash = key(url);
        sources.set(hash, sources.has(hash) ? null : { id, position });
      }
      if (!caller) return;
      const { lineNumber: line, columnNumber: column, scriptId } = caller;
      inspected += caller.url.length;
      if (inspected > 2 * 1024 * 1024 || caller.url.length > 32768 || !/^[1-9]\d{0,18}$/.test(scriptId) ||
        ![line, column].every(n => Number.isSafeInteger(n) && n >= 0 && n < 10_000_000)) {
        detail.limitedInitiators = true;
        return;
      }
      const site = siteOf(caller.url), target = siteOf(url);
      if (!site || !target) { detail.limitedInitiators = true; return; }
      const script = scriptId + "/" + site;
      if (!ids.has(script)) ids.set(script, ids.size + 1);
      rows.push({ id, match: key(caller.url), site, target, script: ids.get(script)!, request: position,
        method: method === "GET" || method === "POST" ? method : "other",
        resource: resourceTypes.get(type ?? "") ?? "other", line: line + 1, column: column + 1 });
    } catch { detail.limitedInitiators = true; }
  }

  function finish(o: Observation, success: (id: string) => number | null) {
    const events = new Map(o.requests.map(r => [r.position, r]));
    function consistent(position: number, site: string, status: number) {
      const row = events.get(position);
      return !row || (row.owner === "page" && row.kind !== "document" && row.delivery === "response" &&
        row.status === status && site === partyKey(row.destination));
    }
    // Give decoded rows priority if many unrelated assets share the page.
    rows.sort((a, b) => Number(events.has(b.request)) - Number(events.has(a.request)));
    for (const { id, match, ...item } of rows) {
      const status = success(id);
      if (status === null) continue;
      if (!consistent(item.request, item.target, status) ||
        (events.has(item.request) && events.get(item.request)!.method !== item.method)) {
        detail.limitedInitiators = true;
        continue;
      }
      if (detail.initiators.length === MAX_ROWS) { detail.limitedInitiators = true; break; }
      const earlier = sources.get(match);
      const scriptStatus = earlier && earlier.position < item.request ? success(earlier.id) : null;
      const source = earlier && scriptStatus !== null && consistent(earlier.position, item.site, scriptStatus)
        ? earlier.position : null;
      detail.initiators.push({ ...item, status, source });
    }
    detail.initiators.sort((a, b) => a.request - b.request);
    ids.clear();
    sources.clear();
    rows.length = 0;
  }
  return { request, finish };
}
