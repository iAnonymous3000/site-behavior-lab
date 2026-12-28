import { check } from "../journey/shape";
import { PLAN_LIMIT, REPORT_LIMIT } from "../journey/plan";
import { isFixture, parseActionPlan } from "../actions/protocol";
import { read } from "./read";
import { saveLocalCase } from "./record";

type Writer = (s: string) => void;
export async function loadActionPlan(path: string) {
  return parseActionPlan((await read(path, PLAN_LIMIT)).input);
}

export async function actionsCommand(args: string[], out: Writer, err: Writer, signal: AbortSignal) {
  try {
    const flags = new Set<string>();
    let source = "", destination = "";
    for (let i = 0; i < args.length; i++) {
      const flag = args[i];
      check(!flags.has(flag));
      flags.add(flag);
      if (flag === "--plan" || flag === "--output") {
        const value = args[++i];
        check(value && !value.startsWith("-"));
        if (flag === "--plan") source = value;
        else destination = value;
      } else check(["--allow-actions", "--allow-choices", "--allow-loopback"].includes(flag));
    }
    check(source && destination.endsWith(".json"));
    const plan = await loadActionPlan(source);
    const allow = { actions: flags.has("--allow-actions"), choices: flags.has("--allow-choices"),
      loopback: flags.has("--allow-loopback") };
    if (!allow.actions || (plan.consent && !allow.choices) || isFixture(plan) !== allow.loopback) {
      err("Review the plan and permission for every action. Use --allow-actions, also --allow-choices for accept and reject, and --allow-loopback only for your local fixture.\n");
      return 1;
    }
    return saveLocalCase(destination, out, err, async () => {
      const { runActions } = await import("../actions/run");
      const file = await runActions(plan, allow, signal);
      const bytes = Buffer.from(JSON.stringify(file) + "\n");
      check(bytes.length <= REPORT_LIMIT);
      const steps = file.profiles.flatMap(p => p.visits);
      const gaps = steps.filter(v => v.gap).length;
      return { bytes, incomplete: gaps > 0, summary: steps.length + " planned steps. " + gaps + " incomplete or skipped.\n" };
    });
  } catch {
    err("Check the action plan, permissions and destination. Use sbl actions --plan <plan.json> --allow-actions --output <new-file.json>.\n");
    return 1;
  }
}
