/** Local collection only. A short model answer sits inside a larger JSON
 * envelope. Bound that envelope, including the local model catalogue. */
import { readResponseJsonWithinLimit, withHttpOperationDeadline } from "./http-response.mjs";

export function localModel(timeoutMs) {
  return async (endpoint, query) => {
    if (!["version", "tags", "chat"].includes(endpoint) || (endpoint === "chat") !== (query !== undefined)) {
      throw new TypeError("Unexpected local model operation.");
    }
    const label = "Local model " + endpoint;
    return withHttpOperationDeadline({ timeoutMs, label }, async signal => {
      const response = await fetch("http://127.0.0.1:41927/api/" + endpoint, {
        redirect: "error", signal, ...(query !== undefined && {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(query)
        })
      });
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        throw new Error(label + " returned HTTP " + response.status);
      }
      return readResponseJsonWithinLimit(response, { maxBytes: 256 * 1024, label });
    });
  };
}
