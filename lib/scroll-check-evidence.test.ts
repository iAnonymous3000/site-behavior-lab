import assert from "node:assert/strict";
import { test } from "node:test";
import legacy from "./__fixtures__/legacy-visit-checks.json";
import { SCROLL_DEPTH_EVENT } from "./analytics-event-vocabulary";
import {
  isScrollCheckEvidence, MAX_SCROLL_CHECK_EVENT_BEACONS, type ScrollCheckEventDestination,
  type ScrollCheckEvidence, type ScrollCheckWindowEvents
} from "./scroll-check-evidence";

type Mutation = [string, (evidence: Record<string, any>) => unknown];

test("the reader accepts historical output and refuses malformed evidence", () => {
  const evidence = legacy.sample;
  assert.equal(isScrollCheckEvidence(evidence), true);
  const mutations: Mutation[] = [
    ["an extra key", (value) => ({ ...value, urls: [] })],
    ["a missing key", ({ addressChanged: _dropped, ...rest }) => rest],
    ["an unknown outcome", (value) => ({ ...value, outcome: "scrolled" })],
    ["nine screens", (value) => ({ ...value, screens: 9 })],
    ["a fractional screen count", (value) => ({ ...value, screens: 2.5 })],
    ["a string address change", (value) => ({ ...value, addressChanged: "no" })],
    ["an unknown reason", (value) => ({ ...value, incomplete: ["slow"] })],
    ["a repeated reason", (value) => ({ ...value, incomplete: ["refused", "refused"] })],
    ["reasons out of order", (value) => ({ ...value, incomplete: ["refused", "visit-budget"] })],
    ["a window with an extra key", (value) => ({ ...value, control: { ...value.control, timings: [1] } })],
    ["a window without its count", (value) => ({ ...value, control: { ...value.control, hostCount: undefined } })],
    ["a scroll window without its known-host count", (value) => {
      const { knownHostRequests: _dropped, ...scroll } = value.scroll;
      return { ...value, scroll };
    }],
    ["a control window carrying a known-host count", (value) => ({ ...value, control: { ...value.control, knownHostRequests: 0 } })],
    ["a host count the list does not match", (value) => ({ ...value, scroll: { ...value.scroll, hostCount: 4 } })],
    ["a site count the list does not match", (value) => ({ ...value, scroll: { ...value.scroll, siteCount: 3 } })],
    ["fewer requests than first contacts", (value) => ({ ...value, scroll: { ...value.scroll, requests: 2, knownHostRequests: 0 } })],
    ["more known-host requests than requests leave room for", (value) => ({ ...value, scroll: { ...value.scroll, knownHostRequests: 2 } })],
    ["a raw URL for a host", (value) => ({ ...value, control: { ...value.control, hosts: [{ site: "timer.org", hosts: ["https://pixel.timer.org/p"] }] } })],
    ["an IP literal", (value) => ({ ...value, control: { ...value.control, hosts: [{ site: "203.0.113.9", hosts: ["203.0.113.9"] }] } })],
    ["a host outside its site", (value) => ({ ...value, control: { ...value.control, hosts: [{ site: "timer.org", hosts: ["pixel.other.org"] }] } })],
    ["hosts out of name order", (value) => ({
      ...value,
      scroll: { ...value.scroll, hosts: [{ site: "video.net", hosts: ["img.video.net", "cdn.video.net"] }, value.scroll.hosts[1]] }
    })],
    ["a smaller site first", (value) => ({ ...value, scroll: { ...value.scroll, hosts: [value.scroll.hosts[1], value.scroll.hosts[0]] } })],
    ["a site listed twice", (value) => ({
      ...value,
      scroll: { ...value.scroll, hosts: [value.scroll.hosts[0], { site: "video.net", hosts: ["{label}.video.net"] }] }
    })],
    ["an empty site", (value) => ({ ...value, scroll: { ...value.scroll, hosts: [value.scroll.hosts[0], { site: "other.org", hosts: [] }] } })],
    ["a scroll window with no screens", (value) => ({ ...value, screens: 0 })],
    ["a scroll window after no window without input", (value) => ({ ...value, control: null })],
    ["a not-run check with windows", (value) => ({ ...value, outcome: "not-run" })],
    ["a depth limit short of eight screens", (value) => ({ ...value, outcome: "depth-limit" })],
    ["nothing to scroll with a scroll window", (value) => ({ ...value, outcome: "nothing-to-scroll" })],
    ["an end reached with no scroll window", (value) => ({ ...value, scroll: null })],
    ["an address changed with no screen", (value) => ({ ...value, screens: 0, scroll: null, outcome: "locked", addressChanged: true })],
    ["a null", () => null],
    ["an array", () => []]
  ];
  for (const [name, mutate] of mutations) {
    const mutated = mutate(structuredClone(evidence) as Record<string, any>);
    assert.equal(isScrollCheckEvidence(mutated), false, `the validator accepted ${name}`);
  }
});

test("every outcome the check can end on has a shape the validator takes", () => {
  const empty = { hosts: [], hostCount: 0, siteCount: 0, requests: 0 };
  const accepted: ScrollCheckEvidence[] = [
    { outcome: "not-run", screens: 0, control: null, scroll: null, incomplete: [], addressChanged: false },
    { outcome: "nothing-to-scroll", screens: 0, control: empty, scroll: null, incomplete: [], addressChanged: false },
    { outcome: "locked", screens: 0, control: empty, scroll: null, incomplete: [], addressChanged: false },
    { outcome: "locked", screens: 2, control: empty, scroll: { ...empty, knownHostRequests: 0 }, incomplete: [], addressChanged: true },
    { outcome: "did-not-move", screens: 0, control: empty, scroll: null, incomplete: ["visit-budget"], addressChanged: false },
    { outcome: "depth-limit", screens: 8, control: empty, scroll: { ...empty, knownHostRequests: 0 }, incomplete: [], addressChanged: false },
    { outcome: "left-site", screens: 3, control: empty, scroll: null, incomplete: [], addressChanged: false },
    { outcome: "cut-short", screens: 0, control: null, scroll: null, incomplete: [], addressChanged: false }
  ];
  for (const evidence of accepted) assert.equal(isScrollCheckEvidence(evidence), true, JSON.stringify(evidence));
  // A locked page reported with screens has its scroll window; one without has none.
  assert.equal(isScrollCheckEvidence({ ...accepted[3], scroll: null }), false);
  assert.equal(isScrollCheckEvidence({ ...accepted[2], screens: 1 }), false);
});

test("a cut list of more than twenty hosts names twenty and keeps the full counts", () => {
  const evidence = legacy.cut as ScrollCheckEvidence;
  assert.equal(evidence.scroll?.hostCount, 25);
  assert.equal(evidence.scroll?.siteCount, 25);
  assert.equal(evidence.scroll?.hosts.length, 20);
  assert.equal(isScrollCheckEvidence(evidence), true);
  // Naming twenty-one is refused, and so is naming nineteen.
  const scroll = evidence.scroll as NonNullable<ScrollCheckEvidence["scroll"]>;
  assert.equal(isScrollCheckEvidence({ ...evidence, scroll: { ...scroll, hosts: [...scroll.hosts, { site: "zz.net", hosts: ["cdn.zz.net"] }] } }), false);
  assert.equal(isScrollCheckEvidence({ ...evidence, scroll: { ...scroll, hosts: scroll.hosts.slice(1) } }), false);
});

test("the reader checks unanswered counts on both windows", () => {
  const evidence = legacy.answers as ScrollCheckEvidence;
  assert.equal(evidence.control?.unanswered, 1);
  assert.equal(evidence.scroll?.unanswered, 1);
  const without = (value: ScrollCheckEvidence): ScrollCheckEvidence => {
    const strip = <T extends { unanswered?: number }>(window: T | null): T | null => {
      if (window === null) return null;
      const { unanswered: _unanswered, ...rest } = window;
      return rest as T;
    };
    return { ...value, control: strip(value.control), scroll: strip(value.scroll) };
  };
  assert.equal(isScrollCheckEvidence(without(evidence)), true, "the shape before answers no longer validates");
  for (const part of ["control", "scroll"] as const) {
    for (const bad of [0, -1, 1.5, "1", null, Number.MAX_SAFE_INTEGER + 1]) {
      const window = evidence[part];
      assert.ok(window);
      const changed = { ...evidence, [part]: { ...window, unanswered: bad } };
      assert.equal(isScrollCheckEvidence(changed), false, `${part}.unanswered ${String(bad)} was taken`);
    }
    const window = evidence[part];
    assert.ok(window);
    assert.equal(isScrollCheckEvidence({ ...evidence, [part]: { ...window, unanswered: 7 } }), true, `${part}.unanswered 7 was refused`);
  }
});

test("the reader refuses malformed historical analytics events", () => {
  const evidence = legacy.events as ScrollCheckEvidence;
  const depth = (percent: number) => ({ name: SCROLL_DEPTH_EVENT, percent, count: 1 });
  assert.equal(isScrollCheckEvidence(evidence), true);
  type Mutation = [string, (events: Record<string, any>) => unknown];
  const scrollDestination = (events: Record<string, any>, index: number, change: (destination: Record<string, any>) => unknown) => ({
    ...events,
    scroll: {
      ...events.scroll,
      destinations: events.scroll.destinations.map((destination: Record<string, any>, position: number) => (position === index ? change(destination) : destination))
    }
  });
  const ownEvents = (events: Record<string, any>, change: (lines: Array<Record<string, any>>) => unknown) =>
    scrollDestination(events, 0, (destination) => ({ ...destination, events: change(destination.events) }));
  const mutations: Mutation[] = [
    ["events that are not an object", () => []],
    ["events present but undefined", () => undefined],
    ["an extra key", (events) => ({ ...events, before: null })],
    ["a missing window", ({ control: _dropped, ...rest }) => rest],
    ["a part for a window that did not run", (events) => events],
    ["no part for a window that ran", (events) => ({ ...events, control: null })],
    ["a window with an extra key", (events) => ({ ...events, scroll: { ...events.scroll, urls: [] } })],
    ["a window without its count", (events) => ({ ...events, scroll: { ...events.scroll, notDecoded: undefined } })],
    ["more than 200 beacons", (events) => ({ ...events, scroll: { ...events.scroll, beacons: MAX_SCROLL_CHECK_EVENT_BEACONS + 1 } })],
    ["fewer beacons than its destinations received", (events) => ({ ...events, scroll: { ...events.scroll, beacons: 3 } })],
    ["more requests not read than beacons, short of the bound", (events) => ({ ...events, scroll: { ...events.scroll, notDecoded: 5 } })],
    ["a fractional count", (events) => ({ ...events, scroll: { ...events.scroll, notDecoded: 0.5 } })],
    ["destinations out of order", (events) => ({ ...events, scroll: { ...events.scroll, destinations: [...events.scroll.destinations].reverse() } })],
    ["a destination listed twice", (events) => ({ ...events, scroll: { ...events.scroll, beacons: 6, destinations: [events.scroll.destinations[0], events.scroll.destinations[0]] } })],
    ["eleven destinations", (events) => ({
      ...events,
      scroll: {
        ...events.scroll,
        beacons: 200,
        destinations: Array.from({ length: 11 }, (_value, index) => ({ format: "GA4", host: `c${String(index).padStart(2, "0")}.tally.net`, ownSite: false, beacons: 1, events: [{ name: "page_view", percent: null, count: 1 }], customEvents: 0 }))
      }
    })],
    ["an unknown format", (events) => scrollDestination(events, 1, (destination) => ({ ...destination, format: "Segment" }))],
    ["a raw URL for a host", (events) => scrollDestination(events, 1, (destination) => ({ ...destination, host: "http://metrics.adobeprobe.net/b/ss/x" }))],
    ["an IP literal for a host", (events) => scrollDestination(events, 1, (destination) => ({ ...destination, host: "203.0.113.9" }))],
    ["a string own-site flag", (events) => scrollDestination(events, 0, (destination) => ({ ...destination, ownSite: "yes" }))],
    ["a destination with an extra key", (events) => scrollDestination(events, 0, (destination) => ({ ...destination, path: "/g/collect" }))],
    ["a destination of no beacons", (events) => scrollDestination(events, 1, (destination) => ({ ...destination, beacons: 0 }))],
    ["a destination of no events", (events) => scrollDestination(events, 1, (destination) => ({ ...destination, events: [] }))],
    ["more Adobe events than beacons", (events) => scrollDestination(events, 1, (destination) => ({ ...destination, customEvents: 1 }))],
    ["a site's own event name", (events) => ownEvents(events, (lines) => [...lines.slice(0, 4), { name: "video_player_load", percent: null, count: 1 }])],
    ["a GA4 name on an Adobe destination", (events) => scrollDestination(events, 1, (destination) => ({ ...destination, events: [{ name: "page_view", percent: null, count: 1 }, destination.events[1]] }))],
    ["an Adobe link type on a GA4 destination", (events) => ownEvents(events, (lines) => [{ name: "download link", percent: null, count: 1 }, ...lines.slice(1)])],
    ["the custom label as a name", (events) => ownEvents(events, (lines) => [{ name: "custom event", percent: null, count: 1 }, ...lines.slice(1)])],
    ["a scroll depth with no percent", (events) => ownEvents(events, (lines) => [...lines.slice(0, 2), { name: SCROLL_DEPTH_EVENT, percent: null, count: 1 }, ...lines.slice(3)])],
    ["a scroll depth past 100%", (events) => ownEvents(events, (lines) => [...lines.slice(0, 4), { name: SCROLL_DEPTH_EVENT, percent: 101, count: 1 }])],
    ["a fractional percent", (events) => ownEvents(events, (lines) => [lines[0], { name: "scroll", percent: 90.5, count: 1 }, ...lines.slice(2)])],
    ["a percent on another standard event", (events) => ownEvents(events, (lines) => [{ name: "page_view", percent: 50, count: 1 }, ...lines.slice(1)])],
    ["a percent on an Adobe link type", (events) => scrollDestination(events, 1, (destination) => ({ ...destination, beacons: 3, events: [{ name: "page view", percent: 10, count: 1 }, ...destination.events] }))],
    ["an event line of no count", (events) => ownEvents(events, (lines) => [{ ...lines[0], count: 0 }, ...lines.slice(1)])],
    ["an event line with an extra key", (events) => ownEvents(events, (lines) => [{ ...lines[0], value: "x" }, ...lines.slice(1)])],
    ["event lines out of order", (events) => ownEvents(events, (lines) => [...lines].reverse())],
    ["an event line listed twice", (events) => ownEvents(events, (lines) => [lines[0], ...lines])],
    ["twenty-one event lines", (events) => ownEvents(events, () => Array.from({ length: 21 }, (_value, index) => ({ name: SCROLL_DEPTH_EVENT, percent: index, count: 1 })))],
    ["a negative custom count", (events) => scrollDestination(events, 0, (destination) => ({ ...destination, customEvents: -1 }))],
    ["nothing to show", () => ({ control: { beacons: 0, destinations: [], notDecoded: 0 }, scroll: { beacons: 0, destinations: [], notDecoded: 0 } })]
  ];
  for (const [name, mutate] of mutations) {
    const events = structuredClone(evidence.events) as Record<string, any>;
    const changed = name === "a part for a window that did not run" ? { ...evidence, scroll: null, screens: 0, outcome: "locked", addressChanged: false } : { ...evidence, events: mutate(events) };
    assert.equal(isScrollCheckEvidence(changed), false, `the validator accepted ${name}`);
  }
  // The destination's own order rule: most events first, then most beacons,
  // GA4 before Adobe, by host, the site's own first.
  const destinations = (evidence.events?.scroll?.destinations ?? []) as ScrollCheckEventDestination[];
  assert.deepEqual(destinations.map((destination) => destination.format), ["GA4", "Adobe Analytics"]);
  const swapped = structuredClone(evidence) as ScrollCheckEvidence;
  const adobe = swapped.events?.scroll?.destinations[1] as ScrollCheckEventDestination;
  adobe.events = [depth(5), depth(10), depth(15), depth(20), depth(25), depth(30), depth(35), depth(40)];
  adobe.beacons = 8;
  (swapped.events?.scroll as ScrollCheckWindowEvents).beacons = 10;
  assert.equal(isScrollCheckEvidence(swapped), false, "a destination with more events listed after one with fewer");
});

test("the reader validates labels with and without filter coverage", () => {
  const evidence = legacy.labels as ScrollCheckEvidence;
  assert.equal(isScrollCheckEvidence(evidence), true);
  const scroll = evidence.scroll;
  const control = evidence.control;
  const events = evidence.events;
  assert.ok(scroll && control && events?.scroll);
  const listed = scroll.hosts.flatMap((group) => group.hosts);
  // The page lists, in order, metrics.adobeprobe.net (matched), api.echo.net, cdn.foxtrot.net (not compared) and cdn.quiet.net.
  assert.deepEqual(listed, ["metrics.adobeprobe.net", "api.echo.net", "cdn.foxtrot.net", "cdn.quiet.net"]);
  const destinations = events.scroll.destinations;
  const withScroll = (change: Record<string, unknown>) => ({ ...evidence, scroll: { ...scroll, ...change } });
  const withoutKey = <T extends object>(value: T, key: string) => Object.fromEntries(Object.entries(value).filter(([name]) => name !== key));
  const changes: Array<[string, unknown]> = [
    ["an unknown filterLists", { ...evidence, filterLists: "partial" }],
    ["arrays beside unavailable", { ...evidence, filterLists: "unavailable" }],
    ["arrays with no filterLists", withoutKey(evidence, "filterLists")],
    ["a matched host the window does not list", withScroll({ matchedHosts: ["cdn.elsewhere.net"] })],
    ["matched hosts out of listed order", withScroll({ matchedHosts: ["cdn.quiet.net", "metrics.adobeprobe.net"] })],
    ["a host in both arrays", withScroll({ uncomparedHosts: ["metrics.adobeprobe.net", "cdn.foxtrot.net"] })],
    ["a host twice in one array", withScroll({ matchedHosts: ["metrics.adobeprobe.net", "metrics.adobeprobe.net"] })],
    ["a host that is not a string", withScroll({ uncomparedHosts: [7] })],
    ["the scroll window without its uncompared hosts", { ...evidence, scroll: withoutKey(scroll, "uncomparedHosts") }],
    ["the window without input without its arrays", { ...evidence, control: withoutKey(withoutKey(control, "matchedHosts"), "uncomparedHosts") }],
    [
      "a destination without its state",
      { ...evidence, events: { ...events, scroll: { ...events.scroll, destinations: [withoutKey(destinations[0], "lists"), ...destinations.slice(1)] } } }
    ],
    [
      "a destination in an unknown state",
      { ...evidence, events: { ...events, scroll: { ...events.scroll, destinations: [{ ...destinations[0], lists: "blocked" }, ...destinations.slice(1)] } } }
    ]
  ];
  // The same arrays in their right order are taken: each change above is one thing.
  assert.equal(isScrollCheckEvidence(withScroll({ matchedHosts: ["metrics.adobeprobe.net", "cdn.quiet.net"] })), true);
  for (const [name, changed] of changes) assert.equal(isScrollCheckEvidence(changed), false, `${name} was taken`);
  // Labels without the engine: no arrays and no destination states.
  const unavailable = legacy.unavailable as ScrollCheckEvidence;
  assert.equal(isScrollCheckEvidence(unavailable), true);
  assert.equal(isScrollCheckEvidence({ ...unavailable, scroll: { ...unavailable.scroll, matchedHosts: [], uncomparedHosts: [] } }), false);
  const unavailableDestinations = unavailable.events?.scroll?.destinations ?? [];
  assert.equal(
    isScrollCheckEvidence({
      ...unavailable,
      events: { ...unavailable.events, scroll: { ...unavailable.events?.scroll, destinations: unavailableDestinations.map((destination) => ({ ...destination, lists: "matched" })) } }
    }),
    false
  );
  // filterLists with nothing to label.
  const quiet = legacy.quiet as ScrollCheckEvidence;
  assert.equal(isScrollCheckEvidence({ ...quiet, filterLists: "unavailable" }), false);
  // The shape before labels, which an older container still writes, still validates beside listed hosts.
  const before = legacy.before as ScrollCheckEvidence;
  assert.ok(before.scroll && before.scroll.hostCount > 0);
  assert.equal(isScrollCheckEvidence(before), true);
});
