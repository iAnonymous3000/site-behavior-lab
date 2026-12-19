import { isPreV323ScannerVersionV3, type ScanArmV3 } from "./schema";

type DocumentRow = {
  resourceType: string;
  status: number | null;
  encodedBytes: number;
  redirectChain: readonly string[];
};

/** A small transfer is a reason to check the rendered subject, never
 * evidence by itself that a site blocked the browser. */
export function singleSmallDocumentV3(rows: readonly DocumentRow[]): boolean {
  if (rows.length !== 1) return false;
  const [row] = rows;
  return row.resourceType === "document" && row.status === 200 && !row.redirectChain.length &&
    Number.isSafeInteger(row.encodedBytes) && row.encodedBytes > 0 && row.encodedBytes <= 2_048;
}

export function lacksPageContentV3(text: string): boolean {
  const visible = text.replace(/[\u200B-\u200F\u2060\uFEFF]/g, "").trim().replace(/\s+/g, " ");
  return !visible || /^(?:loading|redirecting|please wait|(?:please )?enable javascript(?: to continue)?)[.!… ]*$/i.test(visible);
}

/** Old captures do not retain the rendered text. A reader cannot decide
 * whether a lone small response was a working page or a challenge.
 * Keep the archived JSON intact and qualify only derived results. */
export function qualifyPageSubjectV3(arm: ScanArmV3, scannerVersion: string): ScanArmV3 {
  if (arm.loadOutcome !== "ok" || arm.httpStatus !== 200 || !isPreV323ScannerVersionV3(scannerVersion) ||
      arm.probes.network.status !== "complete" || !singleSmallDocumentV3(arm.network)) return arm;
  return {
    ...arm, loadOutcome: "page-unverified",
    phases: arm.phases.map(phase => phase.name === "passive-load"
      ? { ...phase, status: "partial", reason: "minimal-document-unverified" } : phase)
  };
}
