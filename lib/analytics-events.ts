/**
 * The percent a site's own event or link name
 * gives as a scroll depth, or null. All of these must hold:
 * - it contains "scroll", case-insensitively;
 * - it also contains "depth", "tracking" or "percent", case-insensitively, or
 *   a % sign;
 * - it contains exactly one integer (one run of the digits 0 to 9), and that
 *   integer is from 0 to 100.
 *   A number embedded in a product name (such as ga4) is not a depth.
 * So "scroll_depth_20%" and "On scroll_tracking of 25" are recognized, and
 * "infinite_scroll_page_2", "scroll_section_3", "scroll_to_top" and
 * "scroll 2024" are not.
 */
export function scrollDepthPercent(name: string): number | null {
  if (!/scroll/i.test(name)) return null;
  if (!/depth|tracking|percent/i.test(name) && !name.includes("%")) return null;
  const integers = name.match(/[0-9]+/g);
  if (integers === null || integers.length !== 1) return null;
  const prefix = name.slice(0, name.indexOf(integers[0]));
  const suffix = name.slice(prefix.length + integers[0].length);
  if (/\p{L}$/u.test(prefix) && !/(?:scroll|depth|tracking|percent|of)$/i.test(prefix)) return null;
  if (/^\p{L}/u.test(suffix) && !/^(?:scroll|depth|tracking|percent)/i.test(suffix)) return null;
  const digits = integers[0].replace(/^0+(?=[0-9])/, "");
  return digits.length <= 3 && Number(digits) <= 100 ? Number(digits) : null;
}
