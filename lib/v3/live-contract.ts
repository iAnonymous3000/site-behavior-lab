import { SCANNER_V3_VERSION } from "./scanner/version";

// A scanner measurement change can preserve the wire format. A change to
// receipt fields, visit semantics or validation requires a new contract.
export const LIVE_RECEIPT_VERSION_V3 = 1;
export const LIVE_SCAN_CONTRACT_V3 = {
  receiptVersion: LIVE_RECEIPT_VERSION_V3, scannerVersion: SCANNER_V3_VERSION
} as const;
export const LIVE_CLOCK_MESSAGE =
  "Your device and the scanner show different times. Check your device’s date and time, then retry the status check. No visit started.";

export function withinDispatchWindowV3(at: number, startedMs: number, receivedMs: number) {
  return at >= startedMs - 60_000 && at <= receivedMs + 60_000;
}

export const LIVE_UPDATE_MESSAGE =
  "The scanner and this page are updating. No visit started. Refresh the page and try again shortly.";

// Only stable producers that support the receipt handshake qualify. The
// response must still match the precise version offered before admission.
export function supportsLiveReceiptV3(version: unknown): version is string {
  if (typeof version !== "string") return false;
  const match = /^sbl-v3\.([1-9]\d{0,3})\.(0|[1-9]\d{0,3})$/.exec(version);
  return Boolean(match && Number(match[1]) >= 23);
}
