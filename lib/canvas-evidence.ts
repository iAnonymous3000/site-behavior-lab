export const EARLIER_CANVAS_LIMIT =
  "The earlier rule counted text cleared before the read, so a routine emoji support check could match.";

// The maxima need not come from the same canvas or the same read.
export function canvasTextCounts(characters: unknown, writes: unknown, earlier: boolean): string[] {
  const counts = [];
  if (typeof characters === "number" && Number.isSafeInteger(characters) && characters > 0) {
    const unit = earlier ? "UTF-16 unit" : "code point";
    counts.push(`up to ${characters} distinct ${unit}${characters === 1 ? "" : "s"} per canvas`);
  }
  if (typeof writes === "number" && Number.isSafeInteger(writes) && writes > 0) {
    counts.push(`up to ${writes} text draw${writes === 1 ? "" : "s"} per canvas`);
  }
  return counts;
}
