import assert from "node:assert/strict";
import { test } from "node:test";
import { buildRequestTimelineModel, REQUEST_TIMELINE_MARK_LIMIT } from "./request-timeline";
import type { NetworkRequestRecord } from "./types";

test("timeline buckets an adversarial request collection into a fixed DOM budget", () => {
  const requests = Array.from({ length: 50_000 }, (_, index) => request(index + 1, index));
  const model = buildRequestTimelineModel(requests);
  assert.equal(model.maxTime, 49_999);
  assert.ok(model.marks.length <= 3 * REQUEST_TIMELINE_MARK_LIMIT);
  assert.equal(model.marks.some((mark) => mark.role === "tracker"), true);
  assert.equal(model.marks[0].xRatio, 0);
  assert.ok(model.marks.at(-1)!.xRatio > 0.95);
  assert.ok(model.marks.every((mark, i) => !i || mark.xRatio >= model.marks[i - 1].xRatio));
});

test("overlapping rows keep an independent mark in every lane even above the limit", () => {
  const requests = [{ ...request(1, 1), thirdParty: false }, request(2, 1), request(3, 1), request(4, 1)];
  const timeline = buildRequestTimelineModel(requests, 1);
  assert.deepEqual(timeline.marks.map(mark => mark.role), ["first-party", "third-party", "tracker"]);
  assert.ok(timeline.marks.every(mark => mark.xRatio === 1));
});

test("timeline retains every ordinary request below the render budget", () => {
  const model = buildRequestTimelineModel([request(1, 0), request(2, 10)]);
  assert.equal(model.maxTime, 10);
  assert.equal(model.marks.length, 2);
  assert.deepEqual(model.marks.map(mark => mark.xRatio), [0, 1]);
});

function request(id: number, startedAtMs: number): NetworkRequestRecord {
  return {
    id,
    url: "https://cdn.example.test/a",
    domain: "cdn.example.test",
    method: "GET",
    resourceType: "image",
    status: 200,
    thirdParty: true,
    tracker: id % 3 === 0
      ? { domain: "example.test", entity: "Example", category: "analytics", confidence: "curated" }
      : null,
    startedAtMs
  };
}
