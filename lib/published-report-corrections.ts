import ledgerWire from "../public/corrections.json";
import { parseCorrectionsLedger, reportCorrections } from "./corrections-ledger-model";

// The bundled ledger passed the publication clock check at build time.
// A reader's device clock cannot invalidate it after publication.
const ledger = parseCorrectionsLedger(ledgerWire, typeof window === "undefined" ? {} : { now: Number.MAX_SAFE_INTEGER });
const ids = new Set(ledger.entries.flatMap(event => [...event.reportIds, ...(event.replacementReportIds ?? [])]));
const contexts = new Map([...ids].map(id => [id, reportCorrections(ledger, id)]));
const noCorrections = reportCorrections(ledger, "");

/** One correction lookup for browser, server, index and export consumers. */
export function publishedReportCorrections(reportId?: string | null) {
  return contexts.get(reportId ?? "") ?? noCorrections;
}

/** Stable export-time correction bytes, shared by the PDF and its evidence package. */
export function publishedReportCorrectionWire(reportId: string): string {
  return JSON.stringify(publishedReportCorrections(reportId), null, 2) + "\n";
}
