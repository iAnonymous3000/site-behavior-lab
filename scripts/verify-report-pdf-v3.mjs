import { REPORT_PDF_MAX_BYTES } from "../lib/report-pdf-limits.ts";
import { pdfPageCount, pdfText } from "./pdf-text-lib.mjs";

/** Check a Chromium v3 export in memory. Never include report contents in diagnostics. */
export function assertReportPdfV3(bytes, report) {
  if (!(bytes instanceof Uint8Array) || bytes.length > REPORT_PDF_MAX_BYTES ||
      !report?.canonicalDomain || !report.reportId) {
    throw new Error("Missing report identity or invalid PDF size.");
  }
  const pdf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const trailer = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(pdf.subarray(-1024).toString("latin1"));
  const start = Number(trailer?.[1]);
  if (!/^%PDF-\d\.\d/.test(pdf.toString("latin1", 0, 8)) || !Number.isSafeInteger(start) ||
      start < 8 || start >= pdf.length || pdf.toString("latin1", start, start + 4) !== "xref") {
    throw new Error("Invalid or truncated PDF.");
  }
  const pages = pdfPageCount(pdf);
  const text = pdfText(pdf).replace(/\s+/g, "");
  const header = `${report.canonicalDomain}:Privacy&BehaviorEvidenceReportID:${report.reportId}`;
  if (!Number.isSafeInteger(pages) || pages < 1 || !text.startsWith(header) ||
      /^[0-9a-f]/i.test(text.slice(header.length, header.length + 1))) {
    throw new Error("PDF did not identify the requested report.");
  }
  return pages;
}
