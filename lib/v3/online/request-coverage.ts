import type { Request, Response } from "playwright";
import { MAX_REQUESTS } from "../journey/evidence";

type Group = { page: number; context: number };
type Candidate = { group: Group; started: number; reply?: { response: Response; at: number } };

/**
 * Playwright can attribute a worker's fetch to its owning frame. Use a
 * method and URL only to exclude overlaps, never to transfer a response,
 * header, clock or initiator. A response must point to the original Request.
 * Retain bounded references only during the visit. Nothing here is exported.
 */
export class RequestCoverage {
  private groups = new Map<string, Group>();
  private candidates = new Map<Request, Candidate>();
  private bytes = 0;
  private contextCount = 0;
  private limited = false;

  constructor(private recover: boolean, private incomplete: () => void) {}

  private group(method: string, url: string) {
    if (this.limited || !/^https?:\/\//.test(url)) return;
    this.bytes += 2 * (method.length + url.length);
    if (this.bytes > 16 * 1024 * 1024) {
      this.limited = true;
      this.incomplete();
      return;
    }
    const key = method + " " + url.split("#", 1)[0];
    let group = this.groups.get(key);
    if (!group) this.groups.set(key, group = { page: 0, context: 0 });
    return group;
  }
  page(method: string, url: string) {
    const group = this.group(method, url);
    if (group) group.page++;
  }
  request(request: Request, started: number) {
    const group = this.group(request.method(), request.url());
    if (!group) return;
    if (++this.contextCount > MAX_REQUESTS) {
      this.limited = true;
      this.incomplete();
      return;
    }
    group.context++;
    if (!this.recover) return;
    if (this.candidates.has(request)) {
      this.limited = true;
      this.incomplete();
    } else this.candidates.set(request, { group, started });
  }
  response(response: Response, at: number) {
    const item = this.candidates.get(response.request());
    if (!item) return;
    if (item.reply) { this.limited = true; this.incomplete(); return; }
    item.reply = { response, at };
  }
  finish(accept: (request: Request, item: Candidate) => void) {
    // When any page request shares this key, the excess cannot safely be
    // attributed. If a limit was hit, even the exclusion set is incomplete.
    // Separate the minimum number of extra attempts from the ability
    // to name their senders. With three distinct browser requests and
    // two page events, at least one attempt is missing from the trace.
    let excess = 0;
    for (const { page, context } of this.groups.values()) {
      if (page && context > page) excess += context - page;
      if (context > page && (page || !this.recover)) this.incomplete();
    }
    if (!this.limited) {
      for (const [request, item] of this.candidates) {
        if (!item.group.page) accept(request, item);
      }
    }
    this.candidates.clear();
    this.groups.clear();
    return this.limited ? 0 : excess;
  }
}
