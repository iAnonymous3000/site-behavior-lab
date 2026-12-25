import { plural } from "./text-format";

export function tableCoverage(kind: "request" | "domain", shown: number, matched: number): string {
  const total = plural(matched, "matching " + kind);
  return shown < matched ? `Showing the first ${shown.toLocaleString("en-US")} of ${total}.` : `Showing ${total}.`;
}

export function listOverflowCopy(total: number, shown: number, where?: string): string | null {
  if (total <= shown) return null;
  const remaining = (total - shown).toLocaleString("en-US");
  return where
    ? `+${remaining} more in ${where}.`
    : `+${remaining} more observations not shown in this list.`;
}
