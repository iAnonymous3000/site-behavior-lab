// Only test well-known placeholders. The caller never needs to retain a
// field value. Hex digests are MD5, SHA-1 and SHA-256 for each of "", "null"
// and "undefined", in that order.
const EMPTY_FIELDS = new Set([
  "", "null", "undefined",
  "d41d8cd98f00b204e9800998ecf8427e",
  "da39a3ee5e6b4b0d3255bfef95601890afd80709",
  "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  "37a6259cc0c1dae299a7866489dff0bd",
  "2be88ca4242c76e8253ac62474851065032d6833",
  "74234e98afe7498fb5daf1f36ac2d78acc339464f950703b8c019892f982b90b",
  "5e543256c480ac577d30f76f9120eb74",
  "d5d4cd07616a542891b7ec2d0257b3a24b69856e",
  "eb045d78d273107348b0300c01d29b7552d622abbc6faf81b3ec55359aa9950c"
]);

export function populatedIdentifierField(value: unknown): boolean {
  return typeof value === "string" && !EMPTY_FIELDS.has(value.trim().toLowerCase());
}
