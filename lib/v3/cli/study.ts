import { isCaseFormat, CASE_LIMIT, openCase } from "../cases/casebook";
import { portable, type Disclosure } from "../cases/portable";
import { check, object, oneOf, text } from "../journey/shape";
import { analyze } from "../online/analysis";
import { claimChecks } from "../online/claim-check";
import { openDownload } from "../online/evidence";
import { FILE_BYTES } from "../online/protocol";
import { keyFingerprint } from "../online/signature";
import { read } from "./read";

const hash = text(/^[a-f0-9]{64}$/);
const trusted = object({ algorithm: oneOf("ECDSA-P256-SHA256"), publicKey: text(/^04[a-f0-9]{128}$/), sha256: hash });
type Input = Awaited<ReturnType<typeof read>>;
type Options = { referencesOnly?: boolean; disclosure?: Disclosure; expected?: string; checkpoint?: string; key?: string; format?: "markdown"|"json"; plan?: string };

export function options(args: string[], server = false): Options {
  const values: Options = {};
  const seen = new Set<string>();
  for (let i = 1; i < args.length; i += 2) {
    const flag = args[i], value = args[i + 1];
    check(!seen.has(flag) && value && !value.startsWith("-"));
    seen.add(flag);
    if (flag === "--expected-sha256") values.expected = hash(value.toLowerCase());
    else if (flag === "--checkpoint") values.checkpoint = hash(value.toLowerCase());
    else if (flag === "--trusted-key") values.key = value;
    else if (flag === "--disclosure" && server && value === "references") values.referencesOnly = true;
    else if (flag === "--disclosure") values.disclosure = oneOf("reduced", "cited")(value);
    else if (flag === "--format" && !server) values.format = oneOf("markdown", "json")(value);
    else if (flag === "--plan" && !server) values.plan = value;
    else throw Error("Unexpected option");
  }
  return values;
}

export function investigation(input: unknown) {
  return !!input && typeof input === "object" && ("evidence" in input ||
    "schema" in input && isCaseFormat(input.schema));
}

async function selected(file: Input, opts: Options) {
  check(!opts.plan && investigation(file.input) && (!opts.expected || opts.expected === file.sourceSha256));
  const caseFile = isCaseFormat(file.input.schema);
  check(file.size <= (caseFile ? CASE_LIMIT : FILE_BYTES));
  const book = caseFile ? await openCase(file.raw) : null;
  if (opts.checkpoint) check(book?.checkpoint === opts.checkpoint);
  const studies = book ? book.studies : [{ bundle: await openDownload(file.raw), sha256: file.sourceSha256 }];
  if (opts.key) {
    const key = trusted((await read(opts.key, 2048)).input);
    check(keyFingerprint(key.publicKey) === key.sha256);
    check(studies.every(s => s.bundle.receipt?.proof.publicKey === key.publicKey));
  }
  return { studies, pins: { issuer: !!opts.key, checkpoint: !!opts.checkpoint } };
}

export async function studyResult(file: Input, opts: Options) {
  const { studies, pins } = await selected(file, opts);
  return portable(studies, opts.disclosure ?? "reduced", pins);
}

// Resolve case history, signatures and any local pins once, before a
// client can ask questions. The dispatcher receives no study originals,
// pasted snapshots, notes, private case events, file names or keys.
export async function localProjection(file: Input, opts: Options) {
  const { studies, pins } = await selected(file, opts);
  const reviewed = studies.map(({ bundle, sha256 }) => ({ bundle, sha256, analysis: analyze(bundle) }));
  check(!opts.referencesOnly || !opts.disclosure);
  const references = opts.referencesOnly ? reviewed.map(s =>
    claimChecks(s.bundle, s.analysis).map(({ id, test }) => ({ id, test }))) : null;
  const view = portable(reviewed, opts.disclosure ?? "reduced", pins);
  const deck = view.disclosure === "cited" ? reviewed.map(s => claimChecks(s.bundle, s.analysis)) : [];
  return { view, deck, references };
}
