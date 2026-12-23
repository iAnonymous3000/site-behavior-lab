import { parseStrictJson } from "./strict-json";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseCorrectionsLedger, type ParsedCorrectionsLedger } from "./corrections-ledger-model";
import { readManagedReport } from "./managed-report-reader";
import { parseTransparencyLog, verifyTransparencyLogChain } from "./publication-transparency-log";
import { REPORT_ID_PATTERN } from "./report-validation";
import { sha256BytesHex } from "./sha256";
import { inspectOtsProof } from "./transparency-log-anchoring";
import {
  decodeVerifyArtifact,
  readVerifyArtifactBytesWithinLimit,
  readVerifyArtifactTextWithinLimit
} from "./verify-published-report-fetch";
import { LEDGER_CURRENCY_BOUNDARY, publishedCorrectionLines } from "./verify-report-corrections";

/**
 * One command that checks a published report end to end, for a reader who
 * does not trust us.
 *
 * The verification steps already existed, spread across docs/verify-a-report.md
 * as curl, shasum, a gh artifact download, and a Python snippet. That is a
 * procedure people read and do not run. The whole claim of this project is
 * that anyone can re-derive what it publishes, and a claim nobody exercises is
 * indistinguishable from one that does not hold.
 *
 * It deliberately reuses the production managed reader rather than
 * reimplementing the checks. A second implementation would be a second
 * contract, free to disagree with the one that actually serves reports, and
 * the disagreement would surface as a reader being told their correct report
 * is invalid.
 *
 * What it proves is bounded, and the output says so. Bytes matching their
 * published digests says these are the bytes we published. It says nothing
 * about whether those bytes describe what the site did, which is a
 * methodology question, nor does it cover the Sigstore attestation over CI
 * evidence, which needs the gh CLI and stays a separate documented step.
 *
 * The exit status carries the verdict, because a script reads the status and
 * not the prose: 0 only for "Verified", 1 for "NOT VERIFIED" and for a usage
 * or read error, 2 for "Consistent". A consistent bundle is one nothing
 * outside it vouched for, and an altered report with a recomputed sidecar is
 * consistent, so that verdict must not share a status with a verified one.
 *
 * Node-only CLI: never imported by app, worker, or browser code.
 */

const DEFAULT_ORIGIN = "https://sitebehavior.org";
const FETCH_TIMEOUT_MS = 30_000;
const MAX_FETCH_BYTES = 32 * 1024 * 1024;
const LOG_PATH = "public/transparency-log.json";
const EXIT_VERIFIED = 0;
const EXIT_NOT_VERIFIED = 1;
const EXIT_CONSISTENT = 2;

type Source =
  | { readonly kind: "origin"; readonly origin: string }
  | { readonly kind: "directory"; readonly dir: string };

type Options = {
  readonly reportId: string;
  readonly source: Source;
};

type Check = { readonly ok: boolean; readonly label: string; readonly detail: string };

/** A privacy-superseded event in this clone's corrections ledger that removed the report. */
type PrivacyRemoval = {
  readonly eventId: string;
  readonly replacementReportId: string;
  readonly detailsUrl: string;
};

/**
 * Where a logged entry sits relative to the anchor rows the log file holds.
 * An anchor row names a chain head, so it covers every entry up to that head
 * and none after it. This is what the file says, not a checked witness: see
 * witnessLines.
 */
type EntryWitness =
  | {
      readonly kind: "anchored";
      readonly sequence: number;
      readonly anchorIndex: number;
      readonly entryCount: number;
      readonly head: string;
      /** Which attestation tag the stored proof's bytes hold. Never a replay of the proof. */
      readonly bitcoinAttested: boolean;
    }
  | {
      readonly kind: "unanchored";
      readonly sequence: number;
      /** Entries under the newest anchored head, or null when the log has no anchor. */
      readonly newestAnchoredEntryCount: number | null;
    };

/**
 * What the cross-check against the transparency log found. `matched` is the
 * only state in which something other than the bundle vouched for the bytes.
 */
type ChainOutcome =
  | { readonly state: "no-log" | "no-entry" | "unusable" | "mismatched"; readonly check: Check }
  | { readonly state: "matched"; readonly check: Check; readonly witness: EntryWitness };

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const checks: Check[] = [];
  const ledger = await localCorrectionsLedger();
  const privacyRemoval = privacyRemovalOf(ledger, options.reportId);
  const correctionLines = ledger === null ? null : publishedCorrectionLines(ledger, options.reportId);
  if (privacyRemoval) {
    console.log(terminalLine(`Removed for privacy: ${privacyRemoval.eventId} replaced this report with a redacted copy, ` +
      `${privacyRemoval.replacementReportId}, and removed it from the site. See ${privacyRemoval.detailsUrl}`));
  }

  // The digest is taken over the bytes as read, never over a decoded and
  // re-encoded string: a decoder that drops a byte order mark or replaces a
  // bad byte would let a changed transport copy verify as the published one.
  const reportBytes = await readArtifactBytes(options.source, `${options.reportId}.json`);
  const reportWire = decodeArtifact(reportBytes);
  checks.push({
    ok: true,
    label: "report bytes read",
    detail: `${reportBytes.byteLength} bytes`
  });

  const sidecarWire = await readArtifact(options.source, `${options.reportId}.provenance.json`);
  checks.push({ ok: true, label: "provenance sidecar read", detail: "present" });

  // The manifest is an independent statement about the same bytes, so a
  // report that matches its own sidecar but not the published index is still
  // a mismatch worth surfacing.
  const wireDigest = sha256BytesHex(reportBytes);
  const manifestDigest = await publishedWireDigest(options.source, options.reportId);
  if (manifestDigest.kind === "absent" && options.source.kind === "directory") {
    // docs/evidence-custody.md tells a reader to save the report and its
    // sidecar and re-verify them later with --from. It never tells them to save
    // reports/index.json, and the printed footer does not either, so failing
    // here made the documented custody workflow report NOT VERIFIED on an
    // untampered pair. Absent is "not checked"; a manifest that IS present and
    // disagrees still fails below.
    checks.push({
      ok: true,
      label: "wire digest vs published index",
      detail: "not checked: no reports/index.json in this directory"
    });
  } else if (manifestDigest.kind === "unlisted" && privacyRemoval) {
    // A report removed for privacy leaves the index with its bytes; the
    // transparency log below still records what was published.
    checks.push({
      ok: true,
      label: "wire digest vs published index",
      detail: `not listed: ${privacyRemoval.eventId} removed this report for privacy`
    });
  } else if (manifestDigest.kind !== "present") {
    checks.push({
      ok: false,
      label: "wire digest vs published index",
      detail: manifestDigest.kind === "unlisted" ? "this report id is not listed in reports/index.json"
        : manifestDigest.kind === "invalid" ? "invalid or ambiguous reports/index.json"
        : "reports/index.json could not be read"
    });
  } else {
    const listed = manifestDigest.digest;
    checks.push({
      ok: listed === wireDigest,
      label: "wire digest vs published index",
      detail: listed === wireDigest ? wireDigest : `index says ${listed}, these bytes are ${wireDigest}`
    });
  }

  const sidecar = parseSidecar(sidecarWire);
  const managed = readManagedReport({
    reportId: options.reportId,
    reportContents: reportWire,
    sidecarContents: sidecarWire,
    retention: sidecar ? { createdAt: sidecar.createdAt, expiresAt: null } : null
  });

  if (managed.ok) {
    checks.push({
      ok: true,
      label: "canonical digest vs sidecar",
      detail: `${sidecar?.publicDigest ?? "matched"} (${sidecar?.canonicalizationVersion ?? "canonical"})`
    });
    checks.push({
      ok: true,
      label: "schema and redaction validity",
      detail: `readable as published, redaction v${sidecar?.redactionVersion ?? "?"}`
    });
  } else if (managed.reason === "redaction-not-idempotent" && privacyRemoval) {
    // The reader refuses a report that is not a fixed point of the current
    // sanitizer only after its bytes matched the sidecar's canonical digest.
    // For a report removed for privacy that refusal is the reason it was
    // removed, not a sign of tampering.
    checks.push({
      ok: true,
      label: "canonical digest vs sidecar",
      detail: `${sidecar?.publicDigest ?? "matched"} (${sidecar?.canonicalizationVersion ?? "canonical"})`
    });
    checks.push({
      ok: true,
      label: "schema and redaction validity",
      detail: `readable as published; the current sanitizer changes it, which is why ${privacyRemoval.eventId} removed it`
    });
  } else {
    checks.push({
      ok: false,
      label: "managed report validation",
      detail: `${managed.reason}${managed.violations?.length ? `: ${managed.violations[0]}` : ""}`
    });
  }

  // The four checks above all read from ONE origin. A reader who does not trust
  // the operator gains nothing from them alone: the sidecar's publicDigest and
  // the manifest's reportWireSha256 are both derived from whatever bytes that
  // origin chose to serve, so they are trivially made mutually consistent.
  //
  // The transparency log committed in this clone is the independent
  // statement. It is a plain local file read: no network, and the reader is
  // already running this from a checkout of the repository.
  const chained = await transparencyChainCheck(options.reportId, wireDigest, sidecar?.publicDigest);
  checks.push(chained.check);

  report(options, checks, chained, correctionLines, manifestDigest.kind === "present");
  process.exitCode = checks.some((check) => !check.ok)
    ? EXIT_NOT_VERIFIED
    : chained.state === "matched"
      ? EXIT_VERIFIED
      : EXIT_CONSISTENT;
}

/**
 * This clone's corrections ledger. Like the transparency log, it is a plain
 * local file of the checkout the reader runs this from, so it is only as
 * current as that checkout, and the boundary says so.
 */
async function localCorrectionsLedger(): Promise<ParsedCorrectionsLedger | null> {
  try {
    const wire = decodeArtifact(await readFile(path.join(process.cwd(), "public", "corrections.json")));
    return parseCorrectionsLedger(parseStrictJson(wire, MAX_FETCH_BYTES));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error("Cannot read or validate the local corrections ledger (public/corrections.json).");
  }
}

/**
 * The privacy-superseded event in that ledger that removed the report, if
 * any. Without the ledger nothing is explained and a removed report's checks
 * fail as they would for any other.
 */
function privacyRemovalOf(ledger: ParsedCorrectionsLedger | null, reportId: string): PrivacyRemoval | null {
  if (ledger === null) return null;
  for (const event of ledger.entries) {
    if (event.state !== "privacy-superseded") continue;
    const position = event.reportIds.indexOf(reportId);
    const replacementReportId = event.replacementReportIds?.[position];
    if (position >= 0 && replacementReportId !== undefined) {
      return { eventId: event.eventId, replacementReportId, detailsUrl: event.detailsUrl };
    }
  }
  return null;
}

/**
 * Cross-check the computed wire digest against the committed transparency log.
 *
 * An id the chain never recorded is NOT a failure (a share-store report or
 * one newer than this clone), but it does mean provenance is unproven, so the
 * verdict must stop claiming it.
 *
 * Every anchor's proof is opened before the log is used. Chain verification
 * only checks that an anchor names a head the chain reached, so a log whose
 * entries were rewritten and whose anchor rows were then pointed at the new
 * heads, proofs untouched, recomputes cleanly. Such a row's proof still
 * commits to the head it was issued for, and opening it shows that.
 *
 * Opening a proof refuses that careless rewrite and nothing more. The head a
 * proof commits to is 32 bytes inside it, and whoever rewrites the log can
 * overwrite them, leaving the attestation tags as they were. Only replaying
 * the proof against a calendar or Bitcoin tells the two apart, and this
 * command does not do that, so no anchor it reads is a witness it checked.
 */
async function transparencyChainCheck(reportId: string, wireDigest: string, publicDigest?: string): Promise<ChainOutcome> {
  const label = "wire digest vs transparency log";
  let raw: string;
  try {
    raw = decodeArtifact(await readFile(path.join(process.cwd(), LOG_PATH)));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      return { state: "unusable", check: { ok: false, label, detail: "the committed log is unreadable" } };
    }
    return {
      state: "no-log",
      check: { ok: true, label, detail: `not checked: no ${LOG_PATH} in this working directory` }
    };
  }

  let log: ReturnType<typeof parseTransparencyLog>;
  let bitcoinAttested: boolean[];
  try {
    log = parseTransparencyLog(parseStrictJson(raw, MAX_FETCH_BYTES));
    verifyTransparencyLogChain(log);
    bitcoinAttested = log.anchors.map((anchor, index) => {
      try {
        return inspectOtsProof(Buffer.from(anchor.proof, "base64"), anchor.head).bitcoinAttestations > 0;
      } catch (error) {
        throw new Error(`anchors[${index}] does not hold a proof for the head it names: ${(error as Error).message}`);
      }
    });
  } catch (error) {
    return {
      state: "unusable",
      check: { ok: false, label, detail: `the committed log is unusable: ${(error as Error).message}` }
    };
  }

  const entry = log.entries.find((candidate) => candidate.reportId === reportId);
  if (!entry) {
    return {
      state: "no-entry",
      check: { ok: true, label, detail: "not checked: this id is not in the committed chain" }
    };
  }
  if (entry.reportWireSha256 !== wireDigest) {
    return {
      state: "mismatched",
      check: {
        ok: false,
        label,
        detail: `the chain recorded ${entry.reportWireSha256}, these bytes are ${wireDigest}`
      }
    };
  }

  if (publicDigest !== entry.publicDigest) {
    return { state: "mismatched", check: { ok: false, label, detail: "canonical digest disagrees with the committed log" } };
  }

  // Among the anchor rows whose head covers this entry, one whose proof holds
  // a Bitcoin attestation tag makes the stronger claim; within either kind
  // the earliest head would be the tightest bound on when the entry existed.
  const covering = log.anchors
    .map((anchor, index) => ({ anchor, index, attested: bitcoinAttested[index] }))
    .filter(({ anchor }) => anchor.entryCount > entry.sequence)
    .sort(
      (left, right) =>
        Number(right.attested) - Number(left.attested) ||
        left.anchor.entryCount - right.anchor.entryCount ||
        left.index - right.index
    );
  const chosen = covering[0];
  const witness: EntryWitness = chosen
    ? {
        kind: "anchored",
        sequence: entry.sequence,
        anchorIndex: chosen.index,
        entryCount: chosen.anchor.entryCount,
        head: chosen.anchor.head,
        bitcoinAttested: chosen.attested
      }
    : {
        kind: "unanchored",
        sequence: entry.sequence,
        newestAnchoredEntryCount:
          log.anchors.length === 0 ? null : Math.max(...log.anchors.map((anchor) => anchor.entryCount))
      };
  return {
    state: "matched",
    check: { ok: true, label, detail: `entry ${entry.sequence} of ${log.entries.length}` },
    witness
  };
}

/**
 * What the log's anchor rows say about the verified entry, as reader copy.
 *
 * An entry beneath a named head and one after the newest named head both
 * match the log, and only the first even claims a witness outside the log
 * file. A verdict that reads the same for both lets a log with its anchors
 * removed pass for one that has them.
 *
 * The anchored wording states a claim and never a witness. This command reads
 * the stored proof's bytes: that it is shaped like a proof for the named head,
 * and which attestation tag it holds. A rewritten log can carry proofs with
 * the rewritten heads written into them, and they read exactly the same here.
 * So every sentence says what the file holds, says that nothing checked it,
 * and names the command that does.
 */
function witnessLines(witness: EntryWitness): string {
  if (witness.kind === "unanchored") {
    return witness.newestAnchoredEntryCount === null
      ? `No external witness yet: this log holds no anchor, so nothing outside this log file\n` +
          `bounds when entry ${witness.sequence} was written.\n`
      : `No external witness yet: entry ${witness.sequence} is after the newest head an anchor in this log names ` +
          `(${witness.newestAnchoredEntryCount} entries),\n` +
          `so nothing outside this log file bounds when it was written.\n`;
  }
  const shape = witness.bitcoinAttested
    ? "with a Bitcoin attestation"
    : "with a pending calendar promise and no Bitcoin attestation";
  const extract = `  jq -r '.anchors[${witness.anchorIndex}].proof' ${LOG_PATH} | base64 -d > head.ots\n`;
  return (
    `Anchor named, not checked: anchors[${witness.anchorIndex}] in this log names the head at ` +
    `${witness.entryCount} entries, and entry ${witness.sequence} is beneath it.\n` +
    `Its stored proof is shaped like an OpenTimestamps proof for that head ${shape}.\n` +
    `Nothing here checked that proof, so it is the log's claim and not a witness. To check it:\n` +
    extract +
    (witness.bitcoinAttested ? "" : "  ots upgrade head.ots\n") +
    `  ots verify -d ${witness.head} head.ots\n`
  );
}

// Never interpret terminal controls from a report, a checkout or a path.
function terminalLine(value: string): string {
  return value.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, " ");
}

function report(
  options: Options,
  checks: readonly Check[],
  chained: ChainOutcome,
  correctionLines: readonly string[] | null,
  checkedManifest: boolean
): void {
  const where = options.source.kind === "origin" ? options.source.origin : options.source.dir;
  console.log(`\nVerifying ${options.reportId} from ${terminalLine(where)}\n`);
  for (const check of checks) {
    console.log(`  ${check.ok ? "ok  " : "FAIL"}  ${check.label.padEnd(32)} ${terminalLine(check.detail)}`);
  }
  if (!correctionLines) console.log("\nCorrections not checked. No public/corrections.json in this working directory.");
  for (const line of correctionLines ?? []) console.log("\n" + terminalLine(line));

  const failed = checks.filter((check) => !check.ok);
  if (failed.length === 0 && chained.state === "matched") {
    // The verdict names the file it leaned on and claims nothing about that
    // file's history. Whether the log was only ever appended to is a property
    // of two revisions of it, and this command reads one.
    console.log(
      "\nVerified: these bytes are exactly what this project published for this report,\n" +
        `as the transparency log in this working directory (${LOG_PATH}) records it,\n` +
        "and they are internally consistent with their own provenance sidecar.\n"
    );
    console.log(witnessLines(chained.witness));
  } else if (failed.length === 0) {
    // Every check passed, but all of them read from the same origin. Saying
    // "exactly what this project published" here would assert provenance from
    // self-consistency, which is precisely what a reader who does not trust the
    // operator cannot rely on.
    console.log(
      `\nConsistent: these bytes agree with the provenance sidecar${checkedManifest ? " and manifest" : ""} served by\n` +
        `${terminalLine(where)}. ` +
        `Provenance is NOT established: see the boundary below.\n`
    );
  } else {
    console.log(`\nNOT VERIFIED: ${failed.length} check${failed.length === 1 ? "" : "s"} failed.\n`);
  }

  // Stating the boundary is part of the result. A verifier that prints only
  // "verified" invites the reading that everything about the report is
  // settled, which is the exact overclaim this project exists to avoid.
  console.log("This command does not prove:");
  console.log("  - that the published bytes describe what the site actually did.");
  console.log("    That is a methodology question: https://sitebehavior.org/methodology/");
  console.log("  - Sigstore attestation over the CI evidence manifest.");
  console.log("    That needs the gh CLI; see docs/verify-a-report.md step 3.");
  // The transparency log binds the report bytes and the canonical digest, not
  // the sidecar. Its createdAt/writtenAt are copied from the sidecar into the
  // reader's own retention input, so a rewritten publication date verifies
  // against itself. Say so, or a green verdict reads as covering the clock.
  console.log("  - the sidecar's own timestamps (createdAt, writtenAt).");
  console.log("    The transparency log covers the report bytes and the canonical digest only;");
  console.log("    the sidecar bytes are bound only by the CI evidence manifest (steps 2 to 4 of that doc).");
  if (chained.state === "matched" || chained.state === "mismatched") {
    // The cross-check is only as good as the one file it read. A log rewritten
    // end to end recomputes cleanly, and an entry after the newest anchor has
    // nothing outside the file to contradict a rewrite.
    console.log("  - that the transparency log in this working directory is this project's log, unaltered.");
    console.log("    This command reads that one file and recomputes its chain. It does not compare the");
    console.log("    file with Git history or any other copy, and it does not replay an anchor's proof.");
  } else {
    // Advice to find a clone that lists the id is wrong under a cross-check
    // that ran and failed, and under a log that could not be read as a chain:
    // each has its own FAIL line above, and neither is a missing id.
    console.log("  - that the origin serving these bytes is the one that published them.");
    if (chained.state === "unusable") {
      console.log(`    The ${LOG_PATH} in this working directory could not be used as a chain,`);
      console.log("    so nothing above was cross-checked against it.");
    } else {
      console.log("    Nothing above cross-checked an independent record; run this from a");
      console.log(`    clone whose ${LOG_PATH} contains this report id.`);
    }
  }
  // The ledger read above is this working directory's copy, which can be
  // older than the published one.
  if (correctionLines) console.log(`  - ${LEDGER_CURRENCY_BOUNDARY}`);
  console.log("  - anything about behavior this scanner does not measure.");
  console.log("    The published boundary: https://sitebehavior.org/catalog/#coverage-boundary\n");
}

function parseArgs(argv: readonly string[]): Options {
  let reportId: string | undefined;
  let source: Source | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--from" || arg === "--origin") {
      const value = argv[++i];
      if (source || !value?.trim() || value.startsWith("-")) throw new Error("Specify exactly one source with a value.");
      if (arg === "--from") {
        source = { kind: "directory", dir: value };
      } else {
        const url = checkedUrl(value);
        if (url.pathname !== "/" || url.hash || url.search) throw new Error("--origin must contain only the origin.");
        source = { kind: "origin", origin: url.origin };
      }
    } else if (arg.startsWith("-")) {
      throw new Error("Unknown option. Usage: verify:report -- <report-id> [--origin <url> | --from <dir>]");
    } else if (reportId === undefined) reportId = arg;
    else throw new Error("Provide exactly one report id.");
  }
  if (!reportId) throw new Error("Usage: npm run verify:report -- <report-id> [--origin <url> | --from <dir>]");
  source ??= { kind: "origin", origin: DEFAULT_ORIGIN };
  if (/^https?:\/\//i.test(reportId)) {
    const url = checkedUrl(reportId);
    if (source.kind === "origin" && url.origin !== source.origin) {
      throw new Error("The link and verification origin differ. Use --origin with a trusted matching origin or --from with saved files.");
    }
    reportId = url.pathname;
  }
  const match = /^\/reports\/([0-9]{8}-[0-9a-f]{32})(?:\.json)?\/?(?:#.*)?$/.exec(reportId);
  if (match) reportId = match[1];
  if (!REPORT_ID_PATTERN.test(reportId)) throw new Error("The supplied value is not a report id (expected YYYYMMDD-<32 hex>).");
  return { reportId, source };
}

function checkedUrl(value: string): URL {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error("Expected an absolute URL."); }
  if (url.username || url.password || !(url.protocol === "https:" ||
      (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))) {
    throw new Error("Origin must be https, or a localhost address for testing, without credentials.");
  }
  return url;
}

async function readArtifact(source: Source, filename: string): Promise<string> {
  return decodeArtifact(await readArtifactBytes(source, filename));
}

async function readArtifactBytes(source: Source, filename: string): Promise<Uint8Array> {
  if (source.kind === "directory") {
    try {
      return new Uint8Array(await readFile(path.join(source.dir, filename)));
    } catch {
      throw new Error(`Cannot read ${filename} in the selected directory.`);
    }
  }
  return fetchBytes(`${source.origin}/reports/${filename}`);
}

// A decode failure surfaces as the decoder's own error, as a failed read does.
function decodeArtifact(bytes: Uint8Array): string {
  return decodeVerifyArtifact(bytes);
}

// An offline pair may omit the index. Only a well-formed index can say a
// privacy-removed ID is absent. A failed fetch or parse never earns that exception.
type ManifestLookup =
  | { kind: "absent" | "unreadable" | "invalid" | "unlisted" }
  | { kind: "present"; digest: string };

async function publishedWireDigest(source: Source, reportId: string): Promise<ManifestLookup> {
  let wire: string;
  try {
    wire = source.kind === "directory"
      ? decodeArtifact(await readFile(path.join(source.dir, "index.json")))
      : await fetchText(`${source.origin}/reports/index.json`);
  } catch (error) {
    if (source.kind === "directory" && (error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "absent" };
    return { kind: "unreadable" };
  }
  try {
    const manifest = parseStrictJson(wire, MAX_FETCH_BYTES) as { reports?: unknown };
    if (!Array.isArray(manifest?.reports)) return { kind: "invalid" };
    const ids = new Set<string>();
    let digest: string | undefined;
    for (const row of manifest.reports) {
      if (typeof row?.id !== "string" || !REPORT_ID_PATTERN.test(row.id) || ids.has(row.id) ||
          typeof row.reportWireSha256 !== "string" || !/^[0-9a-f]{64}$/.test(row.reportWireSha256)) {
        return { kind: "invalid" };
      }
      ids.add(row.id);
      if (row.id === reportId) digest = row.reportWireSha256;
    }
    return digest ? { kind: "present", digest } : { kind: "unlisted" };
  } catch {
    return { kind: "invalid" };
  }
}

async function fetchText(url: string): Promise<string> {
  return fetchArtifact(url, readVerifyArtifactTextWithinLimit);
}

async function fetchBytes(url: string): Promise<Uint8Array> {
  return fetchArtifact(url, readVerifyArtifactBytesWithinLimit);
}

async function fetchArtifact<T>(
  url: string,
  read: (response: Response, url: string, maxBytes: number) => Promise<T>
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(url, { signal: controller.signal, redirect: "error" });
    if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}.`);
    return await read(response, url, MAX_FETCH_BYTES);
  } finally {
    clearTimeout(timer);
  }
}

function parseSidecar(
  wire: string
): { createdAt: string; publicDigest: string; canonicalizationVersion: string; redactionVersion: number } | null {
  try {
    const value = JSON.parse(wire) as Record<string, unknown>;
    if (
      typeof value.createdAt === "string" &&
      typeof value.publicDigest === "string" &&
      typeof value.canonicalizationVersion === "string" &&
      typeof value.redactionVersion === "number"
    ) {
      return {
        createdAt: value.createdAt,
        publicDigest: value.publicDigest,
        canonicalizationVersion: value.canonicalizationVersion,
        redactionVersion: value.redactionVersion
      };
    }
  } catch {
    // The managed reader owns the authoritative refusal; this is display only.
  }
  return null;
}

main().catch((error) => {
  console.error(terminalLine(error instanceof Error ? error.message : "Verification failed."));
  process.exit(1);
});
