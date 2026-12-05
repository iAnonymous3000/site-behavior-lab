import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

// JSX spacing ({" "}) and line breaks read as one space, as a reader sees them.
function readNormalized(relativePath: string): string {
  return readFileSync(path.join(process.cwd(), relativePath), "utf8").replace(/\{" "\}/g, " ").replace(/\s+/g, " ");
}

// Booleans, not assert.match on the whole page: a failing match on a large
// actual can garble the runner's output while it builds the message.
function says(page: string, file: string, statement: RegExp): void {
  assert.ok(statement.test(page), `${file} no longer says ${statement}`);
}

function doesNotSay(page: string, file: string, statement: RegExp): void {
  assert.ok(!statement.test(page), `${file} says ${statement} again`);
}

// The restart-safe queue belonged to the retired POST /api/scan route and can
// no longer create a record (lib/retired-scan-api.test.ts holds the code to
// that). The page keeps its data boundary, in the past tense, for any copy
// that a platform recovery snapshot may still hold.
test("privacy page describes the retired durable-queue data boundary in the past tense", () => {
  const privacyPage = readNormalized("app/privacy/page.tsx");

  says(privacyPage, "app/privacy/page.tsx", /Restart-safe queue state was separate from a report\./);
  says(privacyPage, "app/privacy/page.tsx", /belonged to the retired <code>POST \/api\/scan<\/code> route, so it no longer runs and no new queue record can be created/);
  says(privacyPage, "app/privacy/page.tsx", /Restart-safe execution belonged to the retired <code>POST \/api\/scan<\/code> route, so it no longer runs\./);
  says(privacyPage, "app/privacy/page.tsx", /scheme, host, and path/);
  says(privacyPage, "app/privacy/page.tsx", /at most 75 minutes/);
  says(privacyPage, "app/privacy/page.tsx", /never contained your IP address or client hash/);
  says(privacyPage, "app/privacy/page.tsx", /Turnstile or access tokens/);
  says(privacyPage, "app/privacy/page.tsx", /request headers, cookies, screenshots, page evidence, or scan results/);
  says(privacyPage, "app/privacy/page.tsx", /encrypted a job record before committing it/);
  says(privacyPage, "app/privacy/page.tsx", /recovery snapshots.*copies remain application-encrypted/);
  // The present-tense sentences that said the queue could still run.
  doesNotSay(privacyPage, "app/privacy/page.tsx", /This mode remains disabled unless/);
  doesNotSay(privacyPage, "app/privacy/page.tsx", /When optional restart-safe execution is enabled/);
  doesNotSay(privacyPage, "app/privacy/page.tsx", /If restart-safe jobs are enabled/);
  doesNotSay(privacyPage, "app/privacy/page.tsx", /The optional restart-safe job record does not copy/);
});

// No live code writes the tab recovery record (lib/retired-scan-api.test.ts
// fails if a caller of either persist function comes back). The access key
// travels only with the v3 scan request.
test("privacy page says a live scan writes no tab recovery record and keeps the access key in memory", () => {
  const privacyPage = readNormalized("app/privacy/page.tsx");

  says(privacyPage, "app/privacy/page.tsx", /keeps it in memory while open/);
  says(privacyPage, "app/privacy/page.tsx", /not placed in local or session storage/);
  says(privacyPage, "app/privacy/page.tsx", /it is sent only to that scanner, and only with the scan request\./);
  says(privacyPage, "app/privacy/page.tsx", /A live scan writes no recovery record in this tab\./);
  says(privacyPage, "app/privacy/page.tsx", /saves no job ID, status path, or report ID in browser <code>sessionStorage<\/code>/);
  says(privacyPage, "app/privacy/page.tsx", /never contained the scanned address, options, access key, Turnstile token, report, screenshot, or page evidence/);
  says(privacyPage, "app/privacy/page.tsx", /valid for at most 75 minutes/);
  doesNotSay(privacyPage, "app/privacy/page.tsx", /keeps a short-lived recovery pointer/);
  doesNotSay(privacyPage, "app/privacy/page.tsx", /Dismiss recovery/);
  doesNotSay(privacyPage, "app/privacy/page.tsx", /for admission, status, or cancellation/);
});

test("privacy page says scheduled rescans no longer run and keeps the live watch read and delete", () => {
  const privacyPage = readNormalized("app/privacy/page.tsx");

  says(privacyPage, "app/privacy/page.tsx", /Encrypted scheduled rescans no longer run\./);
  says(privacyPage, "app/privacy/page.tsx", /so no scheduled rescan can be created or run/);
  says(privacyPage, "app/privacy/page.tsx", /for at most five total runs \(the immediate scan was the first, so at most four scheduled rescans followed\) or 30 days/);
  // Read and delete by capability still answer at the edge with the flag off.
  says(privacyPage, "app/privacy/page.tsx", /metadata can still be read, and the watch deleted, with its control capability while the feature is off/);
  says(privacyPage, "app/privacy/page.tsx", /Neither feature can create a new record now\. Cloudflare still hosts any watch record that remains, and after one is deleted its platform recovery snapshots can keep encrypted copies/);
  says(privacyPage, "app/privacy/page.tsx", /the rollout procedure also required a live lease-expiry recovery test\./);
  doesNotSay(privacyPage, "app/privacy/page.tsx", /passed the live lease-expiry recovery gate/);
  doesNotSay(privacyPage, "app/privacy/page.tsx", /When the feature was enabled|When it was enabled/);
  doesNotSay(privacyPage, "app/privacy/page.tsx", /When the post-durability feature is explicitly enabled/);
  doesNotSay(privacyPage, "app/privacy/page.tsx", /If scheduled rescans are enabled/);
  doesNotSay(privacyPage, "app/privacy/page.tsx", /Scheduled rescan execution uses a small global/);
});

test("methodology page discloses retry behavior without merging attempts", () => {
  const methodologyPage = readNormalized("app/methodology/page.tsx");

  says(methodologyPage, "app/methodology/page.tsx", /fenced lease with at most two attempts/);
  says(methodologyPage, "app/methodology/page.tsx", /extra automated visit that was partial or that completed before its result was lost/);
  says(methodologyPage, "app/methodology/page.tsx", /never combines requests or other evidence across attempts/);
  says(methodologyPage, "app/methodology/page.tsx", /reconciled that exact report instead of visiting the site again/);
});

test("methodology page says encrypted watches no longer run", () => {
  const methodologyPage = readNormalized("app/methodology/page.tsx");

  says(methodologyPage, "app/methodology/page.tsx", /Encrypted watches depended on private scanner routes that were removed with the retired <code>POST \/api\/scan<\/code> route, so they no longer run\./);
  says(methodologyPage, "app/methodology/page.tsx", /An optional encrypted watch scheduled one immediate single-mode visit/);
  says(methodologyPage, "app/methodology/page.tsx", /a watch was a scheduled rescan convenience/);
  doesNotSay(methodologyPage, "app/methodology/page.tsx", /An optional encrypted watch schedules/);
  doesNotSay(methodologyPage, "app/methodology/page.tsx", /a watch is a scheduled rescan convenience/);
});

// The lead sentence of this paragraph was approved on 2026-12-04 and is held
// verbatim; the description after it is in the past tense like the privacy page.
test("methodology page describes the retired restart-safe queue data in the past tense", () => {
  const methodologyPage = readNormalized("app/methodology/page.tsx");

  says(methodologyPage, "app/methodology/page.tsx", /The restart-safe scan path this paragraph describes belonged to the retired <code>POST \/api\/scan<\/code> route, so it no longer runs\./);
  says(methodologyPage, "app/methodology/page.tsx", /Restart-safe queue data, when explicitly enabled, was infrastructure state rather than report evidence\./);
  says(methodologyPage, "app/methodology/page.tsx", /the active ciphertext was bounded to 75 minutes and deleted on every terminal outcome/);
  says(methodologyPage, "app/methodology/page.tsx", /This path ran only where its flag, encryption key, private coordinator authentication, and coordinator address were set; the rollout procedure also required the privacy disclosure and a live lease-expiry test\./);
  doesNotSay(methodologyPage, "app/methodology/page.tsx", /This path stayed disabled unless/);
  doesNotSay(methodologyPage, "app/methodology/page.tsx", /is infrastructure state rather than report evidence/);
  doesNotSay(methodologyPage, "app/methodology/page.tsx", /This path stays disabled until/);
});
