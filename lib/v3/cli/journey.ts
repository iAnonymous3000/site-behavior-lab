/** No experiment can be started by a file opened for inspection. The plan
 * is parsed before launch. Destinations and page content stay out of stderr. */
import { CASE_LIMIT } from "../cases/casebook";
import { portableMarkdown } from "../cases/portable";
import { investigation, options, studyResult } from "./study";
import { read } from "./read";
import { BROWSER_V3_SCAN_RESPONSE_MAX_BYTES } from "../../report-resource-limits";
import { findingsMarkdown, findingsV3 } from "../findings";
import { prepareInspection } from "../inspect";
import { JOURNEY, LEGACY_JOURNEY, readJourney } from "../journey/evidence";
import { changesChoice, design, parsePlan, passivePlan, PLAN_LIMIT, REPORT_LIMIT, type JourneyPlan } from "../journey/plan";
import { check } from "../journey/shape";
import { LOCAL_RECORDING, recordedVisit } from "../local-recording";
import { saveLocalCase } from "./record";
import { experiment, readActions } from "../actions/protocol";

type Writer = (s: string) => void;

async function loadPlan(file: string) {
  return parsePlan((await read(file,PLAN_LIMIT)).input);
}

export async function journeyCommand(args: string[], out: Writer, err: Writer, signal: AbortSignal) {
  try {
    let allow = false;
    let plan: JourneyPlan | undefined;
    let destination = "";
    const urls: string[] = [];
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg === "--plan" || arg === "--output") check(args[i + 1] && !args[i + 1].startsWith("-"));
      if (arg === "--plan" && !plan) plan = await loadPlan(args[++i]);
      else if (arg === "--allow-choices" && !allow) allow = true;
      else if (arg === "--output" && !destination) destination = args[++i];
      else if (!arg.startsWith("-")) urls.push(arg);
      else throw new Error("Unknown option");
    }
    check(destination && !destination.startsWith("-") && destination.endsWith(".json"));
    check(plan ? !urls.length : urls.length > 0);
    const study = plan ?? passivePlan(urls);
    if (study.variants.some(changesChoice) && !allow) {
      err("This plan changes privacy choices in disposable profiles. Saving may confirm other defaults. Review the plan and pass --allow-choices to run it.\n");
      return 1;
    }
    const schedule = design(study.variants,study.rounds,study.pages.length);
    const total = schedule.reduce((sum,item) => sum + item.steps.length,0);
    return saveLocalCase(destination,out,err,async () => {
      const { runJourney } = await import("../journey/run");
      err("Starting " + total + " local visits in " + schedule.length + " fresh profiles.\n");
      let finished = 0;
      const file = await runJourney(study,allow,o => {
        err("Visit " + (++finished) + "/" + total + " · " + o.role + " · " +
          (o.gaps.length ? "check " + o.gaps.join(", ") : "observed") + "\n");
      },signal);
      const bytes = Buffer.from(JSON.stringify(file) + "\n");
      check(bytes.length <= REPORT_LIMIT);
      const incomplete = file.profiles.flatMap(p => p.visits).filter(o => o.gaps.length).length;
      return {bytes, incomplete: incomplete > 0,
        summary: total + " planned visits. " + incomplete + " with gaps. Review conditions before comparing.\n"};
    });
  } catch {
    err("Use sbl journey <same-origin HTTPS pages> or --plan <plan.json>, then --output <new-file.json>. Check the plan and page limits.\n");
    return 1;
  }
}

export async function findingsCommand(args: string[], out: Writer, err: Writer) {
  let opts: ReturnType<typeof options>;
  try {
    opts = options(args);
  } catch {
    err("Invalid findings options. Check for an unknown, repeated or missing option or value.\n");
    return 1;
  }
  try {
    const { expected, format } = opts;
    const file = await read(args[0], CASE_LIMIT);
    const { input, size, sourceSha256 } = file;
    if (expected && expected !== sourceSha256) {
      err("The input SHA-256 does not match the supplied digest.\n");
      return 1;
    }
    if (input?.schema === experiment) {
      check(size <= REPORT_LIMIT && opts.plan && !opts.key && !opts.checkpoint && !opts.disclosure);
      const { loadActionPlan } = await import("./actions");
      const { actionFindings, actionMarkdown } = await import("../actions/findings");
      const result = actionFindings(readActions(input, await loadActionPlan(opts.plan)), sourceSha256);
      out(format === "markdown" ? actionMarkdown(result) : JSON.stringify(result) + "\n");
      return 0;
    }
    if (investigation(input)) {
      const result = await studyResult(file, opts);
      out(format === "markdown" ? portableMarkdown(result) : JSON.stringify(result) + "\n");
      return 0;
    }
    check(size <= BROWSER_V3_SCAN_RESPONSE_MAX_BYTES && !opts.key && !opts.checkpoint && !opts.disclosure);
    const plan = opts.plan ? await loadPlan(opts.plan) : undefined;
    if (input?.schema === JOURNEY || input?.schema === LEGACY_JOURNEY) {
      check(size <= REPORT_LIMIT);
      const file = readJourney(input,plan);
      const { journeyFindings, journeyMarkdown } = await import("../journey/findings");
      const result = journeyFindings(file);
      out(format === "markdown" ? journeyMarkdown(result) + "\n\nSource SHA-256 " + sourceSha256 + "\n" :
        JSON.stringify({sourceSha256, ...result}) + "\n");
    } else {
      check(!plan && input && (input.schema === undefined || input.schema === LOCAL_RECORDING));
      const wrapped = input.schema === LOCAL_RECORDING;
      const report = wrapped ? prepareInspection(input.report) : prepareInspection(input, sourceSha256);
      if (wrapped) recordedVisit(input,report);
      const root = wrapped ? "/report" : "";
      out(format === "markdown" ? findingsMarkdown(report).join("\n") + (wrapped ? "\nPointers start at /report.\n" : "") +
        "\nSource SHA-256 " + sourceSha256 + "\n" : JSON.stringify({sourceSha256, root, ...findingsV3(report)}) + "\n");
    }
    return 0;
  } catch {
    err("Unable to verify this input. Check the file, plan, format, disclosure and independent pins.\n");
    return 1;
  }
}
