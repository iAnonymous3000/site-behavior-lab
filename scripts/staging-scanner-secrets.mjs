import { spawnSync } from "node:child_process";
import { constants } from "node:fs";
import { mkdtemp, open, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setImmediate } from "node:timers/promises";
import { parseStrictJson } from "../lib/strict-json.ts";
import { ACCOUNT_ID } from "./published-container-lib.mjs";

const LIMIT = 32 * 1024;
const NAMES = [
  "SITE_BEHAVIOR_LAB_SCAN_ACCESS_TOKEN",
  "SITE_BEHAVIOR_LAB_DURABLE_JOBS_INTERNAL_TOKEN",
  "SITE_BEHAVIOR_LAB_DURABLE_REPLAY_FAULT_TOKEN",
  "SITE_BEHAVIOR_LAB_DURABLE_JOBS_KEY",
  "SITE_BEHAVIOR_LAB_R2_ENDPOINT",
  "SITE_BEHAVIOR_LAB_R2_ACCESS_KEY_ID",
  "SITE_BEHAVIOR_LAB_R2_SECRET_ACCESS_KEY"
];

function exactNames(names) {
  return Array.isArray(names) && names.length === NAMES.length && NAMES.every(name => names.includes(name));
}

function outsideCheckout(location) {
  const relative = path.relative(process.cwd(), location);
  return relative === ".." || relative.startsWith(".." + path.sep);
}

async function readPrivateInput(filename) {
  if (path.extname(filename) !== ".json" || !outsideCheckout(await realpath(filename))) {
    throw new Error("Use a private .json file outside the checkout.");
  }
  const input = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await input.stat();
    if (!stat.isFile() || stat.uid !== process.getuid() || stat.nlink !== 1 ||
        (stat.mode & 0o7777) !== 0o600 || stat.size < 1 || stat.size > LIMIT) {
      throw new Error("Staging secrets require a private, owner-only 0600 regular file up to 32 KiB.");
    }
    const buffer = Buffer.alloc(stat.size + 1);
    if ((await input.read(buffer)).bytesRead !== stat.size) throw new Error("Staging secrets changed during read.");
    const data = parseStrictJson(new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, stat.size)), LIMIT);
    if (!data || !exactNames(Object.keys(data)) || Object.values(data).some(value => typeof value !== "string")) {
      throw new Error("Provide exactly the seven staging scanner secrets.");
    }
    const [scan, internal, fault, key, endpoint, access, secret] = NAMES.map(name => data[name]);
    const bytes = Buffer.from(key, "base64url");
    if (![scan, internal, fault].every(token => /^[!-~]{32,4096}$/.test(token)) ||
        new Set(Object.values(data)).size !== NAMES.length ||
        bytes.length !== 32 || bytes.toString("base64url") !== key ||
        endpoint !== "https://" + ACCOUNT_ID + ".r2.cloudflarestorage.com" ||
        !/^[a-f0-9]{32}$/.test(access) || !/^[a-f0-9]{64}$/.test(secret)) {
      throw new Error("Invalid staging scanner token, encryption key or R2 configuration.");
    }
    return data;
  } finally {
    await input.close();
  }
}

// Only expose process status. Even sanitized provider output may echo a value.
function failedChild(result) {
  if (result.error) return /^[A-Z0-9_]{1,32}$/.test(result.error.code) ? result.error.code : "spawn error";
  if (result.signal) return result.signal;
  if (result.status !== 0) return "exit " + result.status;
  return null;
}

export async function prepareStagingScanner(config, filename) {
  const route = config.routes?.[0];
  if (config.name !== "site-behavior-lab-scanner-staging" ||
      (config.account_id !== undefined && config.account_id !== ACCOUNT_ID) ||
      config.workers_dev !== false || config.preview_urls !== false || config.route !== undefined ||
      config.routes?.length !== 1 || route?.pattern !== "scan-staging.sitebehavior.org/*" ||
      route.zone_name !== "sitebehavior.org" || Object.keys(route).length !== 2 ||
      config.vars?.SITE_BEHAVIOR_LAB_DEPLOYMENT_ENVIRONMENT !== "staging" ||
      config.vars.SITE_BEHAVIOR_LAB_ALLOW_UNAUTHENTICATED_SCANS !== "0" ||
      config.vars.SITE_BEHAVIOR_LAB_DURABLE_JOBS_COORDINATOR_URL !== "https://scan-staging.sitebehavior.org" ||
      config.containers?.length !== 1 ||
      config.containers[0].name !== "site-behavior-lab-scanner-staging-container" ||
      config.vars.SITE_BEHAVIOR_LAB_R2_BUCKET !== "site-behavior-lab-reports-staging" ||
      !exactNames(config.secrets?.required) || NAMES.some(name => Object.hasOwn(config.vars, name))) {
    throw new Error("Unexpected staging scanner target or secret bindings.");
  }
  const data = await readPrivateInput(filename);
  return {
    async deployAndVerify(wrangler, configPath) {
      if (!process.env.CLOUDFLARE_API_TOKEN?.trim()) {
        throw new Error("Provide the scoped staging deployer token in CLOUDFLARE_API_TOKEN.");
      }
      // Wrangler reopens its input. Give it a private snapshot of just the validated strings.
      const base = await realpath(tmpdir());
      if (!outsideCheckout(base)) throw new Error("Use a temporary directory outside the checkout.");
      // The foreground group also signals Wrangler. Give its synchronous
      // call time to return and keep the parent alive through snapshot removal.
      let interruption;
      const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
      const record = signal => { interruption ??= signal; };
      const checkInterrupted = () => {
        if (interruption) throw new Error(`Staging interrupted (${interruption}). Reconcile staging before cleanup.`);
      };
      const checkAfterChild = async () => {
        // A single immediate can run before the poll phase that delivers
        // a signal queued while spawnSync blocked the event loop.
        await setImmediate();
        await setImmediate();
        checkInterrupted();
      };
      for (const signal of signals) process.on(signal, record);
      let directory;
      try {
        directory = await mkdtemp(path.join(base, "sbl-scanner-"));
        const snapshot = path.join(directory, "secrets.json");
        await writeFile(snapshot, JSON.stringify(data), { flag: "wx", mode: 0o600 });
        // Avoid implicit .env files and CI overrides of the Worker or API origin.
        const empty = path.join(directory, "empty.env");
        await writeFile(empty, "", { flag: "wx", mode: 0o600 });
        const target = ["-c", configPath, "--env-file", empty];
        const env = {
          HOME: process.env.HOME, PATH: process.env.PATH, TMPDIR: base,
          CLOUDFLARE_API_TOKEN: process.env.CLOUDFLARE_API_TOKEN,
          CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID, WRANGLER_LOG_SANITIZE: "true",
          WRANGLER_LOG_PATH: path.join(directory, "wrangler.log"), WRANGLER_SEND_METRICS: "false"
        };
        // Do not forward provider errors, which can include input or response bodies.
        checkInterrupted();
        const deploy = spawnSync(process.execPath, [wrangler, "deploy", ...target, "--secrets-file", snapshot],
          { env, stdio: "ignore" });
        await checkAfterChild();
        const failure = failedChild(deploy);
        if (failure) {
          throw new Error(`Scanner deployment failed (${failure}). Stop and reconcile staging resources before cleanup.`);
        }
        const list = spawnSync(process.execPath, [wrangler, "secret", "list", "--format", "json", ...target],
          { env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 60_000, maxBuffer: LIMIT });
        await checkAfterChild();
        const readbackFailure = failedChild(list);
        let rows;
        if (!readbackFailure) {
          try { rows = parseStrictJson(list.stdout, LIMIT); } catch { /* Never echo malformed output. */ }
        }
        if (!Array.isArray(rows) || !exactNames(rows.map(row => row?.name)) ||
            rows.some(row => row.type !== "secret_text")) {
          throw new Error(`Staging secret readback failed (${readbackFailure ?? "unexpected bindings"}). Start cleanup without submitting scans.`);
        }
      } finally {
        try {
          if (directory) await rm(directory, { recursive: true, force: true });
        } finally {
          for (const signal of signals) process.off(signal, record);
        }
      }
      checkInterrupted();
      console.log("Verified the seven staging scanner secret bindings.");
    }
  };
}
