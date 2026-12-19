import { isPreV323ScannerVersionV3, type ScanArmV3 } from "./schema";

type DocumentRow = {
  resourceType: string;
  status: number | null;
  responseHeaders: { setCookieCount?: number };
  encodedBytes: number;
  redirectChain: readonly string[];
};

/** A small transfer is a reason to check the rendered subject, never
 * evidence by itself that a site blocked the browser. */
function singleSmallDocumentV3(rows: readonly DocumentRow[]): boolean {
  if (rows.length !== 1) return false;
  const [row] = rows;
  return row.resourceType === "document" && row.status === 200 && !row.redirectChain.length &&
    Number.isSafeInteger(row.encodedBytes) && row.encodedBytes > 0 && row.encodedBytes <= 2_048;
}

export function lacksPageContentV3(text: string): boolean {
  const visible = text.replace(/[\u200B-\u200F\u2060\uFEFF]/g, "").trim().replace(/\s+/g, " ");
  return !visible || /^(?:loading|redirecting|please wait|(?:please )?enable javascript(?: to continue)?)[.!… ]*$/i.test(visible);
}

/** Even a legible message can be a step that sets state before the
 * destination loads. Without a further request we cannot distinguish that
 * from a small, working page that also sets cookies. Never infer a block. */
export function minimalDocumentIssueV3(rows: readonly DocumentRow[], lacksContent: boolean) {
  if (!singleSmallDocumentV3(rows)) return null;
  if (lacksContent) return "minimal-document-shell";
  return (rows[0].responseHeaders?.setCookieCount ?? 0) > 0 ? "minimal-document-state" : null;
}

/** Earlier than 3.23 the browser did not check for visible content.
 * The response header count also lets us qualify 3.23 captures without
 * retaining page text or changing the original JSON. */
export function qualifyPageSubjectV3(arm: ScanArmV3, scannerVersion: string): ScanArmV3 {
  if (arm.loadOutcome !== "ok" || arm.httpStatus !== 200 || arm.probes.network.status !== "complete") return arm;
  const reason = isPreV323ScannerVersionV3(scannerVersion)
    ? singleSmallDocumentV3(arm.network) ? "minimal-document-unverified" : null
    : minimalDocumentIssueV3(arm.network, false);
  if (!reason) return arm;
  return {
    ...arm, loadOutcome: "page-unverified",
    phases: arm.phases.map(phase => phase.name === "passive-load"
      ? { ...phase, status: "partial", reason } : phase)
  };
}
