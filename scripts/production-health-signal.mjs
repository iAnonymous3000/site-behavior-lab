import { readResponseBytesWithinLimit, withHttpOperationDeadline } from "./http-response.mjs";

export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Discard late events instead of letting an old observation clear a newer
// incident. A missing ping must be visible at the independent receiver.
export function checkTime(scheduledTime, now) {
  if (!Number.isSafeInteger(scheduledTime) || scheduledTime > now || now - scheduledTime > 5 * 60_000) {
    throw new Error("Health observation outside the scheduled window");
  }
}

export async function ping(fetcher, id, suffix, body) {
  try {
    return await withHttpOperationDeadline({ label: "health signal", timeoutMs: 5_000 }, async signal => {
      const response = await fetcher(`https://hc-ping.com/${id}${suffix}`, {
        method: "POST", redirect: "manual", cache: "no-store", credentials: "omit", signal,
        headers: { "content-type": "application/json" }, body: JSON.stringify(body)
      });
      if (response.status !== 200) {
        response.body?.cancel().catch(() => {});
        return false;
      }
      // The receiver also returns HTTP 200 for unknown or rate-limited IDs.
      const bytes = await readResponseBytesWithinLimit(response, { label: "ping receipt", maxBytes: 32 });
      return bytes.length === 2 && bytes[0] === 79 && bytes[1] === 75; // "OK"
    });
  } catch {
    // A transport error can contain the secret URL. Never log or rethrow it.
    return false;
  }
}
