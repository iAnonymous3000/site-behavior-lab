import { randomBytes } from "node:crypto";
import { SCAN_ACCESS_TOKEN_HEADER } from "./scan-token";
import { readStream } from "./v3/online/frames";
import { ONLINE_VERSION } from "./v3/online/protocol";

// Exercise the bundled launch path. A recorded refusal is a valid capture.
// This is not a test of the destination's availability or privacy practices.
export async function assertInvestigationLauncher(baseUrl: string, token: string, request = fetch) {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(baseUrl) || !token) throw new Error("Expected an authenticated local scanner.");
  const intent = {
    version: ONLINE_VERSION, origin: "https://sitebehavior.org", authorized: true,
    requestId: randomBytes(16).toString("hex"), choices: false, markers: false, repeat: false
  } as const;
  const response = await request(baseUrl + "/api/v3/investigate", {
    method: "POST", redirect: "error", credentials: "omit", signal: AbortSignal.timeout(90_000),
    headers: { "content-type": "application/json", [SCAN_ACCESS_TOKEN_HEADER]: token },
    body: JSON.stringify(intent)
  });
  if (response.status !== 200 || !response.body ||
      response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/x-ndjson") {
    await response.body?.cancel();
    throw new Error(`No investigation stream (HTTP ${response.status}).`);
  }
  const stream = readStream(intent, () => {});
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) throw new Error("Investigation ended before the first capture.");
      stream.onChunk(value);
      if (stream.interrupted()?.evidence.discovery.length) return;
    }
  } finally {
    await reader.cancel();
  }
}
