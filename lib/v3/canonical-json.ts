/**
 * V3 evidence bytes use JSON.stringify on recursively sorted objects.
 * Array-index property names therefore come first in numeric order,
 * then the remaining names in UTF-16 code-unit order. Do not normalize
 * strings or reorder arrays. See the vector in docs/private-evidence.md.
 */
export function canonicalJsonV3(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (typeof value === "number" && !Number.isFinite(value)) throw new TypeError("Expected a finite JSON number");
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const sorted: Record<string, unknown> = Object.create(null);
    for (const [k, v] of entries) sorted[k] = sortKeys(v);
    return sorted;
  }
  return value;
}
