import { PAGEGRAPH_BLOCKED } from "./pagegraph-notices";
import { safeParseUrl } from "./report-url";
import type { PageGraphNetworkRequest } from "./pagegraph-adapter";
import type { NetworkRequestProvenance } from "./types";

export type GraphRecord = {
  id: string;
  kind: "node" | "edge";
  source?: string;
  target?: string;
  fields: Record<string, string>;
};

type GraphKey = {
  id: string;
  name: string;
};


// Defense in depth for callers that bypass the file picker. The byte ceiling
// is enforced before decoding by the r2 importer; these structural ceilings
// prevent a bounded file from expanding into unbounded record/field work.
export const PAGEGRAPH_R2_MAX_ARTIFACT_BYTES = 32 * 1024 * 1024;
export const PAGEGRAPH_R2_MAX_RECORDS = 250_000;
export const PAGEGRAPH_R2_MAX_KEYS = 1_024;
const PAGEGRAPH_R2_MAX_FIELDS_PER_RECORD = 64;
const PAGEGRAPH_R2_MAX_FIELD_CHARS = 16_384;
export const PAGEGRAPH_R2_SUPPORTED_SCHEMA_VERSION = "0.7.7" as const;

// Refusals of the strict importer, shown to the visitor as written.
export const PAGEGRAPH_R2_ENTITY_REFUSAL =
  "PageGraph r2 text contains an unknown or malformed XML entity reference.";
export const PAGEGRAPH_R2_CHARACTER_REFERENCE_REFUSAL =
  "PageGraph r2 text contains a character reference outside the XML character range.";
export const PAGEGRAPH_R2_DATA_NOT_PLAIN_TEXT_REFUSAL =
  "PageGraph r2 data values must be plain text; CDATA sections, processing instructions and nested elements are not read.";
export const PAGEGRAPH_R2_REQUEST_COUNT_REFUSAL =
  "PageGraph r2 import extracted a different number of requests than the capture's request-start edges.";
// Raised by both readers, strict and legacy, so it carries no r2 in its name.
export const PAGEGRAPH_MALFORMED_COMMENT_REFUSAL =
  "PageGraph GraphML contains an XML comment opener that is never closed or is left over after its comments are removed, so the file is not read.";
const PAGEGRAPH_R2_ABOUT_URL = "https://github.com/brave/brave-browser/wiki/PageGraph";

export type PageGraphDescription = {
  schemaVersion: typeof PAGEGRAPH_R2_SUPPORTED_SCHEMA_VERSION;
  rootUrl: string;
  isRoot: true;
  scannedAt: string;
  startedAtMs: number;
  endedAtMs: number;
  durationMs: number;
};

export const INFERRED_ROOT_URL_WARNING =
  "The graph has no explicit page root. Party labels and breakage estimates use an inferred page URL and may be wrong.";

export function rootUrlFromRecords(records: GraphRecord[]): { url: string; confident: boolean } | undefined {
  let fallback: string | undefined;
  let documentUrl: string | undefined;

  for (const record of records) {
    const url = firstUrl(record);
    if (!url) continue;
    fallback ??= url;

    const typeText = fieldText(record, ["node type", "edge type", "type", "label"]).toLowerCase();
    if (/\b(web\s*page|dom\s*root|frame|top\s*frame)\b/.test(typeText)) {
      return { url, confident: true };
    }
    if (!documentUrl && /\b(document|navigation)\b/.test(typeText)) {
      documentUrl = url;
    }
  }

  const inferred = documentUrl ?? fallback;
  return inferred ? { url: inferred, confident: false } : undefined;
}

/** The r2 producer only accepts observations present in a current-schema graph. */
export function pageGraphGraphmlToStrictAdapterInput(graphml: string) {
  if (graphml.length > PAGEGRAPH_R2_MAX_ARTIFACT_BYTES) {
    throw new Error(`PageGraph r2 artifacts must not exceed ${PAGEGRAPH_R2_MAX_ARTIFACT_BYTES} decoded characters.`);
  }
  const markup = strictMarkup(graphml);
  const description = parseStrictPageGraphDescription(markup);
  const records = parseStrictGraphmlRecords(markup);
  if (records.length === 0 || !hasPageGraphSchema(records)) {
    throw new Error("PageGraph r2 import requires the current node type / edge type schema.");
  }
  const graphRootUrl = strictGraphRootUrl(records, description.rootUrl);

  const index = buildGraphIndex(records);
  const requestIds = new Set<string>();
  for (const edge of index.edges) {
    if (edgeType(edge) !== "request start") continue;
    const resource = edge.target ? index.recordsById.get(edge.target) : undefined;
    if (!resource || nodeType(resource) !== "resource" || !firstField(resource, ["url"])) {
      throw new Error("PageGraph r2 request-start edges must target a resource with an explicit URL.");
    }
    const requestId = firstField(edge, ["request id"]);
    if (!requestId || requestIds.has(requestId)) {
      throw new Error("PageGraph r2 request-start edges require unique explicit request ids.");
    }
    requestIds.add(requestId);
    if (!firstField(edge, ["resource type", "request type"])) {
      throw new Error("PageGraph r2 request-start edges require an explicit resource type.");
    }
    strictNonnegativeIntegerField(edge, "timestamp");
  }
  for (const edge of index.edges) {
    if (edgeType(edge) !== "request complete" && edgeType(edge) !== "request error") continue;
    if (!requestIds.has(firstField(edge, ["request id"]) ?? "")) {
      throw new Error("PageGraph r2 request completions and errors require a matching start.");
    }
  }
  const frameMarkers = records.filter(record =>
    nodeType(record) === "remote frame" || nodeType(record) === "frame owner" || edgeType(record)?.toLowerCase() === "cross dom"
  ).length;
  const warnings: string[] = [];
  const requests = extractSchemaRequests(index);
  if (index.edges.some(edge => edgeType(edge) === "resource block")) warnings.push(PAGEGRAPH_BLOCKED);
  if (requests.length === 0) warnings.push("No PageGraph network request observations were extracted.");
  if (requests.length !== requestIds.size) throw new Error(PAGEGRAPH_R2_REQUEST_COUNT_REFUSAL);
  return { requests, warnings, graphRootUrl, description, frameMarkers };
}

function strictGraphRootUrl(records: GraphRecord[], expectedUrl: string): string {
  const matching = records.filter((record) => {
    if (record.kind !== "node") return false;
    const type = nodeType(record)?.toLowerCase();
    if (type !== "dom root" && type !== "web page") return false;
    return firstField(record, ["url"]) === expectedUrl;
  });
  if (matching.length !== 1) {
    throw new Error(
      "PageGraph r2 import requires exactly one explicit DOM root/web-page node whose URL matches the GraphML description."
    );
  }
  return expectedUrl;
}

function strictNonnegativeIntegerField(record: GraphRecord, name: string): number {
  const value = firstField(record, [name]);
  if (value === undefined || !/^(?:0|[1-9]\d*)$/.test(value)) {
    throw new Error(
      `PageGraph r2 request-start edges require exact canonical nonnegative integer millisecond ${name} tokens.`
    );
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`PageGraph r2 request-start ${name} exceeds the safe integer envelope.`);
  }
  return parsed;
}

/**
 * Parse the capture provenance embedded by PageGraph itself. The sidecar is
 * useful transport metadata, but it must not be able to replace or rewrite
 * the artifact's own schema, root, wall-clock time, or capture interval.
 */
function parseStrictPageGraphDescription(graphml: string): PageGraphDescription {
  const descriptions = [...graphml.matchAll(/<desc\b([^>]*)>([\s\S]*?)<\/desc>/gi)];
  if (descriptions.length !== 1 || (descriptions[0]?.[1] ?? "").trim() !== "") {
    throw new Error("PageGraph r2 artifacts require exactly one attribute-free GraphML description.");
  }
  const body = descriptions[0]?.[2] ?? "";
  const schemaVersion = strictDescriptionValue(body, "version");
  if (schemaVersion !== PAGEGRAPH_R2_SUPPORTED_SCHEMA_VERSION) {
    throw new Error(
      `PageGraph r2 artifacts require PageGraph schema ${PAGEGRAPH_R2_SUPPORTED_SCHEMA_VERSION}; received ${schemaVersion || "missing"}.`
    );
  }
  if (strictDescriptionValue(body, "is_root") !== "true") {
    throw new Error("PageGraph r2 artifacts require an is_root=true GraphML description.");
  }
  if (strictDescriptionValue(body, "about") !== PAGEGRAPH_R2_ABOUT_URL) {
    throw new Error(`PageGraph r2 artifacts require the current PageGraph about URL (${PAGEGRAPH_R2_ABOUT_URL}).`);
  }
  if (strictDescriptionValue(body, "frame_id") !== "0") {
    throw new Error("PageGraph r2 artifacts require the root frame_id 0 description.");
  }

  const rootUrl = strictDescriptionHttpUrl(strictDescriptionValue(body, "url"));
  const scannedAt = pageGraphDateToIso(strictDescriptionValue(body, "date"));
  const timeBlocks = [...body.matchAll(/<time\b([^>]*)>([\s\S]*?)<\/time>/gi)];
  if (timeBlocks.length !== 1 || (timeBlocks[0]?.[1] ?? "").trim() !== "") {
    throw new Error("PageGraph r2 artifacts require exactly one attribute-free description time interval.");
  }
  const time = timeBlocks[0]?.[2] ?? "";
  const startedAtMs = strictDescriptionInteger(time, "start");
  const endedAtMs = strictDescriptionInteger(time, "end");
  if (startedAtMs !== 0 || endedAtMs < startedAtMs) {
    throw new Error("PageGraph r2 description time must be a nonnegative navigation-start interval beginning at zero.");
  }
  assertExactDescriptionChildren(body);

  return {
    schemaVersion: PAGEGRAPH_R2_SUPPORTED_SCHEMA_VERSION,
    rootUrl,
    isRoot: true,
    scannedAt,
    startedAtMs,
    endedAtMs,
    durationMs: endedAtMs - startedAtMs
  };
}

function assertExactDescriptionChildren(body: string): void {
  let remainder = body;
  for (const tag of ["version", "about", "is_root", "frame_id", "url", "date"]) {
    remainder = remainder.replace(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>`, "i"), "");
  }
  remainder = remainder.replace(/<time\b[^>]*>[\s\S]*?<\/time>/i, "");
  if (remainder.trim() !== "") {
    throw new Error("PageGraph r2 description contains unknown, duplicate, or malformed child elements.");
  }
}

function strictDescriptionValue(body: string, tag: string): string {
  const pattern = new RegExp(`<${tag}\\b([^>]*)>([\\s\\S]*?)<\\/${tag}>`, "gi");
  const matches = [...body.matchAll(pattern)];
  if (matches.length !== 1 || (matches[0]?.[1] ?? "").trim() !== "") {
    throw new Error(`PageGraph r2 description requires exactly one attribute-free ${tag} value.`);
  }
  const raw = (matches[0]?.[2] ?? "").trim();
  if (!raw || /<[^>]*>/.test(raw)) {
    throw new Error(`PageGraph r2 description ${tag} must be a nonempty scalar value.`);
  }
  return decodeXml(raw, true);
}

function strictDescriptionInteger(body: string, tag: string): number {
  const value = strictDescriptionValue(body, tag);
  if (!/^(?:0|[1-9]\d*)$/.test(value)) {
    throw new Error(`PageGraph r2 description ${tag} must be a nonnegative integer millisecond value.`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`PageGraph r2 description ${tag} exceeds the safe integer envelope.`);
  }
  return parsed;
}

function strictDescriptionHttpUrl(value: string): string {
  const parsed = safeParseUrl(value);
  if (
    !parsed ||
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    !parsed.hostname ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.toString() !== value
  ) {
    throw new Error("PageGraph r2 description URL must be a canonical credential-free HTTP(S) URL.");
  }
  return value;
}

function pageGraphDateToIso(value: string): string {
  const match = /^(0|[1-9]\d{0,12})(?:\.(\d+))?$/.exec(value);
  if (!match) {
    throw new Error("PageGraph r2 description date must be nonnegative decimal Unix seconds.");
  }
  const seconds = Number(match[1]);
  const milliseconds = Number((match[2] ?? "").padEnd(3, "0").slice(0, 3) || "0");
  const epochMs = seconds * 1000 + milliseconds;
  if (!Number.isSafeInteger(epochMs)) {
    throw new Error("PageGraph r2 description date exceeds the safe timestamp envelope.");
  }
  const date = new Date(epochMs);
  if (!Number.isFinite(date.getTime())) {
    throw new Error("PageGraph r2 description date is outside the supported timestamp range.");
  }
  return date.toISOString();
}

// Check structure once, in document order, before matching record bodies.
// Otherwise an unclosed record could swallow the next one or leave a
// truncated prefix looking complete. Keep the supported grammar shallow.
function strictMarkup(graphml: string): string {
  const markup = withoutXmlComments(graphml);
  const refuse = () => new Error("PageGraph r2 requires a complete GraphML document with one graph and separate, balanced records.");
  const stack: string[] = [];
  const tag = /<(\/?)([a-z_]+)\b([^<>]*)>/iy;
  let root = false, graph = false;
  let offset = markup.match(/^\s*<\?xml\s[^<>]*\?>/i)?.[0].length ?? 0;
  for (;;) {
    const start = markup.indexOf("<", offset);
    const parent = stack.at(-1);
    if (!parent || ["graphml", "graph", "node", "edge"].includes(parent)) {
      if (markup.slice(offset, start < 0 ? undefined : start).trim()) throw refuse();
    }
    if (start < 0) break;
    tag.lastIndex = start;
    const match = tag.exec(markup);
    if (parent === "data" && match?.[0].toLowerCase() !== "</data>") {
      throw new Error(PAGEGRAPH_R2_DATA_NOT_PLAIN_TEXT_REFUSAL);
    }
    if (!match) throw refuse();
    offset = tag.lastIndex;
    const name = match[2].toLowerCase();
    if (match[1]) {
      if (match[3] || stack.pop() !== name) throw refuse();
      continue;
    }
    if (!parent) {
      if (root || name !== "graphml") throw refuse();
      root = true;
    } else if (parent === "graphml") {
      if (graph || !["desc", "key", "graph"].includes(name)) throw refuse();
      graph = name === "graph";
    } else if (parent === "graph") {
      if (name !== "node" && name !== "edge") throw refuse();
    } else if (parent === "node" || parent === "edge") {
      if (name !== "data") throw refuse();
    } else if (parent !== "desc" && parent !== "time" ||
               ["graphml", "desc", "graph", "node", "edge", "key", "data"].includes(name) ||
               parent === "time" && name === "time") {
      throw refuse();
    }
    if (!match[3].endsWith("/")) stack.push(name);
  }
  if (!root || !graph || stack.length) throw refuse();
  return markup;
}

export function parseGraphmlRecords(graphml: string): GraphRecord[] {
  const markup = withoutXmlComments(graphml);
  const keys = parseGraphKeys(markup);
  return [...parseGraphElements(markup, "node", keys), ...parseGraphElements(markup, "edge", keys)];
}

type StrictGraphParseState = {
  recordCount: number;
  recordIds: Set<string>;
};

function parseStrictGraphmlRecords(markup: string): GraphRecord[] {
  const keys = parseGraphKeys(markup, true);
  const state: StrictGraphParseState = { recordCount: 0, recordIds: new Set() };
  const nodes = parseGraphElements(markup, "node", keys, state);
  const edges = parseGraphElements(markup, "edge", keys, state);
  return [...nodes, ...edges];
}

/**
 * XML comments are not content. Removed before any element is matched, so a
 * comment can neither hide a record nor invent one from markup-like text.
 *
 * Removing each well-formed comment once is the whole job only if nothing
 * comment-shaped is left behind, and one pass with a pattern did leave it:
 * `<!-<!-- x -->- <edge .../> -->` lost its inner comment and became
 * `<!-- <edge .../> -->`, an opener no pass had removed, and the element
 * patterns then read the edge inside it as a record. The legacy reader
 * returned six requests for a capture of five. Removing again until nothing
 * changes would only trade that for the opposite fault: an opener assembled
 * around real records would then hide them.
 *
 * Outside a CDATA section, a comment opener cannot appear in the character
 * data or attribute values of well-formed XML, so one that is never closed, or
 * that survives the removal of the comments around it, is refused, not
 * repaired. A CDATA section may hold one in well-formed XML, so the refusal
 * does not say the file is malformed. The strict reader refuses CDATA
 * sections anyway, and the legacy reader refuses such a file here.
 */
function withoutXmlComments(graphml: string): string {
  const OPEN = "<!--";
  const CLOSE = "-->";
  const kept: string[] = [];
  let cursor = 0;
  for (;;) {
    const open = graphml.indexOf(OPEN, cursor);
    if (open < 0) break;
    if (graphml.startsWith("<!-->", open) || graphml.startsWith("<!--->", open)) {
      throw new Error(PAGEGRAPH_MALFORMED_COMMENT_REFUSAL);
    }
    const close = graphml.indexOf(CLOSE, open + OPEN.length);
    if (close < 0) throw new Error(PAGEGRAPH_MALFORMED_COMMENT_REFUSAL);
    const body = graphml.slice(open + OPEN.length, close);
    if (body.includes("--") || body.endsWith("-")) {
      throw new Error(PAGEGRAPH_MALFORMED_COMMENT_REFUSAL);
    }
    kept.push(graphml.slice(cursor, open));
    cursor = close + CLOSE.length;
  }
  kept.push(graphml.slice(cursor));
  const markup = kept.join("");
  if (markup.includes(OPEN) || markup.includes(CLOSE)) {
    throw new Error(PAGEGRAPH_MALFORMED_COMMENT_REFUSAL);
  }
  return markup;
}

function parseGraphKeys(graphml: string, strict = false): Map<string, GraphKey> {
  const keys = new Map<string, GraphKey>();
  const keyPattern = /<key\b([^>]*)\/?>/gi;
  for (const match of graphml.matchAll(keyPattern)) {
    if (strict && keys.size >= PAGEGRAPH_R2_MAX_KEYS) {
      throw new Error(`PageGraph r2 artifacts must not exceed ${PAGEGRAPH_R2_MAX_KEYS} key declarations.`);
    }
    const attributes = parseAttributes(match[1] ?? "", strict);
    if (strict) assertExactAttributeNames(attributes, ["id", "for", "attr.name", "attr.type"], "key");
    const id = attributes.id;
    if (!id) {
      if (strict) throw new Error("PageGraph r2 key declarations require an explicit id.");
      continue;
    }
    if (strict && keys.has(id)) {
      throw new Error(`PageGraph r2 artifacts must not contain duplicate key declarations (${id}).`);
    }
    const name = normalizeFieldName(attributes["attr.name"] ?? attributes.name ?? id);
    if (strict && (id.length > 256 || !name || name.length > 256)) {
      throw new Error("PageGraph r2 key ids and names must be nonempty and at most 256 characters.");
    }
    keys.set(id, {
      id,
      name
    });
  }
  return keys;
}

function parseGraphElements(
  graphml: string,
  kind: "node" | "edge",
  keys: Map<string, GraphKey>,
  strictState?: StrictGraphParseState
): GraphRecord[] {
  const records: GraphRecord[] = [];
  // A self-closing element is an empty one. Without the first alternative the
  // pattern read on to the NEXT closing tag and took the following record's
  // fields as this one's.
  const pattern = new RegExp(`<${kind}\\b([^>]*?)(?:\\/>|>([\\s\\S]*?)<\\/${kind}>)`, "gi");
  for (const match of graphml.matchAll(pattern)) {
    if (strictState && ++strictState.recordCount > PAGEGRAPH_R2_MAX_RECORDS) {
      throw new Error(`PageGraph r2 artifacts must not exceed ${PAGEGRAPH_R2_MAX_RECORDS} graph records.`);
    }
    const attributes = parseAttributes(match[1] ?? "", strictState !== undefined);
    if (strictState) {
      assertExactAttributeNames(
        attributes,
        kind === "node" ? ["id"] : ["id", "source", "target"],
        kind
      );
    }
    const body = match[2] ?? "";
    const explicitId = attributes.id;
    if (strictState && (!explicitId || !explicitId.trim())) {
      throw new Error(`PageGraph r2 ${kind} records require an explicit nonempty id.`);
    }
    const id = explicitId ?? `${kind}-${records.length + 1}`;
    if (strictState) {
      if (strictState.recordIds.has(id)) {
        throw new Error(`PageGraph r2 artifacts must not contain duplicate node/edge ids (${id}).`);
      }
      strictState.recordIds.add(id);
      if (
        id.length > 512 ||
        (attributes.source?.length ?? 0) > 512 ||
        (attributes.target?.length ?? 0) > 512
      ) {
        throw new Error("PageGraph r2 graph identifiers exceed the 512-character envelope.");
      }
    }
    const fields: Record<string, string> = {};

    // parseAttributes already XML-decodes values; decoding again here would
    // double-decode entities (e.g. "&amp;lt;" -> "<" instead of "&lt;").
    for (const [name, value] of Object.entries(attributes)) {
      // XML identity/join attributes remain available on the GraphRecord. In
      // strict mode they must not collide with PageGraph's own data field
      // named "id" (the capture's numeric node identity).
      if (strictState && (name === "id" || name === "source" || name === "target")) continue;
      assignGraphField(fields, normalizeFieldName(name), value, strictState !== undefined);
    }

    const dataPattern = /<data\b([^>]*?)(?:\/>|>([\s\S]*?)<\/data>)/gi;
    const dataKeys = strictState ? new Set<string>() : undefined;
    for (const dataMatch of body.matchAll(dataPattern)) {
      const dataAttributes = parseAttributes(dataMatch[1] ?? "", strictState !== undefined);
      if (strictState) assertExactAttributeNames(dataAttributes, ["key"], "data");
      const key = dataAttributes.key ?? "";
      if (strictState && (!key || !keys.has(key))) {
        throw new Error("PageGraph r2 data fields must reference an explicit declared key.");
      }
      if (dataKeys?.has(key)) {
        throw new Error(`PageGraph r2 records must not contain duplicate data field declarations (${key}).`);
      }
      dataKeys?.add(key);
      const name = normalizeFieldName(keys.get(key)?.name ?? key);
      if (!name) continue;
      const raw = dataMatch[2] ?? "";
      if (strictState && raw.includes("<")) {
        // CDATA, a processing instruction or a child element. Refused rather
        // than read: stripping it as a tag turned "request start" written as
        // CDATA into an empty value and lost the request.
        throw new Error(PAGEGRAPH_R2_DATA_NOT_PLAIN_TEXT_REFUSAL);
      }
      const text = strictState ? raw : stripTags(raw);
      assignGraphField(fields, name, decodeXml(text.trim(), strictState !== undefined), strictState !== undefined);
    }

    records.push({
      id,
      kind,
      source: attributes.source,
      target: attributes.target,
      fields
    });
  }
  return records;
}

function assignGraphField(fields: Record<string, string>, name: string, value: string, strict: boolean): void {
  if (strict) {
    if (Object.prototype.hasOwnProperty.call(fields, name)) {
      throw new Error(`PageGraph r2 records must not contain duplicate normalized fields (${name}).`);
    }
    if (Object.keys(fields).length >= PAGEGRAPH_R2_MAX_FIELDS_PER_RECORD) {
      throw new Error(`PageGraph r2 records must not exceed ${PAGEGRAPH_R2_MAX_FIELDS_PER_RECORD} fields.`);
    }
    if (name.length > 256 || value.length > PAGEGRAPH_R2_MAX_FIELD_CHARS) {
      const field = /^[a-z][a-z ]{0,44}$/i.test(name) ? " (" + name + ")" : "";
      throw new Error(`PageGraph r2 graph fields exceed the import limit of 16,384 characters per value or 256 per name${field}.`);
    }
  }
  fields[name] = value;
}

function assertExactAttributeNames(
  attributes: Record<string, string>,
  allowed: readonly string[],
  element: string
): void {
  const unknown = Object.keys(attributes).filter((name) => !allowed.includes(name));
  if (unknown.length > 0) {
    throw new Error(`PageGraph r2 ${element} elements contain unknown attributes (${unknown.join(", ")}).`);
  }
}

function hasPageGraphSchema(records: GraphRecord[]): boolean {
  return records.some((record) => firstField(record, ["node type", "edge type"]) !== undefined);
}

function extractSchemaRequests(index: GraphIndex): PageGraphNetworkRequest[] {
  const actors = requestActors(index);
  const completionsByRequestId = requestCompletionMap(index.edges);
  const requests: PageGraphNetworkRequest[] = [];

  for (const edge of index.edges) {
    if (edgeType(edge) !== "request start") continue;
    const resource = edge.target ? index.recordsById.get(edge.target) : undefined;
    if (!resource || nodeType(resource) !== "resource") continue;

    const url = firstField(resource, ["url"]);
    if (!url) continue;

    const requestId = firstField(edge, ["request id"]);
    const completion = requestId ? completionsByRequestId.get(requestId) : undefined;
    // Prefer the completion's final resource type, then the start edge.
    const rawResourceType =
      firstField(completion, ["resource type"]) ?? firstField(edge, ["resource type", "request type"]);
    requests.push({
      url,
      domain: hostnameFromUrl(url),
      resourceType: normalizePageGraphResourceType(rawResourceType ?? ""),
      // PageGraph 0.7.7 declares the request-edge "status" attribute as a
      // string and writes lifecycle tokens into it ("started" on the start
      // edge, "complete" on the completion edge, "error" on a request error),
      // never an HTTP response code. Parsing that attribute as a number would
      // publish any out-of-vocabulary value as if it were an HTTP status, so
      // the importer leaves HTTP status unavailable rather than inventing one
      // (docs/pagegraph-schema.md). The capture carries no response code
      // anywhere else either: completion edges record only response hash,
      // headers, and size.
      startedAtMs: numberField(edge, ["timestamp"]),
      requestId,
      provenance: extractSchemaRequestProvenance(edge, resource, index, actors.get(edge.id))
    });
  }

  return requests;
}

function extractSchemaRequestProvenance(
  requestStart: GraphRecord,
  resource: GraphRecord,
  index: GraphIndex,
  previous?: RequestActors
): NetworkRequestProvenance | undefined {
  const actor = requestStart.source ? index.recordsById.get(requestStart.source) : undefined;
  const attributedScript = nodeType(actor) === "script" ? actor : previous?.script;
  const injector = previous?.injector;
  const actorUrl = explicitWebUrl(actor);
  const scriptUrl = explicitWebUrl(attributedScript) ?? previous?.scriptUrl;
  const injectorUrl = explicitWebUrl(injector) ?? previous?.injectorUrl;

  const provenance: NetworkRequestProvenance = {
    graphRecordId: resource.id,
    initiatorId: actor?.id,
    initiatorType: nodeType(actor),
    initiatorUrl: actorUrl,
    initiatorDomain: hostnameFromUrl(actorUrl ?? ""),
    scriptId: firstField(attributedScript, ["script id"]) ?? attributedScript?.id,
    scriptUrl,
    scriptDomain: hostnameFromUrl(scriptUrl ?? ""),
    injectedById: injector?.id,
    injectedByUrl: injectorUrl,
    injectedByDomain: hostnameFromUrl(injectorUrl ?? "")
  };

  for (const key of Object.keys(provenance) as (keyof NetworkRequestProvenance)[]) {
    if (!provenance[key]) delete provenance[key];
  }

  return Object.keys(provenance).length > 1 ? provenance : undefined;
}

type GraphIndex = {
  recordsById: Map<string, GraphRecord>;
  edges: GraphRecord[];
};

function buildGraphIndex(records: GraphRecord[]): GraphIndex {
  const recordsById = new Map(records.map((record) => [record.id, record]));
  const edges = records.filter((record) => record.kind === "edge");
  return { recordsById, edges };
}

function requestCompletionMap(edges: GraphRecord[]): Map<string, GraphRecord> {
  const completions = new Map<string, GraphRecord>();
  for (const edge of edges) {
    const type = edgeType(edge);
    if (type !== "request complete" && type !== "request error") continue;
    const requestId = firstField(edge, ["request id"]);
    if (!requestId) continue;
    const existing = completions.get(requestId);
    if (!existing || edgeType(edge) === "request complete") {
      completions.set(requestId, edge);
    }
  }
  return completions;
}

type RequestActors = {
  script?: GraphRecord;
  injector?: GraphRecord;
  scriptUrl?: string;
  injectorUrl?: string;
};

// Use the capture's numeric sequence to order events within a millisecond.
// When that sequence is missing, keep file order for ties. An unreadable
// timestamp cannot put a DOM mutation before a request.
function eventOrder(edge: GraphRecord): number {
  const id = firstField(edge, ["id"]) ?? /^e(\d+)$/.exec(edge.id)?.[1];
  return id && /^\d+$/.test(id) && Number.isSafeInteger(Number(id)) ? Number(id) : Number.MAX_SAFE_INTEGER;
}

function orderedEdges(edges: GraphRecord[]) {
  return edges.flatMap(edge => {
    const time = graphTimestamp(edge);
    return time === undefined ? [] : [{ edge, time, order: eventOrder(edge) }];
  }).sort((a, b) => a.time - b.time || a.order - b.order);
}

function explicitWebUrl(record?: GraphRecord): string | undefined {
  const value = firstField(record, ["url"]);
  if (!value || !/^https?:\/\//i.test(value)) return undefined;
  return safeParseUrl(value)?.href;
}

// A script node often lacks a URL. Its executing element may have requested
// one resource, the same one repeatedly, or several possible resources.
// The public reader resolves only unique links. A removal simulation uses
// every plausible link and discloses ambiguity.
export function scriptResourceCandidates(records: GraphRecord[], nodes: Map<string, GraphRecord>) {
  const byUrl = new Map<string, Set<string>>();
  const byRequester = new Map<string, Set<string>>();
  const candidates = new Map<string, ReadonlySet<string>>();
  function add(map: Map<string, Set<string>>, key: string, id: string) {
    const values = map.get(key) ?? new Set<string>();
    values.add(id);
    map.set(key, values);
  }
  for (const record of records) {
    if (nodeType(record) !== "resource") continue;
    const url = explicitWebUrl(record);
    if (url) add(byUrl, url, record.id);
  }
  for (const node of records) {
    if (nodeType(node) !== "script") continue;
    const url = explicitWebUrl(node);
    if (url && byUrl.has(url)) candidates.set(node.id, byUrl.get(url)!);
  }
  for (const edge of records) {
    if (edge.source && edge.target && isScriptRequest(edge, nodes)) add(byRequester, edge.source, edge.target);
  }
  for (const edge of records) {
    if (edgeType(edge) !== "execute" || !edge.source || !edge.target) continue;
    const script = nodes.get(edge.target);
    if (nodeType(script) !== "script" || firstField(script, ["url"])) continue;
    if (firstField(script, ["script type"]) !== "external file") continue;
    const requested = byRequester.get(edge.source);
    if (requested) candidates.set(edge.target, requested);
  }
  return candidates;
}

function isScriptRequest(edge: GraphRecord, nodes: Map<string, GraphRecord>) {
  return edgeType(edge) === "request start" && edge.target && nodeType(nodes.get(edge.target)) === "resource" &&
    normalizePageGraphResourceType(firstField(edge, ["resource type", "request type"]) ?? "") === "script";
}

function requestActors(index: GraphIndex) {
  const { recordsById: nodes, edges } = index;
  const setters = new Map<string, GraphRecord>();
  const creators = new Map<string, GraphRecord>();
  const injectors = new Map<string, GraphRecord>();
  const actors = new Map<string, RequestActors>();
  // Resolve a source at execution time. The corpus simulator considers every
  // candidate, while attribution needs exactly one resource already requested.
  const byRequester = new Map<string, string | null>();
  const sources = new Map<string, string>();
  for (const { edge } of orderedEdges(edges)) {
    if (!edge.source || !edge.target) continue;
    const source = nodes.get(edge.source);
    if (!source) continue;
    const type = edgeType(edge);
    if (type === "set attribute" && /^(src|srcset|href|data|poster|action)$/i.test(firstField(edge, ["key", "attr name"]) ?? "")) {
      setters.set(edge.target, source);
    }
    if ((type === "create node" || type === "insert node") && nodeType(source) === "script") {
      creators.set(edge.target, source);
    }
    if (type !== "execute" && type !== "execute from attribute" && type !== "request start") continue;
    const origin = nodeType(source) === "script" ? source : setters.get(source.id) ?? creators.get(source.id);
    const script = nodeType(origin) === "script" ? origin : undefined;
    if (type === "request start") {
      const injector = script && injectors.get(script.id);
      actors.set(edge.id, {
        script, injector, scriptUrl: script && sources.get(script.id), injectorUrl: injector && sources.get(injector.id)
      });
      if (isScriptRequest(edge, nodes)) {
        const earlier = byRequester.get(edge.source);
        byRequester.set(edge.source, earlier === undefined || earlier === edge.target ? edge.target : null);
      }
    } else {
      injectors.set(edge.target, script ?? source);
      const resource = byRequester.get(edge.source);
      const target = nodes.get(edge.target);
      const url = resource && explicitWebUrl(nodes.get(resource));
      if (type === "execute" && url && nodeType(target) === "script" &&
          !firstField(target, ["url"]) && firstField(target, ["script type"]) === "external file") {
        sources.set(edge.target, url);
      } else {
        sources.delete(edge.target);
      }
    }
  }
  return actors;
}

/**
 * A record's own timestamp, or undefined when it has none that reads as a
 * plain non-negative decimal. Not numberField: Number reads whitespace as 0,
 * which would place an edge with a blank timestamp before every request, and
 * it also accepts forms such as 0x10 and 1e3 that no capture writes.
 */
function graphTimestamp(record: GraphRecord): number | undefined {
  const value = firstField(record, ["timestamp"]);
  if (value === undefined || !/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(value)) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function nodeType(record: GraphRecord | undefined): string | undefined {
  return firstField(record, ["node type"]);
}

function edgeType(record: GraphRecord | undefined): string | undefined {
  return firstField(record, ["edge type"]);
}

function firstUrl(record: GraphRecord | undefined): string | undefined {
  if (!record) return undefined;
  for (const [name, value] of Object.entries(record.fields)) {
    if (!/\b(url|uri|href|request|resource)\b/i.test(name)) continue;
    const direct = safeParseUrl(value);
    if (direct && (direct.protocol === "http:" || direct.protocol === "https:")) return direct.toString();
    const embedded = value.match(/https?:\/\/[^\s"'<>]+/i)?.[0];
    if (embedded) return embedded;
  }
  return undefined;
}

function firstField(record: GraphRecord | undefined, names: string[]): string | undefined {
  if (!record) return undefined;
  for (const name of names) {
    const normalized = normalizeFieldName(name);
    const value = record.fields[normalized];
    if (value !== undefined && value !== "") return value;
  }
  return undefined;
}

function numberField(record: GraphRecord, names: string[]): number | undefined {
  const value = firstField(record, names);
  if (value === undefined) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function fieldText(record: GraphRecord, names?: string[]): string {
  if (names) {
    return names.map((name) => firstField(record, [name]) ?? "").join(" ");
  }
  return Object.entries(record.fields)
    .map(([name, value]) => `${name} ${value}`)
    .join(" ");
}

/**
 * Playwright's resourceType vocabulary, the report contract for request
 * records. Values already in it pass through unchanged.
 */
const PLAYWRIGHT_RESOURCE_TYPES = new Set([
  "document",
  "stylesheet",
  "image",
  "media",
  "font",
  "script",
  "texttrack",
  "xhr",
  "fetch",
  "eventsource",
  "websocket",
  "manifest",
  "other"
]);

/**
 * Fold a PageGraph resource-type value into the report's Playwright
 * vocabulary. Real captures carry Blink's human-readable names ("Image",
 * "CSS stylesheet", "SVG document", "Raw", "Text track"); leaving them raw
 * silently degrades every type-specific consumer (filter-rule request types,
 * type filters) to "other".
 */
export function normalizePageGraphResourceType(value: string): string {
  const text = value.trim().toLowerCase();
  if (!text) return "other";
  if (PLAYWRIGHT_RESOURCE_TYPES.has(text)) return text;
  if (/stylesheet|^css$/.test(text)) return "stylesheet";
  if (/svg|image|img|icon/.test(text)) return "image";
  if (/script/.test(text)) return "script";
  if (/font/.test(text)) return "font";
  if (/xmlhttprequest|xhr|ajax|^raw$/.test(text)) return "xhr";
  if (/audio|video|media/.test(text)) return "media";
  if (/text ?track|^track$/.test(text)) return "texttrack";
  if (/manifest/.test(text)) return "manifest";
  if (/websocket/.test(text)) return "websocket";
  if (/document|frame|navigation/.test(text)) return "document";
  return "other";
}

function parseAttributes(source: string, strict = false): Record<string, string> {
  const attributes: Record<string, string> = {};
  const attributePattern = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let consumedThrough = 0;
  for (const match of source.matchAll(attributePattern)) {
    if (strict && source.slice(consumedThrough, match.index).trim() !== "") {
      throw new Error("PageGraph r2 elements contain malformed attribute syntax.");
    }
    const name = match[1];
    if (strict && Object.prototype.hasOwnProperty.call(attributes, name)) {
      throw new Error(`PageGraph r2 elements must not contain duplicate attributes (${name}).`);
    }
    attributes[name] = decodeXml(match[2] ?? match[3] ?? "", strict);
    consumedThrough = (match.index ?? 0) + match[0].length;
  }
  if (strict && source.slice(consumedThrough).replace(/\/\s*$/, "").trim() !== "") {
    throw new Error("PageGraph r2 elements contain malformed attribute syntax.");
  }
  return attributes;
}

function normalizeFieldName(name: string): string {
  return name.trim().toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
}

const XML_NAMED_ENTITIES: Readonly<Record<string, string>> = Object.freeze({
  quot: "\"",
  apos: "'",
  lt: "<",
  gt: ">",
  amp: "&"
});

/** Every reference XML can write, and a bare ampersand that is none of them. */
const XML_REFERENCE = /&(?:#([0-9]+)|#x([0-9A-Fa-f]+)|([A-Za-z_:][\w.:-]*));|&/g;

/** XML 1.0's Char production. */
function isXmlChar(codePoint: number): boolean {
  return (
    codePoint === 0x9 ||
    codePoint === 0xa ||
    codePoint === 0xd ||
    (codePoint >= 0x20 && codePoint <= 0xd7ff) ||
    (codePoint >= 0xe000 && codePoint <= 0xfffd) ||
    (codePoint >= 0x10000 && codePoint <= 0x10ffff)
  );
}

/**
 * Decode XML references in ONE pass, so "&amp;#32;" becomes the literal text
 * "&#32;" and is never decoded a second time. Numeric references are decoded
 * as XML defines them: "request&#32;start" is the same text as "request
 * start", and reading it as anything else lost the request. Strict mode
 * refuses what it cannot read (an entity outside the five XML defines, which
 * covers any a document type declares; a bare ampersand; a reference to a
 * code point XML does not allow). The legacy reader leaves those literal.
 */
function decodeXml(value: string, strict = false): string {
  return value.replace(XML_REFERENCE, (match, decimal?: string, hex?: string, name?: string) => {
    if (decimal !== undefined || hex !== undefined) {
      const codePoint = decimal !== undefined ? Number.parseInt(decimal, 10) : Number.parseInt(hex as string, 16);
      if (isXmlChar(codePoint)) return String.fromCodePoint(codePoint);
      if (strict) throw new Error(PAGEGRAPH_R2_CHARACTER_REFERENCE_REFUSAL);
      return match;
    }
    if (name !== undefined && Object.prototype.hasOwnProperty.call(XML_NAMED_ENTITIES, name)) {
      return XML_NAMED_ENTITIES[name] as string;
    }
    if (strict) throw new Error(PAGEGRAPH_R2_ENTITY_REFUSAL);
    return match;
  });
}

function stripTags(value: string): string {
  return value.replace(/<[^>]*>/g, "");
}

function hostnameFromUrl(url: string): string | undefined {
  return safeParseUrl(url)?.hostname;
}
