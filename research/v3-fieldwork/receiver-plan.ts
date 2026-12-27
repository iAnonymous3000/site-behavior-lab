/** Synthetic receiver controls only. This code never enters the scanner.
 * The order, stimuli and budget are independent of its schedule function. */
import { seededRandom } from "../../lib/seeded-property";

const order = ["discovery", "default-1", "gpc-1", "dnt-1", "dnt-2", "gpc-2",
  "default-2", "gpc-header-1", "dnt-header-1"];
export const seeds = { development: 0x8c28065b, reserved: 0xf22bc8f7 };
export type Series = keyof typeof seeds;
export function receiverPlan(series: Series, seed = seeds[series]) {
  const random = seededRandom(seed);
  const slots = order.map(key => {
    const gpc = key.startsWith("gpc-"), dnt = key.startsWith("dnt-");
    const views = random.chance(0.5) ? 1 : 2;
    const delayMs = 60 + random.int(190);
    // Reserve cross-context overlap as a whole family. Development uses
    // only the main document and an opaque, unrecognized destination.
    const paired = series === "reserved";
    const failure = random.chance(0.5);
    const outside = random.chance(0.6);
    return { key, gpc, dnt, views, delayMs, failure, outside, frame: paired, worker: paired,
      cacheRequests: 2, blocked: 1 };
  });
  return { series, seed, slots, deadlineMs: 720000, visits: order.length, maxReceiptsPerVisit: 20 };
}
export type Plan = ReturnType<typeof receiverPlan>;
export type Slot = Plan["slots"][number];
export type EventName = "view" | "scroll" | "blocked" | "failed" | "worker" | "frame" | "outside" | "cache";
export type Receipt = { ticket: string; gpc: boolean; dnt: boolean;
  events: { id: number; kind: EventName; status: number }[] };
export type Join = { key: string; ticket: string };

// No user input is interpolated. Keys and tickets are bounded test labels.
// Two identical requests test overlap. A response cache can reduce the
// number of server receipts for the two asset loads.
export function fixtureDocument(s: Slot, ticket: string) {
  if (!/^fixture-[a-f0-9]{16}$/.test(ticket)) throw new Error("Bad fixture ticket");
  const ga = "/g/collect?v=2&tid=G-TEST&cid=1.2&sample=" + ticket;
  return `<!doctype html><html lang="en"><title>Public information</title>
    <meta http-equiv="Content-Security-Policy" content="img-src 'none'">
    <body style="height:2500px"><h1>Public information</h1>
    <p>The page, frame and worker counters are entirely synthetic.</p>
    <img alt="" src="${ga}&en=form_start">
    ${s.frame ? '<iframe title="Article" src="https://example.net/child?sample=' + ticket + '"></iframe>' : ""}
    <script>
    for (let n=0;n<${s.views};n++) fetch("${ga}&en=page_view",{method:"POST"});
    setTimeout(() => fetch("${ga}&en=scroll"), ${s.delayMs});
    ${s.failure ? 'fetch("' + ga + '&en=form_submit");' : ""}
    ${s.outside ? 'fetch("https://www.clarity.ms/unrecognized?sample=' + ticket + '",{mode:"no-cors"});' : ""}
    ${s.worker ? 'navigator.serviceWorker.register("/sw.js?sample=' + ticket + '");' : ""}
    const asset="/cache?sample=${ticket}";
    fetch(asset).then(r=>r.text()).then(()=>fetch(asset));
    </script></body></html>`;
}
