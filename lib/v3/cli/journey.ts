/** No experiment can be started by a file opened for inspection. The plan
 * is parsed before launch. Destinations and page content stay out of stderr. */
import { createHash } from "node:crypto";
import { open, lstat } from "node:fs/promises";
import { BROWSER_V3_SCAN_RESPONSE_MAX_BYTES } from "../../report-resource-limits";
import { parseStrictJson } from "../../strict-json";
import { findingsMarkdown, findingsV3 } from "../findings";
import { prepareInspection } from "../inspect";
import { JOURNEY, readJourney } from "../journey/evidence";
import { changesChoice, design, parsePlan, passivePlan, PLAN_LIMIT, REPORT_LIMIT, type JourneyPlan } from "../journey/plan";
import { check } from "../journey/shape";
import { LOCAL_RECORDING, recordedVisit } from "../local-recording";
import { saveLocalCase } from "./record";

type Writer = (s: string) => void;

async function read(file: string, max: number) {
  check(file && !file.startsWith("-"));
  const meta = await lstat(file);
  check(meta.isFile() && meta.size > 0 && meta.size <= max);
  const fd = await open(file,"r");
  try {
    const current = await fd.stat();
    check(current.isFile() && current.ino === meta.ino && current.dev === meta.dev && current.size === meta.size);
    const bytes = Buffer.alloc(current.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await fd.read(bytes,offset,bytes.length-offset,null);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    check(offset === meta.size);
    const data = bytes.subarray(0,offset);
    const input = parseStrictJson(new TextDecoder("utf-8",{fatal:true}).decode(data),max) as { schema?: unknown; report?: unknown };
    return { input, size: offset, sourceSha256: createHash("sha256").update(data).digest("hex") };
  } finally { await fd.close(); }
}

async function loadPlan(file: string) {
  return parsePlan((await read(file,PLAN_LIMIT)).input);
}

export async function journeyCommand(args: string[], out: Writer, err: Writer) {
  try {
    let allow = false;
    let plan: JourneyPlan | undefined;
    let destination = "";
    const urls: string[] = [];
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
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
      });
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
  try {
    let format: string | undefined;
    let expected: string | undefined;
    let plan: JourneyPlan | undefined;
    for (let i = 1; i < args.length; i += 2) {
      check(i + 1 < args.length);
      if (args[i] === "--plan" && !plan) plan = await loadPlan(args[i+1]);
      else if (args[i] === "--format" && !format) {
        format = args[i+1];
        check(format === "markdown" || format === "json");
      } else if (args[i] === "--expected-sha256" && !expected) {
        expected = args[i+1].toLowerCase();
        check(/^[a-f0-9]{64}$/.test(expected));
      } else throw new Error("Unknown option");
    }
    const {input,size,sourceSha256} = await read(args[0],BROWSER_V3_SCAN_RESPONSE_MAX_BYTES);
    check(!expected || expected === sourceSha256);
    if (input?.schema === JOURNEY) {
      check(size <= REPORT_LIMIT);
      const file = readJourney(input,plan);
      const { journeyFindings, journeyMarkdown } = await import("../journey/findings");
      const result = journeyFindings(file);
      out(format === "markdown" ? journeyMarkdown(result) + "\n\nSource SHA-256 " + sourceSha256 + "\n" :
        JSON.stringify({sourceSha256, ...result}) + "\n");
    } else {
      check(!plan && input && (input.schema === undefined || input.schema === LOCAL_RECORDING));
      const wrapped = input.schema === LOCAL_RECORDING;
      const report = prepareInspection(wrapped ? input.report : input);
      if (wrapped) recordedVisit(input,report);
      const root = wrapped ? "/report" : "";
      out(format === "markdown" ? findingsMarkdown(report).join("\n") + (wrapped ? "\nPointers start at /report.\n" : "") +
        "\nSource SHA-256 " + sourceSha256 + "\n" : JSON.stringify({sourceSha256, root, ...findingsV3(report)}) + "\n");
    }
    return 0;
  } catch {
    err("Unable to verify this input. Check the file, optional plan, output format and expected digest.\n");
    return 1;
  }
}
