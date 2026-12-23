import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { spawnSyncBounded } from "./bounded-spawn";

test("production health wires a separately authenticated fixed-prefix R2 deletion proof", async () => {
  const [workflow, smoke] = await Promise.all([
    readFile(".github/workflows/production-health.yml", "utf8"),
    readFile("scripts/smoke-production-r2-delete.mjs", "utf8")
  ]);

  assert.match(workflow, /PRODUCTION_R2_DELETE_CANARY_URL: \$\{\{ vars\.PRODUCTION_R2_DELETE_CANARY_URL \}\}/);
  assert.match(workflow, /PRODUCTION_R2_DELETE_CANARY_TOKEN: \$\{\{ secrets\.PRODUCTION_R2_DELETE_CANARY_TOKEN \}\}/);
  assert.match(workflow, /node scripts\/smoke-production-r2-delete\.mjs/);
  assert.match(workflow, /R2 write\/read\/delete canary/);

  assert.match(smoke, /endpoint\.protocol !== "https:"/);
  assert.match(smoke, /authorization: `Bearer \$\{token\}`/);
  assert.match(smoke, /result\?\.keyPrefix !== "health\/r2-delete-canary\/"/);
  assert.match(smoke, /result\?\.deleted !== true/);
  assert.doesNotMatch(smoke, /console\.(?:log|error)\([^\n]*token/);
});

test("the R2 monitor accepts only proof of all three operations in the isolated prefix", () => {
  const stub = `
    globalThis.fetch = async (url, init) => {
      const scenario = process.env.SCENARIO;
      if (String(url) !== "https://canary.invalid/run" || init.method !== "POST" ||
          init.headers.authorization !== "Bearer " + process.env.PRODUCTION_R2_DELETE_CANARY_TOKEN ||
          init.redirect !== "error" || !init.signal) throw Error("wrong canary request");
      const proof = {
        ok: true, status: "passed", scope: "r2-write-read-delete", keyPrefix: "health/r2-delete-canary/",
        created: true, readBack: true, deleted: true, detail: "private-canary"
      };
      if (scenario === "prefix") proof.keyPrefix = "reports/";
      if (scenario === "deleted" || scenario === "created" || scenario === "readBack") proof[scenario] = false;
      if (scenario === "text") return new Response("private-canary");
      return Response.json(proof, { status: scenario === "unavailable" ? 503 : 200 });
    };
  `;
  for (const scenario of ["valid", "deleted", "readBack", "created", "prefix", "unavailable", "text"]) {
    const result = spawnSyncBounded(process.execPath, [
      "--import", "data:text/javascript," + encodeURIComponent(stub), "scripts/smoke-production-r2-delete.mjs"
    ], {
      encoding: "utf8",
      env: {
        SCENARIO: scenario,
        PRODUCTION_R2_DELETE_CANARY_URL: "https://canary.invalid",
        PRODUCTION_R2_DELETE_CANARY_TOKEN: "synthetic-only-token-".repeat(2)
      }
    });
    assert.equal(result.status, scenario === "valid" ? 0 : 1, scenario);
    assert.match(result.stdout + result.stderr, scenario === "valid" ? /PASS production R2/ : /FAIL Production R2/);
    assert.doesNotMatch(result.stdout + result.stderr, /private-canary|synthetic-only-token/);
  }
});
