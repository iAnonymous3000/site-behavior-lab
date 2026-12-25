import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSyncBounded } from "./bounded-spawn";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ScriptExports = Record<string, (...args: any[]) => any>;
const nativeImport = new Function("specifier", "return import(specifier)") as (
  specifier: string
) => Promise<ScriptExports>;

function script(name: string) {
  return nativeImport(pathToFileURL(path.join(process.cwd(), "scripts", name)).href);
}

test("the lifecycle validator flags the exact observed defect: 7-day and 8-day rules racing", async () => {
  const { validateReportsLifecycleRules } = await script("r2-lifecycle-lib.mjs");
  const day = 86_400;

  const conflicting = validateReportsLifecycleRules([
    {
      id: "reports-retention-backstop-8d",
      enabled: true,
      conditions: { prefix: "reports/" },
      deleteObjectsTransition: { condition: { type: "Age", maxAge: 8 * day } }
    },
    {
      id: "stale-7d-rule",
      enabled: true,
      conditions: { prefix: "reports/" },
      deleteObjectsTransition: { condition: { type: "Age", maxAge: 7 * day } }
    }
  ]);
  assert.equal(conflicting.ok, false);
  assert.equal(conflicting.violations.some((violation: string) => /2 enabled deletion rules/.test(violation)), true);
  assert.equal(conflicting.violations.some((violation: string) => /7 days/.test(violation)), true);

  const healthy = validateReportsLifecycleRules([
    {
      id: "reports-retention-backstop-8d",
      enabled: true,
      conditions: { prefix: "reports/" },
      deleteObjectsTransition: { condition: { type: "Age", maxAge: 8 * day } }
    },
    {
      id: "multipart-abort",
      enabled: true,
      conditions: { prefix: "" },
      abortMultipartUploadsTransition: { condition: { type: "Age", maxAge: day } }
    },
    {
      id: "v2-shadow-drain",
      enabled: true,
      conditions: { prefix: "v2-shadow/" },
      deleteObjectsTransition: { condition: { type: "Age", maxAge: 30 * day } }
    }
  ]);
  assert.equal(healthy.ok, true, healthy.violations.join("; "));
  assert.deepEqual(healthy.observed.map((rule: { id: string }) => rule.id), [
    "reports-retention-backstop-8d"
  ]);

  const missing = validateReportsLifecycleRules([]);
  assert.equal(missing.ok, false);
  assert.equal(missing.violations.some((violation: string) => /no enabled reports\//.test(violation)), true);

  const blanket = validateReportsLifecycleRules([
    {
      id: "delete-everything-fast",
      enabled: true,
      conditions: { prefix: "" },
      deleteObjectsTransition: { condition: { type: "Age", maxAge: 2 * day } }
    }
  ]);
  assert.equal(blanket.ok, false, "an all-objects deletion rule shorter than the backstop must fail");

  for (const prefix of ["reports/tmp/", "report", ""]) {
    const intersecting = validateReportsLifecycleRules([
      {
        id: "reports-retention-backstop-8d",
        enabled: true,
        conditions: { prefix: "reports/" },
        deleteObjectsTransition: {
          condition: { type: "Age", maxAge: 8 * day }
        }
      },
      {
        id: `intersecting-${prefix || "bucket-wide"}`,
        enabled: true,
        conditions: { prefix },
        deleteObjectsTransition: {
          condition: { type: "Age", maxAge: 30 * day }
        }
      }
    ]);
    assert.equal(
      intersecting.ok,
      false,
      `${JSON.stringify(prefix)} must not share deletion authority over reports/`
    );
    assert.match(
      intersecting.violations.join(" "),
      /intersects reports\//
    );
  }

  const childOnly = validateReportsLifecycleRules([
    {
      id: "child-is-not-the-backstop",
      enabled: true,
      conditions: { prefix: "reports/tmp/" },
      deleteObjectsTransition: {
        condition: { type: "Age", maxAge: 8 * day }
      }
    }
  ]);
  assert.equal(childOnly.ok, false);
  assert.match(
    childOnly.violations.join(" "),
    /exact reports\/ prefix/
  );
});

test("the lifecycle receipt authenticates exact source bytes and every derived field", async () => {
  const {
    buildR2LifecycleReadbackReceipt,
    validateR2LifecycleReadbackReceipt
  } = await script("r2-lifecycle-lib.mjs");
  const sourceBytes = `${JSON.stringify({
    success: true,
    result: {
      rules: [
        {
          id: "reports-retention-backstop-8d",
          enabled: true,
          conditions: { prefix: "reports/" },
          deleteObjectsTransition: {
            condition: { type: "Age", maxAge: 8 * 86_400 }
          }
        }
      ]
    },
    errors: [],
    messages: []
  })}\n`;
  const receipt = buildR2LifecycleReadbackReceipt({
    bucket: "site-behavior-lab-reports",
    source: "cloudflare-api",
    recordedAt: "2026-08-01T12:00:00.000Z",
    sourceBytes
  });
  const verdict = validateR2LifecycleReadbackReceipt(receipt);
  assert.equal(verdict.ok, true, verdict.problems.join("; "));
  assert.equal(receipt.ok, false, "v3 backstops are missing");
  assert.equal(receipt.receiptVersion, 3);
  assert.match(verdict.bindings.sourceArtifactDigest, /^[0-9a-f]{64}$/);
  assert.match(verdict.bindings.receiptDigest, /^[0-9a-f]{64}$/);

  const forgedRules = structuredClone(receipt);
  forgedRules.rules = [];
  assert.match(
    validateR2LifecycleReadbackReceipt(forgedRules).problems.join(" "),
    /authenticated source bytes/
  );

  const forgedVerdict = structuredClone(receipt);
  forgedVerdict.ok = true;
  assert.match(
    validateR2LifecycleReadbackReceipt(forgedVerdict).problems.join(" "),
    /ok must exactly match/
  );

  const forgedSource = structuredClone(receipt);
  forgedSource.sourceArtifact.data = Buffer.from("{}\n").toString("base64");
  assert.match(
    validateR2LifecycleReadbackReceipt(forgedSource).problems.join(" "),
    /byteLength|digest|cannot be verified/
  );

  const forgedDigest = structuredClone(receipt);
  forgedDigest.receiptDigest = "f".repeat(64);
  assert.match(
    validateR2LifecycleReadbackReceipt(forgedDigest).problems.join(" "),
    /bind the exact canonical receipt/
  );
});

test("the lifecycle capture uses an exact local CLI and bounded no-redirect atomic I/O", () => {
  const source = readFileSync(
    path.join(process.cwd(), "scripts", "r2-lifecycle-readback.mjs"),
    "utf8"
  );
  assert.doesNotMatch(source, /execFileSync\(\s*["']npx["']/);
  assert.match(
    source,
    /node_modules["'],\s*["']\.bin["'],\s*["']wrangler["']/
  );
  assert.match(source, /timeout:\s*OPERATION_TIMEOUT_MS/);
  assert.match(source, /maxBuffer:\s*R2_LIFECYCLE_SOURCE_MAX_BYTES/);
  assert.match(source, /withHttpOperationDeadline/);
  assert.match(source, /redirect:\s*["']error["']/);
  assert.match(source, /writeExclusiveAtomic/);
});

test("Wrangler rule blocks retain every action and refuse incomplete or ambiguous input", async () => {
  const { rulesFromWranglerText, validateV3LifecycleRules } = await script("r2-lifecycle-lib.mjs");
  const block = (name: string, prefix: string, action = "Expire objects after 8 days") =>
    `name: ${name}\nenabled: Yes\nprefix: ${prefix}\naction: ${action}\n`;
  const rules = block("docs", "v3/reports/", "Expire objects after 8 days, Transition to Infrequent Access on 2027-03-01, Abort incomplete multipart uploads after 1 days") +
    block("pdf", "v3/pdfs/") + block("idle", "(all prefixes)", "(none)");
  const parsed = rulesFromWranglerText(rules);
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].deleteObjectsTransition.condition.maxAge, 8 * 86400);
  assert.equal(parsed[0].storageClassTransitions[0].condition.date, "2027-03-01");
  assert.equal(parsed[0].abortMultipartUploadsTransition.condition.maxAge, 86400);
  assert.equal(parsed[2].conditions.prefix, "");
  assert.equal(validateV3LifecycleRules(parsed).ok, true);
  assert.equal(validateV3LifecycleRules(rulesFromWranglerText(rules + block("all", "(all prefixes)", "Expire objects on 2027-01-01"))).ok, false);
  for (const broken of [
    block("", "(all prefixes)", "Expire objects after 1 day") + rules,
    "prefix: reports/\n" + rules, "action: (none)\n" + rules, "enabled: Yes\n" + rules,
    "name: incomplete\n" + rules, rules.replace("Yes", "unknown"), rules.replace("Yes", "Yes\nenabled: No"),
    rules.replace("2027-03-01", "2027-02-29"), rules.replace("8 days", "8 days, Expire objects after 1 day"),
    rules.replace("(none)", "unknown")
  ]) assert.throws(() => rulesFromWranglerText(broken));
});

test("the saved lifecycle verdict agrees with the exit status and a v2 file keeps its original verdict", async t => {
  const root = mkdtempSync(path.join(tmpdir(), "sbl-lifecycle-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { validateR2LifecycleReadbackReceipt } = await script("r2-lifecycle-lib.mjs");
  const { canonicalEvidenceDigest } = await script("operator-evidence-common.mjs");
  const cli = pathToFileURL(path.resolve("scripts/r2-lifecycle-readback.mjs")).href;
  const run = (scopes: string[], file: string, token = "synthetic") => {
    const rules = scopes.map((prefix, index) => ({
      id: "rule-" + index, conditions: { prefix }, enabled: true,
      deleteObjectsTransition: { condition: { type: "Age", maxAge: 8 * 86400 } }
    }));
    return spawnSyncBounded(process.execPath, ["--input-type=module", "-e", `
      globalThis.fetch = async (url, options) => {
        if (options.redirect !== "error") throw new Error("missing redirect guard");
        return Response.json({success:true, result:{rules:${JSON.stringify(rules)}}});
      };
      process.argv = [process.execPath, "fixture", ${JSON.stringify(file)}];
      await import(${JSON.stringify(cli)});
    `], { cwd: root, encoding: "utf8", env: { CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: "fixture" } });
  };
  const legacy = ["reports/"];
  const full = [...legacy, "v3/reports/", "v3/pdfs/"];
  const blocked = run(legacy, "bad.json");
  assert.equal(blocked.status, 1, blocked.stderr);
  assert.match(blocked.stdout, /Overall result FAIL/);
  const bad = JSON.parse(readFileSync(path.join(root, "bad.json"), "utf8"));
  assert.equal(bad.ok, false);
  assert.equal(bad.violations.length, 2);
  assert.equal(validateR2LifecycleReadbackReceipt(bad).ok, true);
  const historic = { ...bad, receiptVersion: 2, ok: true, violations: [] };
  delete historic.receiptDigest;
  historic.receiptDigest = canonicalEvidenceDigest(historic);
  assert.equal(validateR2LifecycleReadbackReceipt(historic).ok, true);
  const passed = run(full, "ok.json");
  assert.equal(passed.status, 0, passed.stderr);
  assert.match(passed.stdout, /Overall result PASS/);
  const file = path.join(root, "ok.json");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).ok, true);
  assert.equal(run(legacy, "ok.json").status, 1);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).ok, true);
  const malformed = run(full, "private.json", "private-canary\ninvalid");
  assert.equal(malformed.status, 1);
  assert.match(malformed.stderr, /invalid header value/);
  assert.doesNotMatch(malformed.stderr + malformed.stdout, /private-canary/);
});
