import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const command = "scripts/rehearse-share-expiry.mjs";
const source = "research/share-expiry-2026-12-27.json";
const date = (s: string) => new Date(s).toISOString();

test("the operator record distinguishes denial while blobs exist from four later confirmed deletions", () => {
  const bytes = readFileSync(source, "utf8");
  assert.doesNotMatch(bytes, /health\/|shop\.example|sample-person|v3\/(?:retention|reports|pdfs)|bucket|account/i);
  const { scriptSha256, report, record } = JSON.parse(bytes);
  assert.equal(createHash("sha256").update(readFileSync(command)).digest("hex"), scriptSha256);
  assert.equal(report.storage, "r2");
  assert.equal(report.index, "local in-memory SQLite");
  const times = [report.started, report.liveRead, report.expiresAt, report.withheldAt, report.beforePrune, report.verifiedEmpty];
  assert.deepEqual(times.map(date), [...times].sort());
  assert.equal(Date.parse(report.expiresAt) - Date.parse(report.started), 130_000);
  assert.ok(report.liveRead < report.expiresAt);
  assert.equal(report.objectsBeforeCleanup, 4);
  assert.equal(report.objectsAfterCleanup, 0);
  assert.equal(report.expiredReadersWithheld, report.liveReaders);
  assert.equal(report.liveReaders, 2);
  const actions = record.map(({ op, serial, at, outcome }: { op: string; serial: number; at: string; outcome: string | number }, i: number) => {
    assert.equal(serial, i + 1);
    assert.equal(date(at), at);
    if (i > 0) assert.ok(record[i - 1].at <= at);
    return op + " " + outcome;
  });
  assert.equal(actions[0], "LIST 0");
  const present = actions.indexOf("LIST 4");
  assert.ok(report.withheldAt <= record[present].at && record[present].at <= report.beforePrune);
  assert.deepEqual(actions.slice(present - 4, present), Array(4).fill("GET present"));
  assert.ok(record[present - 4].at >= report.withheldAt);
  const first = actions.indexOf("DELETE success");
  assert.ok(record[first].at > report.beforePrune && first > present);
  assert.deepEqual(actions.slice(first), [...Array(4).fill("DELETE success"), "LIST 0", ...Array(4).fill("GET absent"), "LIST 0"]);
});

test("the retention rehearsal requires explicit mode and runs offline with a real short deadline", () => {
  const run = (...args: string[]) => execFileSync(process.execPath, [command, ...args], {
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"]
  });
  assert.throws(() => run());
  const report = JSON.parse(run("--local"));
  assert.equal(report.storage, "filesystem");
  assert.equal(report.liveReaders, 2);
  assert.equal(report.expiredReadersWithheld, 2);
  assert.equal(report.objectsBeforeCleanup, 4);
  assert.equal(report.objectsAfterCleanup, 0);
  assert.equal(report.cacheControl, "private, no-store");
  assert.ok(report.redacted && report.liveRead < report.expiresAt && report.expiresAt <= report.withheldAt);
});
