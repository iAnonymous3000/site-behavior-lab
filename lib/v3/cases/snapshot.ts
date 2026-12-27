/** Text is supplied separately by the investigator. Only normalized
 * text and paragraph digests can be checked against the original.
 * Only plain text is compared locally. Never render it as markup or send it to a service. */
import { sha256BytesHex } from "../../sha256";
import { check } from "../journey/shape";
import type { Bundle } from "../online/evidence";
import { partyKey } from "../../domain-utils";
import type { Claim } from "../online/claim-check";
import { inspectNotice, normalizeNotice, statedDate } from "../online/notice";

const utf8 = new TextEncoder();
export const bytesHash = (raw: string) => sha256BytesHex(utf8.encode(raw));
export const SNAPSHOT_LIMIT = 120_000;
export const SNAPSHOTS = 8;

export function safePlain(s: string) {
  return !/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff\ud800-\udfff]/u.test(s);
}
export function snapshotText(raw: unknown) {
  check(typeof raw === "string" && raw.length <= SNAPSHOT_LIMIT && raw.trim() && safePlain(raw));
  return raw;
}

export function documents(bundle: Bundle) {
  return bundle.evidence.discovery.flatMap(({ visit, path }, i) =>
    visit.notice?.identified ? [{ document: i + 1, path }] : []);
}

export function snapshotReview(bundle: Bundle, document: number, raw: string) {
  const item = bundle.evidence.discovery[document - 1];
  const notice = item?.visit.notice;
  check(notice?.identified);
  const normalized = normalizeNotice(snapshotText(raw));
  const sha256 = bytesHash(normalized);
  const blocks = new Set(normalized.split("\n").map(bytesHash));
  const clauses = item.visit.detail?.clauses.filter(c => blocks.has(c.sha256) || c.sha256 === sha256) ?? [];
  // Requiring both digests avoids crediting a copy stripped of the
  // exception that made the original claim unsafe to compare.
  const context = notice.withheld?.filter(h => blocks.has(h.passage.sha256) && blocks.has(h.context.sha256)) ?? [];
  const match = !notice.truncated && sha256 === notice.sha256 ? "normalized" :
    clauses.length || context.length ? "passage" : "unmatched";
  const explanation = match === "normalized" ? "The normalized text matches the recorded document digest." :
    match === "passage" ? "Only specific passage digests match. The rest of this copy is unverified." :
    "No digest match. Preserve this as a separate copy. It cannot establish what the scanner saw.";
  return { path: item.path, match, explanation, context: context.map(c => c.statement.kind), clauses: clauses.map(c => c.kind), stated: statedDate(normalized), sha256 };
}

/** Additional, local-only veto. A supplied text can never unlock a
 * comparison the recorded evidence withheld. Never pass the text or new
 * matches back to the caller or the tool projection. */
export function checkCopy(bundle: Bundle, document: number, raw: string, claims: Pick<Claim, "document" | "pointer" | "quote" | "kind" | "id" | "test" | "evidenceSha256">[]) {
  const review = snapshotReview(bundle, document, raw);
  const selected = bundle.evidence.discovery[document - 1].visit;
  const source = selected.notice!;
  const path = "/evidence/discovery/" + (document - 1) + "/visit/notice";
  const normalized = normalizeNotice(raw);
  const lines = normalized.split("\n");
  // Recompute qualifiers on a detached detail. inspectNotice updates
  // capture metadata. Mutating the imported evidence would break its seal.
  const reread = review.match === "normalized" && selected.detail ? inspectNotice(raw, false, true, {
    domain: partyKey(new URL(bundle.evidence.origin).hostname), blocks: [], detail: structuredClone(selected.detail),
    scope: true, current: true, passageTests: true, reviewDay: bundle.evidence.startedAt.slice(0, 10)
  }) : null;
  const verified = claims.flatMap(claim => {
    const d = claim.document;
    check(claim.evidenceSha256 === bundle.sha256 && d.pointer === path && d.id === "D" + document &&
      d.normalizedSha256 === source.sha256);
    if (claim.test === "scope" || !reread || reread.scope || !d.passage.sha256) return [];
    const i = source.statements.findIndex(a => a.kind === claim.kind && a.quote === claim.quote);
    check(i >= 0 && claim.pointer === path + "/statements/" + i && claim.id === "statement-D" + document + "." + (i + 1));
    const block = lines.filter(line => line.includes(claim.quote));
    if (block.length !== 1 || block[0].split(claim.quote).length !== 2 ||
        bytesHash(block[0]) !== d.passage.sha256 || d.context.sha256 !== d.passage.sha256 ||
        !selected.detail?.clauses.some(c => c.kind === claim.kind && c.sha256 === d.passage.sha256) ||
        !reread.statements.some(a => a.kind === claim.kind && a.quote === claim.quote)) return [];
    return [claim.id];
  });
  return { match: review.match, explanation: review.explanation, verified };
}
