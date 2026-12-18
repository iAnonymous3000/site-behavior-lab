// Only unambiguous product names. Catalog aliases like "google" or "meta"
// can refer to several vendors and are unsuitable for an exact filter.
const shortNames = new Map([
  ["meta pixel", "Meta Pixel / Facebook"],
  ["google ads", "Google Ads / DoubleClick"]
]);

export function corpusVendorNamesV3(term: string): string[] {
  const name = term.trim();
  const fullName = shortNames.get(name.toLowerCase());
  // Keep literal matches for reports that already use the short name.
  return fullName ? [name, fullName] : [name];
}
