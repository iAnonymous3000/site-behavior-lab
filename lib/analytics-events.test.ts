import assert from "node:assert/strict";
import { test } from "node:test";
import { scrollDepthPercent } from "./analytics-events";
import { GA4_STANDARD_EVENT_NAMES } from "./analytics-event-vocabulary";

test("scroll depth requires a scroll marker, a depth indicator and one bounded integer", () => {
  const cases: Array<[string, number | null]> = [
    ["scroll_depth_20%", 20],
    ["ga4_scroll_depth", null],
    ["scroll_depth_v2", null],
    ["scroll_3rd_section_percent", null],
    ["scrollDepth25", 25],
    ["scroll50percent", 50],
    ["scroll_tracking_of80", 80],
    ["On scroll_tracking of 25", 25],
    ["infinite_scroll_page_2", null],
    ["scroll_section_3", null],
    ["scroll_to_top", null],
    ["scroll 2024", null],
    // "scroll", case-insensitively.
    ["SCROLL_DEPTH_40", 40],
    ["Scroll Depth 60%", 60],
    ["depth_60", null],
    // A qualifier word, or a % sign.
    ["scroll_percent_75", 75],
    ["scroll 75%", 75],
    ["scroll_75", null],
    ["scroll%", null],
    // Exactly one integer, from 0 to 100.
    ["scroll_depth_0%", 0],
    ["scroll_depth_100%", 100],
    ["scroll_depth_101%", null],
    ["scroll_depth_007%", 7],
    ["scroll_depth_0100%", 100],
    ["scroll_depth_12.5%", null],
    ["scroll_depth_25_50", null],
    ["scroll_depth", null],
    ["scroll2_depth_25", null],
    [`scroll_depth_${"9".repeat(400)}%`, null],
    ["scroll depth -5%", 5],
    ["scroll depth ２５%", null]
  ];
  for (const [name, expected] of cases) assert.equal(scrollDepthPercent(name), expected, name);
});

test("the historical GA4 reader vocabulary is lowercase and contains no duplicate", () => {
  assert.ok(GA4_STANDARD_EVENT_NAMES.length >= 80);
  assert.equal(new Set(GA4_STANDARD_EVENT_NAMES).size, GA4_STANDARD_EVENT_NAMES.length);
  for (const name of GA4_STANDARD_EVENT_NAMES) assert.match(name, /^[a-z][a-z_]*[a-z]$/, name);
  for (const name of ["page_view", "scroll", "click", "file_download", "video_start", "video_progress", "video_complete", "form_submit"]) {
    assert.ok(GA4_STANDARD_EVENT_NAMES.includes(name), name);
  }
  assert.equal(Object.isFrozen(GA4_STANDARD_EVENT_NAMES), true);
});
