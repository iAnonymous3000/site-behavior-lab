import assert from "node:assert/strict";
import test from "node:test";
import {
  buildDeveloperRuleBreakdownV3,
  buildInitiatorCausalityTreeV3,
  buildPhaseTimelineV3,
  getCatalogDirectoryV3,
  PARSER_INITIATOR_KEY_V3,
  rootInitiatorDomainV3,
  UNKNOWN_INITIATOR_KEY_V3
} from "./v3/dev-mode";
import type { ScanArmV3 } from "./v3/schema";
import { makeSyntheticArmV3 } from "./v3-test-fixtures";

function makeSampleArm(): ScanArmV3 {
  return {
    armId: "baseline",
    label: "Baseline visit",
    conditions: {
      device: "desktop",
      gpcEnabled: false,
      shieldsMode: "off",
      consentMode: "observe",
      scrollCheck: true,
      activeInputProbe: true,
      policyCheck: true
    },
    finalUrl: "https://publisher.example/",
    httpStatus: 200,
    loadOutcome: "ok",
    durationMs: 3200,
    phases: [
      { name: "passive-load", startedAtMs: 0, endedAtMs: 1500, status: "completed" },
      { name: "scroll-interaction", startedAtMs: 1500, endedAtMs: 2500, status: "completed" },
      { name: "active-input", startedAtMs: 2500, endedAtMs: 3200, status: "completed" }
    ],
    probes: {
      network: { status: "complete" },
      websockets: { status: "complete" },
      serviceWorkers: { status: "complete" },
      cookies: { status: "complete" },
      storage: { status: "complete" },
      beacons: { status: "complete" },
      cname: { status: "complete" },
      fingerprinting: { status: "complete" },
      keystrokes: { status: "complete" },
      consent: { status: "complete" },
      policy: { status: "complete" }
    },
    network: [
      {
        id: 1,
        url: "https://publisher.example/",
        domain: "publisher.example",
        registrableDomain: "publisher.example",
        thirdParty: false,
        method: "GET",
        resourceType: "document",
        status: 200,
        protocol: "h2",
        encodedBytes: 4096,
        durationMs: 40,
        redirectChain: [],
        requestHeaders: {},
        responseHeaders: {},
        phase: "passive-load",
        startedAtMs: 0,
        initiator: { type: "parser" },
        shields: {
          matched: false,
          shouldBlockStandard: false,
          shouldBlockAggressive: false,
          blocked: false,
          rule: null,
          list: null,
          exception: null,
          redirect: null,
          rewrittenUrl: null,
          important: false
        },
        entity: null
      },
      {
        id: 2,
        url: "https://www.google-analytics.com/g/collect",
        domain: "www.google-analytics.com",
        registrableDomain: "google-analytics.com",
        thirdParty: true,
        method: "POST",
        resourceType: "fetch",
        status: 204,
        protocol: "h2",
        encodedBytes: 0,
        durationMs: 25,
        redirectChain: [],
        requestHeaders: {},
        responseHeaders: {},
        phase: "passive-load",
        startedAtMs: 400,
        initiator: {
          type: "script",
          scriptUrl: "https://www.googletagmanager.com/gtm.js",
          scriptDomain: "www.googletagmanager.com",
          callStack: [
            {
              url: "https://www.googletagmanager.com/gtm.js",
              domain: "www.googletagmanager.com",
              line: 42,
              column: 10
            },
            {
              url: "https://publisher.example/assets/boot.js",
              domain: "publisher.example",
              line: 12,
              column: 4
            }
          ]
        },
        shields: {
          matched: true,
          shouldBlockStandard: true,
          shouldBlockAggressive: true,
          blocked: false,
          rule: "||google-analytics.com/g/collect$third-party",
          list: "EasyPrivacy",
          exception: null,
          redirect: null,
          rewrittenUrl: null,
          important: false
        },
        entity: {
          entity: "Google Analytics",
          parentOrg: "Alphabet",
          category: "analytics",
          region: "US",
          confidence: "curated",
          matchedDomain: "google-analytics.com"
        }
      },
      {
        id: 3,
        url: "https://connect.facebook.net/en_US/fbevents.js",
        domain: "connect.facebook.net",
        registrableDomain: "facebook.net",
        thirdParty: true,
        method: "GET",
        resourceType: "script",
        status: 200,
        protocol: "h2",
        encodedBytes: 12000,
        durationMs: 55,
        redirectChain: [],
        requestHeaders: {},
        responseHeaders: {},
        phase: "scroll-interaction",
        startedAtMs: 1700,
        initiator: {
          type: "script",
          scriptUrl: "https://publisher.example/assets/boot.js",
          scriptDomain: "publisher.example"
        },
        shields: {
          matched: true,
          shouldBlockStandard: true,
          shouldBlockAggressive: true,
          blocked: false,
          rule: "||connect.facebook.net/en_US/fbevents.js",
          list: "EasyPrivacy",
          exception: null,
          redirect: "noopjs",
          rewrittenUrl: null,
          important: false
        },
        entity: {
          entity: "Meta Pixel",
          parentOrg: "Meta",
          category: "advertising",
          region: "US",
          confidence: "curated",
          matchedDomain: "facebook.net"
        }
      }
    ],
    websockets: [],
    serviceWorkers: [],
    cookies: [],
    storage: [],
    beacons: [
      {
        platform: "Google Analytics 4",
        product: "GA4",
        format: "ga4",
        endpointHost: "www.google-analytics.com",
        firstPartyEndpoint: false,
        serverSideTagging: false,
        phases: ["passive-load"],
        events: ["page_view"],
        scrollDepths: [],
        consentModeSignals: [],
        identifierCategories: [],
        requests: 1,
        complete: true
      }
    ],
    cnameCloaks: [],
    fingerprinting: [],
    keystrokes: { fieldsTyped: 0, iframeFieldsTyped: 0, shadowDomFieldsTyped: 0, fieldTypes: [], leaks: [] },
    consent: {
      mode: "observe",
      banner: {
        detected: false,
        cmp: null,
        hasFirstLayerAccept: false,
        hasFirstLayerReject: false,
        hasSettingsEntry: false
      },
      interaction: { attempted: false, clicked: false, layer: null },
      verification: {
        tcf: { present: false, gdprApplies: null, eventStatus: null, state: "unavailable" },
        gpp: { present: false, applicableSections: [], state: "unavailable" },
        usp: { present: false, optOutSale: null },
        googleConsentMode: [],
        cmpCookies: [],
        consistency: "unavailable"
      }
    },
    policy: null,
    summary: {
      totalRequests: 3,
      thirdPartyRequests: 2,
      thirdPartyDomains: 2,
      trackingRequests: 2,
      shieldsMatchedRequests: 2,
      shieldsBlockedStandard: 2,
      shieldsBlockedAggressive: 2,
      distinctEntities: 2,
      distinctParentOrgs: 2,
      cookiesTotal: 0,
      thirdPartyCookies: 0,
      longLivedCookies: 0,
      partitionedCookies: 0,
      storageKeysTotal: 0,
      websocketsTotal: 0,
      serviceWorkersTotal: 0,
      beaconPlatforms: 1,
      serverSideTaggingEndpoints: 0,
      cnameCloaksCount: 0,
      fingerprintKindsCount: 0,
      keystrokeLeaksCount: 0,
      topEntities: []
    }
  };
}

test("buildInitiatorCausalityTreeV3 attributes downstream trackers to their originating first-party script", () => {
  const tree = buildInitiatorCausalityTreeV3(makeSampleArm());
  assert.equal(tree.length, 1);
  assert.equal(tree[0].scriptDomain, "publisher.example");
  assert.equal(tree[0].isFirstPartyScript, true);
  assert.equal(tree[0].line, 12);
  assert.equal(tree[0].totalRequests, 2);
  assert.equal(tree[0].distinctEntities, 2);
  assert.deepEqual(
    tree[0].entities.map((e) => e.entity),
    ["Google Analytics", "Meta Pixel"]
  );
});

test("script cards distinguish files under the same long path and ignore query strings and fragments", () => {
  const arm = makeSampleArm();
  const directory = "https://publisher.example/assets/releases/2026-12-12/production/chunks/";
  const hit = arm.network[2];
  const { initiator } = hit;
  assert.ok(initiator);
  arm.network = ["app.js?v=1", "cart.js", "app.js#section"].map((file, index) => ({
    ...hit,
    id: index + 1,
    initiator: { ...initiator, scriptUrl: directory + file }
  }));

  const roots = buildInitiatorCausalityTreeV3(arm);
  assert.deepEqual(roots.map((root) => root.requestIndexes), [[0, 2], [1]]);
  assert.match(roots[0].label, /app\.js$/);
  assert.match(roots[1].label, /cart\.js$/);
});

test("buildInitiatorCausalityTreeV3 shows delivered requests only and carries no per-entity blocked count", () => {
  const arm = makeSampleArm();
  const without = buildInitiatorCausalityTreeV3(arm);
  const thirdParty = arm.network.find((r) => r.thirdParty && !r.shields.blocked);
  assert.ok(thirdParty);
  arm.network.push({
    ...structuredClone(thirdParty),
    id: 900,
    url: `${thirdParty.url}?blocked=1`,
    shields: { ...thirdParty.shields, matched: true, blocked: true }
  });
  const withBlocked = buildInitiatorCausalityTreeV3(arm);
  // A blocked request was never sent, so the tree is the same without it.
  assert.deepEqual(withBlocked, without);
  for (const root of withBlocked) {
    for (const entity of root.entities) {
      assert.deepEqual(Object.keys(entity).sort(), ["attributed", "category", "domains", "entity", "parentOrg", "requests", "trackingRequests"]);
    }
  }
});

// A page on www.publisher.example whose first-party row has the registrable
// domain publisher.example. Request 2 is started by a script on the sibling
// host static.publisher.example; request 3 by a script on a lookalike host.
function makeWwwArm(lookalike: string): ScanArmV3 {
  const arm = makeSampleArm();
  arm.finalUrl = "https://www.publisher.example/";
  const doc = arm.network[0];
  doc.url = "https://www.publisher.example/";
  doc.domain = "www.publisher.example";
  doc.registrableDomain = "publisher.example";
  const sibling = arm.network.find((r) => r.id === 2)!;
  const stack = sibling.initiator!.callStack!;
  stack[stack.length - 1] = {
    ...stack[stack.length - 1],
    url: "https://static.publisher.example/assets/boot.js",
    domain: "static.publisher.example"
  };
  const other = arm.network.find((r) => r.id === 3)!;
  other.initiator = { type: "script", scriptUrl: `https://${lookalike}/assets/boot.js`, scriptDomain: lookalike };
  return arm;
}

test("buildInitiatorCausalityTreeV3 calls a script on a sibling subdomain of the page's registrable domain first party", () => {
  const tree = buildInitiatorCausalityTreeV3(makeWwwArm("evilpublisher.example"));
  const sibling = tree.find((n) => n.scriptDomain === "static.publisher.example");
  assert.ok(sibling, "the sibling-subdomain root is in the tree");
  assert.equal(sibling.isFirstPartyScript, true);
});

test("buildInitiatorCausalityTreeV3 does not call a lookalike of the registrable domain first party", () => {
  for (const lookalike of ["evilpublisher.example", "publisher.example.evil"]) {
    const tree = buildInitiatorCausalityTreeV3(makeWwwArm(lookalike));
    const node = tree.find((n) => n.scriptDomain === lookalike);
    assert.ok(node, `${lookalike} root is in the tree`);
    assert.equal(node.isFirstPartyScript, false, lookalike);
  }
});

test("buildInitiatorCausalityTreeV3 keeps the page-host rule when the arm has no first-party row", () => {
  const arm = makeWwwArm("evilpublisher.example");
  arm.network = arm.network.filter((r) => r.thirdParty);
  const exact = arm.network.find((r) => r.id === 3)!;
  exact.initiator = { type: "script", scriptUrl: "https://www.publisher.example/a.js", scriptDomain: "www.publisher.example" };
  const tree = buildInitiatorCausalityTreeV3(arm);
  assert.equal(tree.find((n) => n.scriptDomain === "www.publisher.example")?.isFirstPartyScript, true);
  assert.equal(tree.find((n) => n.scriptDomain === "static.publisher.example")?.isFirstPartyScript, false);
});

test("buildPhaseTimelineV3 breaks down first-party, third-party, tracking, and beacon counts per phase", () => {
  const timeline = buildPhaseTimelineV3(makeSampleArm());
  assert.equal(timeline.length, 3);
  assert.equal(timeline[0].phase, "passive-load");
  assert.equal(timeline[0].totalRequests, 2);
  assert.equal(timeline[0].thirdPartyRequests, 1);
  assert.equal(timeline[0].trackingRequests, 1);
  assert.equal(timeline[0].beacons, 1);
  assert.equal(timeline[1].phase, "scroll-interaction");
  assert.equal(timeline[1].trackingRequests, 1);
  // The scroll steps to 35%, 70% and 100% of the page (runBoundedScroll), so
  // the label names no single depth.
  assert.equal(timeline[1].label, "3. Scroll");
});

test("buildDeveloperRuleBreakdownV3 surfaces exact matched Brave Shields rules, lists, redirects & initiators", () => {
  const rules = buildDeveloperRuleBreakdownV3(makeSampleArm());
  assert.equal(rules.length, 2);
  const fbRule = rules.find((r) => r.rule.includes("fbevents.js"));
  assert.ok(fbRule);
  assert.equal(fbRule.list, "EasyPrivacy");
  assert.equal(fbRule.redirect, "noopjs");
  assert.deepEqual(fbRule.initiatorScripts, ["https://publisher.example/assets/boot.js"]);
});

test("getCatalogDirectoryV3 returns 150+ entities and corporate parent rollups", () => {
  const dir = getCatalogDirectoryV3();
  assert.ok(dir.entries.length >= 150, `expected >= 150 catalog entries, got ${dir.entries.length}`);
  assert.ok(dir.parentOrgs.some((p) => p.parentOrg === "Alphabet"));
  assert.ok(dir.parentOrgs.some((p) => p.parentOrg === "Meta"));
});

test("v3 initiator attribution preserves unknown initiators, reserves parser for explicit parser evidence, and matches BBC seed", () => {
  const arm = makeSampleArm();
  arm.network.push(
    {
      id: 10,
      phase: "passive-load",
      url: "https://static.partner.example/embed.js",
      domain: "static.partner.example",
      registrableDomain: "partner.example",
      method: "GET",
      resourceType: "script",
      status: 200,
      thirdParty: true,
      protocol: "h2",
      encodedBytes: 3000,
      startedAtMs: 50,
      durationMs: 25,
      redirectChain: [],
      requestHeaders: {},
      responseHeaders: {},
      initiator: { type: "parser", callStack: [] },
      entity: null,
      shields: {
        matched: false,
        shouldBlockStandard: false,
        shouldBlockAggressive: false,
        blocked: false,
        rule: null,
        list: null,
        exception: null,
        redirect: null,
        rewrittenUrl: null,
        important: false
      }
    },
    {
      id: 11,
      phase: "passive-load",
      url: "https://pixel.unknown-src.example/ping",
      domain: "pixel.unknown-src.example",
      registrableDomain: "unknown-src.example",
      method: "GET",
      resourceType: "image",
      status: 200,
      thirdParty: true,
      protocol: "h2",
      encodedBytes: 42,
      startedAtMs: 120,
      durationMs: 15,
      redirectChain: [],
      requestHeaders: {},
      responseHeaders: {},
      initiator: { type: "other", callStack: [] },
      entity: null,
      shields: {
        matched: true,
        shouldBlockStandard: true,
        shouldBlockAggressive: true,
        blocked: false,
        rule: "||pixel.unknown-src.example^",
        list: "EasyPrivacy",
        exception: null,
        redirect: null,
        rewrittenUrl: null,
        important: false
      }
    }
  );

  // 1. Unit cases: known script, explicit parser, and unknown initiator
  const knownReq = arm.network.find((r) => r.id === 2)!;
  const parserReq = arm.network.find((r) => r.id === 10)!;
  const unknownReq = arm.network.find((r) => r.id === 11)!;
  assert.equal(rootInitiatorDomainV3(knownReq), "publisher.example");
  assert.equal(rootInitiatorDomainV3(parserReq), PARSER_INITIATOR_KEY_V3);
  assert.equal(rootInitiatorDomainV3(unknownReq), UNKNOWN_INITIATOR_KEY_V3);

  const tree = buildInitiatorCausalityTreeV3(arm);
  const scriptNode = tree.find((n) => n.scriptDomain === "publisher.example");
  const parserNode = tree.find((n) => n.scriptDomain === PARSER_INITIATOR_KEY_V3);
  const unknownNode = tree.find((n) => n.scriptDomain === UNKNOWN_INITIATOR_KEY_V3);

  assert.ok(scriptNode);
  assert.equal(scriptNode.attribution, "source");
  assert.equal(scriptNode.isFirstPartyScript, true);

  assert.ok(parserNode);
  assert.equal(parserNode.label, "HTML Document Parser");
  assert.equal(parserNode.attribution, "parser");
  assert.equal(parserNode.isFirstPartyScript, true);
  assert.equal(parserNode.totalRequests, 1);

  assert.ok(unknownNode);
  assert.equal(unknownNode.label, "Unknown initiator (source missing or incomplete)");
  assert.equal(unknownNode.attribution, "unknown");
  assert.equal(unknownNode.isFirstPartyScript, false);
  assert.equal(unknownNode.totalRequests, 1);

  assert.deepEqual(scriptNode.requestIndexes.map((i) => arm.network[i].id), [2, 3]);
  assert.deepEqual(parserNode.requestIndexes.map((i) => arm.network[i].id), [10]);
  assert.deepEqual(unknownNode.requestIndexes.map((i) => arm.network[i].id), [11]);

  // Developer rule breakdown does not misattribute unknown initiator to parser
  const devRules = buildDeveloperRuleBreakdownV3(arm);
  const unknownRule = devRules.find((r) => r.rule === "||pixel.unknown-src.example^");
  assert.ok(unknownRule);
  assert.deepEqual(unknownRule.initiatorScripts, ["unknown initiator"]);

  // 2. Verify against a synthetic multi-request arm with 49 unattributed third-party type=other requests
  const unattributedArm = makeSyntheticArmV3({
    finalUrl: "https://news-feed.example/",
    network: Array.from({ length: 49 }, (_, idx) => ({
      id: idx + 1,
      phase: "passive-load" as const,
      url: `https://edge-${idx + 1}.tracker.example/pixel.gif`,
      domain: `edge-${idx + 1}.tracker.example`,
      registrableDomain: "tracker.example",
      method: "GET",
      resourceType: "image",
      status: 200,
      thirdParty: true,
      protocol: "h2",
      encodedBytes: 128,
      startedAtMs: 100 + idx * 10,
      durationMs: 12,
      redirectChain: [],
      responseHeaders: {},
      requestHeaders: {},
      entity: null,
      shields: {
        matched: false,
        shouldBlockStandard: false,
        shouldBlockAggressive: false,
        blocked: false,
        rule: null,
        list: null,
        exception: null,
        redirect: null,
        rewrittenUrl: null,
        important: false
      },
      initiator: {
        type: "other",
        callStack: []
      }
    }))
  });

  const thirdPartyReqs = unattributedArm.network.filter((r) => r.thirdParty);
  const otherNoSource = thirdPartyReqs.filter(
    (r) =>
      r.initiator?.type === "other" &&
      !r.initiator?.scriptDomain &&
      (!r.initiator?.callStack || r.initiator.callStack.length === 0)
  );
  assert.equal(otherNoSource.length, 49, "synthetic fixture carries 49 third-party type=other requests without source");

  const unattributedTree = buildInitiatorCausalityTreeV3(unattributedArm);
  const parserWithoutSource = unattributedTree.find((n) => n.label === "HTML Document Parser");
  assert.equal(
    parserWithoutSource,
    undefined,
    "unattributed type=other requests must never be labeled HTML Document Parser"
  );

  const unknownOnlyNode = unattributedTree.find((n) => n.scriptDomain === UNKNOWN_INITIATOR_KEY_V3);
  assert.ok(unknownOnlyNode, "causality graph must preserve an explicit unknown-initiator node");
  assert.equal(unknownOnlyNode.attribution, "unknown");
  assert.equal(unknownOnlyNode.isFirstPartyScript, false);
  assert.equal(unknownOnlyNode.totalRequests, 49);

  assert.deepEqual(unknownOnlyNode.requestIndexes.map((i) => unattributedArm.network[i]), otherNoSource);
});

test("rule samples remain sorted and exclude duplicate values when the two limits differ", () => {
  const arm = makeSampleArm();
  const hit = arm.network.find(req => req.shields.matched)!;
  arm.network = [6, 4, 1, 3, 5, 2, 2].map((id, i) => ({
    ...hit, id: i + 1, domain: `host-${id}.example`,
    initiator: { type: "script" as const, scriptUrl: `https://publisher.example/${id % 4}.js` }
  }));
  const [atLimit] = buildDeveloperRuleBreakdownV3(arm);
  assert.equal(atLimit.matchedRequests, 7);
  assert.deepEqual(atLimit.sampleDomains, [1, 2, 3, 4, 5, 6].map(id => `host-${id}.example`));
  assert.deepEqual(atLimit.initiatorScripts, [0, 1, 2, 3].map(id => `https://publisher.example/${id}.js`));
  assert.equal(atLimit.additionalDomains, undefined);
  assert.equal(atLimit.additionalInitiators, undefined);
  arm.network.push({ ...arm.network[0], id: 8, domain: "host-7.example" });
  const [over] = buildDeveloperRuleBreakdownV3(arm);
  assert.deepEqual(over.sampleDomains, atLimit.sampleDomains);
  assert.deepEqual(over.additionalDomains, ["host-7.example"]);
  assert.equal(over.additionalInitiators, undefined);
});
