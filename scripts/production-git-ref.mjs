// Independent of the REST quota, but still served by GitHub. Read only
// the public Git advertisement. Never request objects or follow redirects.
import { readResponseBytesWithinLimit, withHttpOperationDeadline } from "./http-response.mjs";

const mediaType = "application/x-git-upload-pack-advertisement";

// Git smart HTTP v0, restricted to the form served by this repository.
// Packet lengths include the four hex digits and count bytes, not characters.
// https://git-scm.com/docs/gitprotocol-http#_smart_clients
function productionCommit(bytes) {
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let offset = 0;
  function packet() {
    const header = decoder.decode(bytes.subarray(offset, offset + 4));
    if (!/^[0-9a-f]{4}$/.test(header)) throw new Error();
    const size = Number.parseInt(header, 16);
    const start = offset + 4;
    offset += size || 4;
    if (!size) return null;
    if (size < 5 || size > 65520 || offset > bytes.length) throw new Error();
    return decoder.decode(bytes.subarray(start, offset)).replace(/\n$/, "");
  }
  if (packet() !== "# service=git-upload-pack" || packet() !== null) throw new Error();
  const head = packet();
  if (!head || !/^[0-9a-f]{40} HEAD\0[ -~]+$/.test(head)) throw new Error();
  const formats = head.split("\0")[1].split(" ").filter(c => c.startsWith("object-format="));
  if (formats.length !== 1 || formats[0] !== "object-format=sha1") throw new Error();
  let commit = null;
  for (;;) {
    const ref = packet();
    if (ref === null) break;
    if (!/^[0-9a-f]{40} refs\/[^\x00-\x20\x7f]+$/.test(ref)) throw new Error();
    if (ref.slice(41) !== "refs/heads/production") continue;
    if (commit || ref.startsWith("0".repeat(40))) throw new Error();
    commit = ref.slice(0, 40);
  }
  if (offset !== bytes.length) throw new Error();
  return commit;
}

export async function readProductionGitRef({ repository, fetcher, clock, timeoutMs }) {
  const url = "https://github.com/" + repository + ".git/info/refs?service=git-upload-pack";
  try {
    return await withHttpOperationDeadline({ label: "production Git ref", timeoutMs }, async signal => {
      const response = await fetcher(url, {
        method: "GET", credentials: "omit", redirect: "manual", cache: "no-store", signal,
        headers: { accept: mediaType, "user-agent": "Site-Behavior-Lab-Observer" }
      });
      const headers = response.headers;
      const date = headers.get("date");
      const issued = Date.parse(date);
      if (response.status !== 200 || headers.get("content-type") !== mediaType ||
          !Number.isFinite(issued) || new Date(issued).toUTCString() !== date ||
          Math.abs(clock() - issued) > 60_000 || (headers.get("age") ?? "0") !== "0") {
        response.body?.cancel().catch(() => {});
        return { status: "unverified", reason: "unusable-response" };
      }
      const bytes = await readResponseBytesWithinLimit(response, { label: "public Git refs", maxBytes: 256 * 1024 });
      const commit = productionCommit(bytes);
      return commit ? { status: "ok", commit } : { status: "failed", reason: "missing-production-ref" };
    });
  } catch (error) {
    // Never include response text, other branches, URLs or transport errors.
    return { status: "unverified", reason: error?.name === "TimeoutError" ? "timeout" : "unreadable" };
  }
}
