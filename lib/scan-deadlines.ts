// Admission and measurement budgets for the Node research scanner.
/** The longest a request waits for one of the scan slots (lib/scan-limits.ts). */
export const QUEUE_TIMEOUT_MS = 15_000;

/** One visit's whole budget, the scanner's browser setup included (lib/scanner.ts). */
export const MAX_SCAN_DURATION_MS = 45_000;
