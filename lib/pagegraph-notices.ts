// Fixed public messages never quote values from an uploaded capture.
export const PAGEGRAPH_FRAME_SCOPE =
  "Only the root PageGraph was imported. The capture contains frame markers. Requests inside embedded pages may be missing, including those recorded in separate frame graphs.";
export const PAGEGRAPH_LOCAL_URLS =
  "Local data, blob or about URLs were excluded from web request counts.";
export const PAGEGRAPH_BLOCKED =
  "The graph records resource blocking although the sidecar declares Shields off. This import cannot identify the blocking mechanism.";
export const PAGEGRAPH_NO_ADDRESS =
  "No recorded request actor could be resolved to a web address. A graph may identify a parser, element or script without supplying its address.";
export const PAGEGRAPH_DELIVERY =
  "This root graph import records request starts. The report does not carry individual completion or error outcomes, HTTP methods or response codes.";
