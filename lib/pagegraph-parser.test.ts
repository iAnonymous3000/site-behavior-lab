import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  PAGEGRAPH_MALFORMED_COMMENT_REFUSAL,
  PAGEGRAPH_R2_CHARACTER_REFERENCE_REFUSAL,
  PAGEGRAPH_R2_DATA_NOT_PLAIN_TEXT_REFUSAL,
  PAGEGRAPH_R2_ENTITY_REFUSAL,
  PAGEGRAPH_R2_REQUEST_COUNT_REFUSAL,
  normalizePageGraphResourceType,
  pageGraphGraphmlToStrictAdapterInput,
  parseGraphmlRecords
} from "./pagegraph-parser";

const SAMPLE_GRAPHML = `<?xml version="1.0" encoding="UTF-8"?>
<graphml xmlns="http://graphml.graphdrawing.org/xmlns">
  <key id="d0" for="all" attr.name="type" attr.type="string"/>
  <key id="d1" for="all" attr.name="url" attr.type="string"/>
  <key id="d2" for="all" attr.name="method" attr.type="string"/>
  <key id="d3" for="all" attr.name="status" attr.type="int"/>
  <key id="d4" for="all" attr.name="resource type" attr.type="string"/>
  <key id="d5" for="all" attr.name="api" attr.type="string"/>
  <key id="d6" for="all" attr.name="key" attr.type="string"/>
  <key id="d7" for="all" attr.name="value" attr.type="string"/>
  <graph id="G" edgedefault="directed">
    <node id="n0">
      <data key="d0">DOM root</data>
      <data key="d1">https://example.com/</data>
    </node>
    <edge id="e0" source="n0" target="n1">
      <data key="d0">request start</data>
      <data key="d1">https://example.com/main.js?cache=123</data>
      <data key="d2">GET</data>
      <data key="d3">200</data>
      <data key="d4">script</data>
    </edge>
    <node id="n1">
      <data key="d0">script</data>
      <data key="d1">https://example.com/main.js?cache=123</data>
    </node>
    <edge id="e1" source="n1" target="n2">
      <data key="d0">request start</data>
      <data key="d1">https://google-analytics.com/collect?id=abc&amp;email=a%40b.test</data>
      <data key="d2">POST</data>
      <data key="d3">204</data>
      <data key="d4">xhr</data>
    </edge>
    <edge id="e2" source="n1" target="n3">
      <data key="d0">js call</data>
      <data key="d5">canvas.toDataURL</data>
    </edge>
    <node id="n4">
      <data key="d0">local storage set</data>
      <data key="d6">seen-banner</data>
      <data key="d7">true</data>
    </node>
  </graph>
</graphml>`;

const PAGEGRAPH_FIXTURE_DIR = path.join(process.cwd(), "lib", "__fixtures__", "pagegraph");

test("parseGraphmlRecords reads PageGraph nodes and edges", () => {
  const records = parseGraphmlRecords(SAMPLE_GRAPHML);

  assert.equal(records.length, 6);
  assert.equal(records.some((record) => record.kind === "edge" && record.fields.type === "request start"), true);
});

test("PageGraph request-edge status is a lifecycle token, so no HTTP status is invented from a real capture", () => {
  const graphml = readFileSync(path.join(PAGEGRAPH_FIXTURE_DIR, "real-wikipedia-2026-07-19.graphml"), "utf8");

  // The committed 0.7.7 capture declares status as a string and only ever
  // writes the lifecycle vocabulary into it. If this stops holding, the
  // parser's premise (and this guard) has to be re-derived from the producer.
  const statusValues = new Set(
    parseGraphmlRecords(graphml)
      .filter((record) => record.kind === "edge")
      .map((record) => record.fields.status)
      .filter((value): value is string => value !== undefined)
  );
  assert.deepEqual([...statusValues].sort(), ["complete", "started"]);

  const requests = pageGraphGraphmlToStrictAdapterInput(graphml).requests ?? [];
  assert.equal(requests.length, 5);
  assert.equal(
    requests.every((request) => !("status" in request)),
    true
  );

  // A numeric token in that slot is still a lifecycle-attribute value, not an
  // HTTP response code, and must never reach the report as one. Without this
  // the strict importer publishes "204" as a request's HTTP status.
  const numericStatusGraphml = graphml.replaceAll(">complete<", ">204<");
  const numericStatusRequests = pageGraphGraphmlToStrictAdapterInput(numericStatusGraphml).requests ?? [];
  assert.equal(numericStatusRequests.length, 5);
  assert.equal(
    numericStatusRequests.every((request) => !("status" in request)),
    true,
    "a numeric lifecycle token must not be published as an HTTP status"
  );
});

test("normalizePageGraphResourceType folds Blink names into the Playwright vocabulary", () => {
  assert.equal(normalizePageGraphResourceType("Image"), "image");
  assert.equal(normalizePageGraphResourceType("SVG document"), "image");
  assert.equal(normalizePageGraphResourceType("CSS stylesheet"), "stylesheet");
  assert.equal(normalizePageGraphResourceType("XSL stylesheet"), "stylesheet");
  assert.equal(normalizePageGraphResourceType("Script"), "script");
  assert.equal(normalizePageGraphResourceType("Raw"), "xhr");
  assert.equal(normalizePageGraphResourceType("Text track"), "texttrack");
  assert.equal(normalizePageGraphResourceType("Font"), "font");
  assert.equal(normalizePageGraphResourceType("Audio"), "media");
  assert.equal(normalizePageGraphResourceType("Video"), "media");
  assert.equal(normalizePageGraphResourceType("Manifest"), "manifest");
  assert.equal(normalizePageGraphResourceType("Link prefetch"), "other");
  // Playwright-native values pass through unchanged.
  assert.equal(normalizePageGraphResourceType("fetch"), "fetch");
  assert.equal(normalizePageGraphResourceType("xhr"), "xhr");
  assert.equal(normalizePageGraphResourceType(""), "other");
});

/**
 * The real capture with one more `insert node` edge from script n12981 to
 * image n232. The parser created and inserted n232 at 197 ms and its request
 * (id 2) started at 207 ms, so only an edge at or before 207 can have loaded it.
 */
function wikipediaWithScriptInsert(timestamp: string): string {
  const graphml = readFileSync(path.join(PAGEGRAPH_FIXTURE_DIR, "real-wikipedia-2026-07-19.graphml"), "utf8");
  const edge =
    `<edge id="e900001" source="n12981" target="n232"><data key="d9">insert node</data>` +
    `<data key="d24">900001</data><data key="d26">${timestamp}</data><data key="d11">9</data></edge>\n`;
  assert.equal(graphml.split("</graph>").length, 2, "the fixture has one graph to append to");
  return graphml.replace("</graph>", `${edge}</graph>`);
}

function imageRequestProvenance(graphml: string) {
  const requests = pageGraphGraphmlToStrictAdapterInput(graphml).requests ?? [];
  const request = requests.find((candidate) => candidate.requestId === "2");
  assert.ok(request, "the image request is in the capture");
  return request.provenance;
}

test("a script is credited with an element's request only through a DOM edge at or before the request", () => {
  const original = readFileSync(path.join(PAGEGRAPH_FIXTURE_DIR, "real-wikipedia-2026-07-19.graphml"), "utf8");
  const before = imageRequestProvenance(original);
  assert.equal(before?.scriptId, undefined, "the parser loaded this image; no script made it");

  const later = imageRequestProvenance(wikipediaWithScriptInsert("450"));
  assert.equal(later?.scriptId, undefined, "an insertion 243 ms after the request did not make it");
  assert.equal(later?.injectedById, undefined);
  assert.deepEqual(later, before, "a later insertion changes nothing about the request");

  const earlier = imageRequestProvenance(wikipediaWithScriptInsert("150"));
  assert.equal(earlier?.scriptId, "15", "an insertion before the request credits its script");

  const sameMillisecond = imageRequestProvenance(wikipediaWithScriptInsert("207"));
  assert.equal(sameMillisecond?.scriptId, undefined, "event 900001 came after 4097 at the same timestamp");
  const preceding = wikipediaWithScriptInsert("207").replace(">900001</data>", ">4095</data>");
  assert.equal(imageRequestProvenance(preceding)?.scriptId, "15");
});

test("a DOM edge whose time cannot be read credits no script", () => {
  for (const timestamp of ["", "1e2", "0x10", "-5", "later"]) {
    const provenance = imageRequestProvenance(wikipediaWithScriptInsert(timestamp));
    assert.equal(provenance?.scriptId, undefined, `timestamp ${JSON.stringify(timestamp)} must not order the edge`);
  }
});

test("a missing request timestamp prevents strict attribution", () => {
  const graphml = wikipediaWithScriptInsert("150").replace(
    '<data key="d26">207</data><data key="d30">2</data>',
    '<data key="d30">2</data>'
  );
  assert.notEqual(graphml, wikipediaWithScriptInsert("150"), "the request timestamp was removed");
  assert.throws(() => strictRequests(graphml), /timestamp/);
});

const WIKIPEDIA_GRAPHML = () =>
  readFileSync(path.join(PAGEGRAPH_FIXTURE_DIR, "real-wikipedia-2026-07-19.graphml"), "utf8");

/** Rewrite the first request-start edge's type label as `label`. */
function withFirstRequestStartLabel(label: string): string {
  const graphml = WIKIPEDIA_GRAPHML();
  const original = '<data key="d9">request start</data>';
  assert.ok(graphml.includes(original));
  return graphml.replace(original, `<data key="d9">${label}</data>`);
}

const strictRequests = (graphml: string) =>
  pageGraphGraphmlToStrictAdapterInput(graphml).requests ?? [];

test("an XML character reference reads as the character it names, so no request is lost", () => {
  assert.equal(strictRequests(WIKIPEDIA_GRAPHML()).length, 5);
  assert.equal(strictRequests(withFirstRequestStartLabel("request&#32;start")).length, 5, "decimal reference");
  assert.equal(strictRequests(withFirstRequestStartLabel("&#x72;equest start")).length, 5, "hexadecimal reference");
});

test("references decode in one pass, so an escaped reference stays literal text", () => {
  // "&amp;#32;" is the text "&#32;", not a space: decoding twice would turn
  // this label into "request start" and invent a request.
  const escaped = withFirstRequestStartLabel("request&amp;#32;start");
  assert.throws(() => strictRequests(escaped), /matching start/);
  assert.equal(strictRequests(escaped.replace(/<edge id="e11289".*?<\/edge>/, "")).length, 4);
});

test("strict import refuses an entity it cannot read", () => {
  for (const label of ["request&nbsp;start", "request & start", "request&#X20;start"]) {
    assert.throws(
      () => strictRequests(withFirstRequestStartLabel(label)),
      { message: PAGEGRAPH_R2_ENTITY_REFUSAL },
      label
    );
    assert.doesNotThrow(() => parseGraphmlRecords(withFirstRequestStartLabel(label)), label);
  }
});

test("strict import refuses a character reference outside the XML character range", () => {
  for (const label of ["request&#0;start", "request&#xD800;start", "request&#x110000;start", "request&#99999999999999999999;start"]) {
    assert.throws(
      () => strictRequests(withFirstRequestStartLabel(label)),
      { message: PAGEGRAPH_R2_CHARACTER_REFERENCE_REFUSAL },
      label
    );
    assert.doesNotThrow(() => parseGraphmlRecords(withFirstRequestStartLabel(label)), label);
  }
});

test("strict import refuses a data value that is not plain text", () => {
  for (const label of ["<![CDATA[request start]]>", "<?pi request start?>", "<b>request start</b>"]) {
    assert.throws(
      () => strictRequests(withFirstRequestStartLabel(label)),
      { message: PAGEGRAPH_R2_DATA_NOT_PLAIN_TEXT_REFUSAL },
      label
    );
  }
});

test("a self-closing element is empty and never reads the next record's fields", () => {
  const graphml = WIKIPEDIA_GRAPHML();
  const firstRequest = graphml.indexOf('<edge id="e4097"');
  assert.ok(firstRequest > 0);
  // An empty edge between the same two nodes as nothing, written self-closed,
  // placed right before a request-start edge.
  const emptyEdge = graphml.slice(0, firstRequest) + '<edge id="e900002" source="n48" target="n232"/>\n' + graphml.slice(firstRequest);
  const requests = strictRequests(emptyEdge);
  assert.equal(requests.length, 5);
  const image = requests.find((request) => request.requestId === "2");
  assert.equal(image?.provenance?.initiatorId, "n232", "the request keeps its own source");

  // An empty data value, self-closed, placed before the edge-type field.
  const emptyData = graphml.replace(
    '<edge id="e4097" source="n232" target="n4096"><data key="d9">request start</data>',
    '<edge id="e4097" source="n232" target="n4096"><data key="d45"/><data key="d9">request start</data>'
  );
  assert.notEqual(emptyData, graphml);
  assert.equal(strictRequests(emptyData).length, 5, "the type after an empty value is still read");
});

test("a comment can neither hide a record nor invent one", () => {
  const graphml = WIKIPEDIA_GRAPHML();
  const invented = graphml.replace(
    "</graph>",
    '<!-- <edge id="e900003" source="n48" target="n4096"><data key="d9">request start</data></edge> -->\n</graph>'
  );
  assert.equal(strictRequests(invented).length, 5);
});

/**
 * One pass with a pattern removed the inner comment of `<!-<!-- x -->- ... -->`
 * and left the outer one standing as `<!-- ... -->`, which no pass had
 * removed. The element patterns then read whatever it wrapped. The legacy
 * reader returned six requests for this capture of five (CodeQL
 * js/incomplete-multi-character-sanitization, alert 45).
 */
test("a comment opener left behind by comment removal refuses the file instead of inventing or hiding a record", () => {
  const graphml = WIKIPEDIA_GRAPHML();
  const legacyRequests = (source: string) =>
    parseGraphmlRecords(source).filter(record => record.fields["edge type"] === "request start").length;
  const refusal = { message: PAGEGRAPH_MALFORMED_COMMENT_REFUSAL };
  const edge = '<edge id="e900003" source="n48" target="n4096"><data key="d9">request start</data></edge>';

  // An opener assembled around an invented edge: read as a sixth request before.
  const invented = graphml.replace("</graph>", `<!-<!-- x -->- ${edge} -->\n</graph>`);
  assert.notEqual(invented, graphml);
  assert.throws(() => strictRequests(invented), refusal);
  assert.throws(() => legacyRequests(invented), refusal);
  assert.throws(() => parseGraphmlRecords(invented), refusal);

  // The same opener assembled around the capture's own records. Removing
  // comments until none remained would have hidden every request after it.
  const firstRequest = graphml.indexOf('<edge id="e4097"');
  assert.ok(firstRequest > 0);
  const hidden =
    graphml.slice(0, firstRequest) +
    "<!-<!-- x -->- " +
    graphml.slice(firstRequest).replace("</graph>", "-->\n</graph>");
  assert.throws(() => strictRequests(hidden), refusal);
  assert.throws(() => legacyRequests(hidden), refusal);

  // A comment that is never closed is not a comment an XML parser accepts.
  const unterminated = graphml.replace("</graph>", `<!-- ${edge}\n</graph>`);
  assert.throws(() => strictRequests(unterminated), refusal);
  assert.throws(() => legacyRequests(unterminated), refusal);

  // Nested comments, malformed <!--> / <!--->, double hyphens inside comment
  // bodies, trailing hyphens before -->, and stray --> outside comments violate
  // XML 1.0 §2.5 and must all be refused.
  const nested = graphml.replace("</graph>", `<!-- outer <!-- inner --> ${edge} -->\n</graph>`);
  assert.throws(() => strictRequests(nested), refusal);
  assert.throws(() => legacyRequests(nested), refusal);

  const shortMalformed =
    graphml.slice(0, firstRequest) +
    "<!-->" +
    graphml.slice(firstRequest).replace("</graph>", " -->\n</graph>");
  assert.throws(() => strictRequests(shortMalformed), refusal);
  assert.throws(() => legacyRequests(shortMalformed), refusal);

  const threeDashMalformed = graphml.replace("</graph>", `<!--->\n</graph>`);
  assert.throws(() => strictRequests(threeDashMalformed), refusal);
  assert.throws(() => legacyRequests(threeDashMalformed), refusal);

  const innerDoubleDash = graphml.replace("</graph>", `<!-- a -- b -->\n</graph>`);
  assert.throws(() => strictRequests(innerDoubleDash), refusal);
  assert.throws(() => legacyRequests(innerDoubleDash), refusal);

  const trailingDash = graphml.replace("</graph>", `<!-- trailing--->\n</graph>`);
  assert.throws(() => strictRequests(trailingDash), refusal);
  assert.throws(() => legacyRequests(trailingDash), refusal);

  const strayClose = graphml.replace("</graph>", `-->\n</graph>`);
  assert.throws(() => strictRequests(strayClose), refusal);
  assert.throws(() => legacyRequests(strayClose), refusal);

  // Well-formed comments, several of them and one of them empty, are still
  // removed and change nothing.
  const commented = graphml
    .replace("<graph ", "<!----><!-- first -->\n<graph ")
    .replace("</graph>", `<!-- ${edge} -->\n<!-- last -->\n</graph>`);
  assert.notEqual(commented, graphml);
  assert.equal(strictRequests(commented).length, 5);
  assert.equal(legacyRequests(commented), 5);
});

test("the malformed-comment refusal is exported as the sentence the visitor reads", () => {
  assert.equal(
    PAGEGRAPH_MALFORMED_COMMENT_REFUSAL,
    "PageGraph GraphML contains an XML comment opener that is never closed or is left over after its comments are removed, so the file is not read."
  );
});

test("the request-count refusal is exported as the approved sentence", () => {
  // No input reaches it today, because validation refuses every edge the
  // extractor would skip. The batch C mutation log seeds a skip in the
  // extractor to prove it fires; this pins the sentence it fires with.
  assert.equal(
    PAGEGRAPH_R2_REQUEST_COUNT_REFUSAL,
    "PageGraph r2 import extracted a different number of requests than the capture's request-start edges."
  );
});

function withDescription(name: "schema-provenance" | "schema-current") {
  const fixture = readFileSync(path.join(PAGEGRAPH_FIXTURE_DIR, name + ".graphml"), "utf8");
  const description = WIKIPEDIA_GRAPHML().match(/<desc>.*?<\/desc>/)![0];
  const root = '<node id="root"><data key="nodeType">DOM root</data><data key="url">https://www.wikipedia.org/</data></node>';
  return fixture.replace("<key ", description + "<key ").replace("</graph>", root + "</graph>");
}

test("strict import retains distinct request ids, lifecycle events and explicit actors", () => {
  const current = strictRequests(withDescription("schema-current"));
  assert.equal(current.length, 4);
  assert.equal(current.filter(row => row.url === "https://tracker.example/collect").length, 2);
  assert.ok(current.every(row => !("status" in row)));
  assert.equal(normalizePageGraphResourceType("XMLHttpRequest"), "xhr");
  const trace = withDescription("schema-provenance");
  const expected = JSON.parse(readFileSync(path.join(PAGEGRAPH_FIXTURE_DIR, "schema-provenance.expected.json"), "utf8"));
  assert.deepEqual(strictRequests(trace), expected.requests);
  const actor = strictRequests(trace).find(row => row.requestId === "req-tracker")?.provenance;
  assert.equal(actor?.scriptDomain, "tags.example.net");
  assert.equal(actor?.injectedByDomain, "loader.example.net");
  const embedded = trace.replace("https://loader.example.net/", "caption https://loader.example.net/");
  assert.equal(strictRequests(embedded).find(row => row.requestId === "req-tracker")?.provenance?.injectedByUrl, undefined);
});

test("unclosed, nested and orphaned graph observations cannot look complete", () => {
  const graph = WIKIPEDIA_GRAPHML();
  for (const incomplete of [
    graph.slice(0, graph.indexOf('<edge id="e13137"')),
    graph.replace('<node id="n1">', '<node id="n1">'.repeat(10_000)),
    graph.replace('<edge id="e4097"', '<edge id="extra"><edge id="e4097"')
  ]) assert.throws(() => strictRequests(incomplete), /complete GraphML/);
  assert.throws(() => strictRequests(graph.replace(/<edge id="e4097".*?<\/edge>/, "")), /matching start/);
});

test("the last source setter and the execution chain identify external scripts without URL fields", () => {
  // Script n12981 loads n13086 through element n13079. The second script
  // sends a request. The two URLs are on resources, not on the script nodes.
  const source = '<edge id="e13082a" source="n12981" target="n13079">' +
    '<data key="d9">set attribute</data><data key="d2">src</data><data key="d26">369</data></edge>';
  const graph = WIKIPEDIA_GRAPHML().replace("</graph>", source + "</graph>")
    .replace('id="e13137" source="n48"', 'id="e13137" source="n13086"');
  const requests = strictRequests(graph);
  assert.equal(requests[3].provenance?.scriptUrl, requests[2].url);
  assert.equal(requests[4].provenance?.scriptUrl, requests[3].url);
  assert.equal(requests[4].provenance?.injectedByUrl, requests[2].url);
  const late = graph.replace(/(<edge id="e13084".*?<data key="d26">)370/, (_, before) => before + "400");
  assert.notEqual(late, graph);
  assert.equal(strictRequests(late)[4].provenance?.scriptUrl, undefined);
});
