import { GLOBAL_ENTITY_CATALOG_V3, entityPolicyAliasesV3 } from "../entity-catalog";
import { isTrackingServiceCategoryV3 } from "../schema";
import { list, number, object, oneOf, text } from "../journey/shape";
import { sha256BytesHex } from "../../sha256";
import { policyAlias } from "../probes/policy-probe";

export const services = [...new Set(GLOBAL_ENTITY_CATALOG_V3.filter(item =>
  isTrackingServiceCategoryV3(item.category)).map(item => item.entity))];

// A lexical match is a lead. These terms are particularly likely to be
// ordinary prose. Never treat a lone match as naming or omitting a vendor.
const common = new Set([
  "adjust", "amplitude", "attentive", "clarity", "conversant", "decibel", "drift", "epsilon", "fathom",
  "heap", "intercom", "iterable", "moat", "nextdoor", "oath", "piano", "plausible", "rubicon", "segment",
  "snap", "snowplow", "stape", "braze", "glassbox", "vk", "qq", "ias"
]);
export const ambiguous = (alias: string) => common.has(alias);
const serviceAliases = services.map(name => ({
  name, aliases: [...entityPolicyAliasesV3(name)].sort((a, b) =>
    Number(ambiguous(a)) - Number(ambiguous(b)) || b.length - a.length)
}));
const matchShape = object({
  name: oneOf(...services), alias: oneOf(...new Set(serviceAliases.flatMap(s => s.aliases))),
  block: number(1, 120065), sha256: text(/^[a-f0-9]{64}$/)
});
export const nameList = list(matchShape, services.length);
type NameMatch = ReturnType<typeof matchShape>;

// Locate one preferred catalog token per product. Retain a block number
// and digest only. A normalized line break always ends a match.
export function noticeNames(source: string): NameMatch[] {
  const normalized = source.toLowerCase();
  const blocks = source.split("\n");
  const digests = new Map<number, string>();
  const result: NameMatch[] = [];
  for (const { name, aliases } of serviceAliases) {
    for (const alias of aliases) {
      const offset = policyAlias(normalized, alias);
      if (offset < 0) continue;
      const block = normalized.slice(0, offset).split("\n").length;
      let sha256 = digests.get(block);
      if (!sha256) {
        sha256 = sha256BytesHex(new TextEncoder().encode(blocks[block - 1]));
        digests.set(block, sha256);
      }
      result.push({ name, alias, block, sha256 });
      break;
    }
  }
  return result;
}
