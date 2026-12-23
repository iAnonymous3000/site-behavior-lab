// A lexical match is a lead. These terms are particularly likely to be
// ordinary prose. Never treat a lone match as naming or omitting a vendor.
const common = new Set([
  "adjust", "amplitude", "attentive", "clarity", "conversant", "decibel", "drift", "epsilon", "fathom",
  "heap", "intercom", "iterable", "moat", "nextdoor", "oath", "piano", "plausible", "rubicon", "segment",
  "snap", "snowplow", "stape", "braze", "glassbox", "vk", "qq", "ias"
]);
export const ambiguous = (alias: string) => common.has(alias);
