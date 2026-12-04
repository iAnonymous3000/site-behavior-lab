/**
 * How many comparison arms one v3 scan may ask for, written once.
 *
 * Three places apply this rule: the Node route (`app/api/v3/scan/route.ts`),
 * the Cloudflare edge gate (`gateScanRequest`), and the /v3 form. The edge
 * once let a public body with more arms than Node allows through to Turnstile
 * and the quota charge, and only Node refused it, so the caller spent quota on
 * a scan that could never run. Each of them now reads the limit, the count and
 * the sentence from here. This module imports no runtime code, so it is safe
 * in the Worker bundle and in the browser.
 */

import type { ComparisonAxisV3 } from "./schema";

/** Without the operator access key. */
export const V3_PUBLIC_MAX_COMPARISONS = 2;
/** With the operator access key. */
export const V3_OPERATOR_MAX_COMPARISONS = 4;

/**
 * The axes a scan request may name. "temporal" and "custom" label stored
 * deltas and are never requested. Typed over the rest, so an axis added to the
 * schema fails to compile until it is named here or excluded above.
 */
export type RequestableComparisonAxisV3 = Exclude<ComparisonAxisV3, "temporal" | "custom">;

const V3_COMPARISON_AXES: Readonly<Record<RequestableComparisonAxisV3, true>> = {
  "shields-standard": true,
  "shields-aggressive": true,
  gpc: true,
  "consent-accept": true,
  "consent-reject": true
};

export function isV3ComparisonAxis(value: unknown): value is RequestableComparisonAxisV3 {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(V3_COMPARISON_AXES, value);
}

/**
 * The distinct valid axes a body names, in the order it names them. Unknown
 * entries and repeats are dropped, never counted: the route has always run
 * exactly these, so every limit and price is taken over this list.
 */
export function distinctV3ComparisonAxes(value: unknown): RequestableComparisonAxisV3[] {
  if (!Array.isArray(value)) return [];
  const axes: RequestableComparisonAxisV3[] = [];
  for (const item of value) {
    if (isV3ComparisonAxis(item) && !axes.includes(item)) axes.push(item);
  }
  return axes;
}

export function v3MaxComparisons(operatorAuthenticated: boolean): number {
  return operatorAuthenticated ? V3_OPERATOR_MAX_COMPARISONS : V3_PUBLIC_MAX_COMPARISONS;
}

/** The one public sentence for a body naming more comparison arms than the caller may run. */
export function tooManyV3ComparisonsMessage(maxComparisons: number): string {
  return `At most ${maxComparisons} comparison arms may be requested per scan.`;
}
