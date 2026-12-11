/** Historical scan request values shared by the client, parser and admission cost calculation. */
export const SCROLL_CHECK_REQUEST_VALUE = "scroll";

/** The durable job format has no field for an after-scrolling check. */
export const SCROLL_CHECK_DURABLE_REFUSAL =
  "This deployment queues scans, and an after-scrolling check cannot run from the queue.";
