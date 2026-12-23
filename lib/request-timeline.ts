import type { NetworkRequestRecord } from "./types";

/** At most this many time buckets per lane, independent of retained evidence. */
export const REQUEST_TIMELINE_MARK_LIMIT = 500;

export type RequestTimelineMark = Readonly<{
  xRatio: number;
  role: "first-party" | "third-party" | "tracker";
}>;

export type RequestTimelineModel = Readonly<{
  maxTime: number;
  marks: readonly RequestTimelineMark[];
}>;

/**
 * `spanMs`, when given, is the scale's end: the visit's own time scale
 * (visitTimeScale in lib/domain-evidence-table.ts), so the timeline and the
 * tables' time strips place one request at one position. Without it the
 * scale ends at the last request.
 */
export function buildRequestTimelineModel(
  requests: readonly NetworkRequestRecord[],
  markLimit = REQUEST_TIMELINE_MARK_LIMIT,
  spanMs?: number
): RequestTimelineModel {
  if (!Number.isSafeInteger(markLimit) || markLimit <= 0) {
    throw new TypeError("timeline mark limit must be a positive integer");
  }
  let maxTime = Math.max(1, spanMs ?? 1);
  for (const request of requests) maxTime = Math.max(maxTime, request.startedAtMs);

  if (requests.length <= markLimit) {
    return Object.freeze({
      maxTime,
      marks: Object.freeze(requests.map((request) => Object.freeze({
        xRatio: request.startedAtMs / maxTime,
        role: requestRole(request)
      })))
    });
  }

  // Keep one real position per occupied lane and time slot. A busy tracker
  // lane must never erase the other lanes. At most three marks per slot.
  const buckets = new Map<string, RequestTimelineMark>();
  for (const request of requests) {
    const bucket = Math.max(0, Math.min(markLimit - 1, Math.floor((request.startedAtMs / maxTime) * markLimit)));
    const role = requestRole(request);
    const key = `${role}:${bucket}`;
    const xRatio = request.startedAtMs / maxTime;
    if (xRatio < (buckets.get(key)?.xRatio ?? Infinity)) buckets.set(key, Object.freeze({ xRatio, role }));
  }
  return Object.freeze({
    maxTime,
    marks: Object.freeze([...buckets.values()].sort((left, right) => left.xRatio - right.xRatio))
  });
}

function requestRole(request: NetworkRequestRecord): RequestTimelineMark["role"] {
  if (request.tracker) return "tracker";
  return request.thirdParty ? "third-party" : "first-party";
}
