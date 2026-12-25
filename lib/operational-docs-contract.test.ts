import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { spawnSyncBounded } from "./bounded-spawn";
import { NODE_SCANNER_METHODOLOGY_VERSION } from "./legacy-methodology";

const root = process.cwd();

function source(file: string): string {
  return readFileSync(path.join(root, file), "utf8");
}

test("emergency closure uses the actual Worker gate and covers both submission routes", () => {
  const guide = source("docs/go-live-public-scanner.md");
  const rollback = guide.split("## Roll back")[1].split("## Deploy")[0];
  assert.doesNotMatch(guide, /`SCAN_ACCESS_TOKEN`|npm run cf:container:deploy\s*$/m);
  for (const term of ["SITE_BEHAVIOR_LAB_SCAN_ACCESS_TOKEN", "authenticated: true", "openAccess: false",
    "POST /api/v3/scan", "POST /api/v3/investigate", "RELEASE.md#rollback"]) assert.ok(rollback.includes(term));
  assert.match(source("cloudflare/container-worker.ts"), /env\.SITE_BEHAVIOR_LAB_SCAN_ACCESS_TOKEN/);
});

test("the checked-in errata match the actual approved release manifest", () => {
  const manifest = JSON.parse(source("RELEASE_READINESS.json"));
  const gate = manifest.gates["errata-resolution"];
  assert.equal(gate.document, "docs/scan-report-v2-rfc.md");
  const bytes = readFileSync(path.join(root, gate.document));
  assert.equal(createHash("sha256").update(bytes).digest("hex"), gate.sha256);
  const decision = manifest.decisions[gate.resolvedBy];
  assert.equal(decision.status, "approved");
  assert.equal(decision.selected, gate.requiredSelection);
  const { requiredErrata, resolution, document, sha256, resolvedBy, requiredSelection } = gate;
  const disposition = JSON.stringify({ requiredErrata, resolution, document, sha256, resolvedBy, requiredSelection });
  assert.equal(createHash("sha256").update(disposition).digest("hex"), decision.dispositionSha256);
});

test("current publication guides supersede the historical RFC migration proposal", () => {
  const section = source("docs/scan-report-v2-notes.md");
  for (const name of ["RELEASE.md", "docs/corrections-ledger.md", "docs/README.md"]) {
    assert.match(source(name), /9\.6[\s\S]*scan-report-v2-notes\.md|scan-report-v2-notes\.md[\s\S]*9\.6/, name);
  }
  assert.match(section, /Superseded[\s\S]*RELEASE.md#what-may-change-in-a-committed-report[\s\S]*corrections-ledger.md#review-workflow/);
  assert.match(section, /Do not re-redact published\s+reports in place/);
  assert.match(source("RELEASE.md"), /^## What may change in a committed report$/m);
  assert.match(source("docs/corrections-ledger.md"), /^## Review workflow$/m);
});

test("operations docs distinguish the active synthetic from the active required delete canary", () => {
  // The README's operating-state paragraphs moved into docs/operations.md on
  // 2026-11-16; the README now points there, so the state is pinned where it
  // is stated.
  const readme = source("README.md");
  const operations = source("docs/operations.md");
  const containerRunbook = source("docs/deploy-cloudflare-containers.md");
  const goLive = source("docs/go-live-public-scanner.md");
  const envExample = source(".env.example");

  assert.match(readme, /\[`docs\/operations\.md`\]\(docs\/operations\.md\) records the rest of the operating/);
  assert.match(operations, /hourly production synthetic is active/i);
  assert.doesNotMatch(readme, /activation of the hourly scan\/write\/read synthetic/i);
  assert.match(containerRunbook, /Production synthetic \(active\)/);
  assert.match(containerRunbook, /synthetic never[\s\S]*does not replace the separately authenticated delete\s+canary/i);
  assert.match(goLive, /hourly production synthetic is active/i);
  assert.match(operations, /R2 delete canary is also active and required/i);
  assert.match(
    containerRunbook,
    /reference deployment's R2 delete canary is active and required as of\s+2026-07-29/i
  );
  assert.match(containerRunbook, /Production Health run 30483261603/);
  assert.match(goLive, /R2 delete canary is now active and required/i);
  assert.match(envExample, /SITE_BEHAVIOR_LAB_R2_DELETE_CANARY_TOKEN=/);

  for (const document of [operations, containerRunbook, goLive]) {
    assert.match(document, /WAF[\s-]*(?:ceiling|rate)/i);
    assert.match(
      document,
      /(?:log[\s-]*retention|logs?[\s\S]{0,100}seven-day range|historical\s+log-query)/i
    );
    assert.match(document, /R2 delete[- ]canary/i);
    assert.match(document, /independent\s+egress backstop/i);
  }
});

test("operator docs distinguish the historical WAF and seven-day log receipts from current v3 coverage", () => {
  const readme = source("README.md");
  // The receipts moved out of the README into the operations document on
  // 2026-09-02; the README keeps only the one-paragraph posture summary,
  // which the first test above pins.
  const operations = source("docs/operations.md");
  const containerRunbook = source("docs/deploy-cloudflare-containers.md");
  const goLive = source("docs/go-live-public-scanner.md");
  const evidenceSurvey = source("docs/report-view-evidence-survey.md");

  for (const document of [operations, containerRunbook, goLive, evidenceSurvey]) {
    assert.match(document, /2026-07-29/);
    assert.match(document, /combined WAF (?:ceiling|rate-limiting rule)/i);
    assert.match(
      document,
      /ten\s+requests\s+per\s+ten\s+seconds\s+per\s+IP\s+with\s+a\s+ten-second\s+block/i
    );
    assert.match(document, /both\s+`POST \/api\/scan`\s+and\s+`GET \/api\/scan\/admission`/i);
    assert.match(
      document,
      /eleventh bounded invalid\s+request received\s+`429` plus\s+`Retry-After: 10`/i
    );
    assert.match(document, /Security Events matched[\s\S]{0,100}method[\s\S]{0,40}path/i);
    assert.match(
      document,
      /ordinary\s+application\s+`400`\s+returned\s+after\s+the\s+block\s+expired/i
    );
    assert.match(
      document,
      /bounded\s+seven-day\s+Workers\s+Observability\s+dashboard\s+query\s+returned\s+80\s+visible\s+`\/api\/health`\s+matches/i
    );
    assert.match(document, /`2026-07-22 18:23`[\s\S]{0,100}`2026-07-29 11:25`/i);
    assert.match(
      document,
      /`\/reports\/` query returned eight visible\s+matches[\s\S]{0,100}`2026-07-22 13:04`[\s\S]{0,100}`2026-07-29 11:42`[\s\S]{0,100}report\s+identifiers redacted/i
    );
    assert.match(document, /R2 delete[- ]canary[\s\S]{0,180}active[\s\S]{0,40}required/i);
    assert.match(document, /direct smoke/i);
    assert.match(document, /Production Health run 30483261603/i);
    assert.match(
      document,
      /(?:write\/read\/delete\/absence|created,\s+read,\s+deleted,\s+and proved\s+absence)/i
    );
    // The contract is that these receipts are described as point-in-time AND
    // that the reader is told to re-capture them. It is deliberately NOT a
    // pin on the surrounding sentence: this assertion previously matched
    // wording which claimed the follow-ups were closed, so correcting that
    // false claim broke the guard rather than the guard catching it.
    assert.match(document, /point-in-time receipts/i);
    assert.match(
      document,
      /(?:capture fresh receipts|re-capture them)/i,
      "operator docs must tell the reader these receipts need re-capturing"
    );
    assert.match(document, /independent\s+egress backstop/i);
    assert.doesNotMatch(document, /fresh historical seven-day[\s\S]{0,60}(?:required|pending)/i);
    assert.doesNotMatch(document, /recovery-route WAF[\s\S]{0,40}(?:missing|pending|required)/i);
  }

  assert.match(containerRunbook, /Both routes have since been retired\. Receipt 1\s+remains open for the v3 routes/);
  assert.match(containerRunbook, /--output "\$receipts\/preview\.json"[\s\S]*Stop here and review[\s\S]*--request POST[\s\S]*--output "\$receipts\/final\.json"/);
  assert.match(goLive, /Deploy Tested Pages/);
  assert.match(goLive, /Deploy Tested Container/);

  // The README states none of this since 2026-11-16: it points to
  // docs/operations.md, which is pinned here. It may still never call the
  // previews public.
  assert.doesNotMatch(readme, /preview deployments are (?:currently )?enabled and\s+public/i);
  assert.doesNotMatch(readme, /Pages\s+automatic\s+preview\s+deployments\s+are enabled/i);
  for (const document of [operations, goLive, evidenceSurvey]) {
    assert.match(document, /scanner non-production[\s\S]{0,40}(?:builds are )?disabled/i);
    assert.match(document, /Access-(?:protected|restricted)/i);
    assert.doesNotMatch(document, /preview deployments are (?:currently )?enabled and\s+public/i);
  }
  // The September dashboard recheck found automatic previews disabled. Keep
  // the current operating contract separate from the dated July receipt:
  // existing deployments still require Access even when new builds are off.
  for (const document of [operations, goLive]) {
    assert.match(document, /Pages\s+automatic\s+preview\s+deployments\s+are disabled/i);
    assert.match(document, /existing preview deployments[\s\S]{0,60}Access-protected/i);
    assert.doesNotMatch(document, /Pages\s+automatic\s+preview\s+deployments\s+are enabled/i);
  }
  // docs/operations.md kept the pre-cutover posture after the README moved on:
  // previews "still build", production was "Cloudflare Pages and the scanner's
  // Workers Builds", and the reference Pages site built itself from Git. Main
  // CI now builds both artifacts, and the two Deploy Tested workflows are the
  // only production writers.
  assert.match(source(".github/workflows/deploy-pages.yml"), /^name: Deploy Tested Pages$/m);
  assert.match(source(".github/workflows/deploy-container.yml"), /^name: Deploy Tested Container$/m);
  assert.match(operations, /`Deploy Tested Pages`/);
  assert.match(operations, /`Deploy Tested Container`/);
  assert.doesNotMatch(operations, /preview deployments remain enabled/i);
  assert.doesNotMatch(operations, /do not describe them as disabled/i);
  assert.doesNotMatch(operations, /scanner's Workers Builds\)/i);
  assert.doesNotMatch(operations, /via its Git integration/i);
  assert.doesNotMatch(operations, /triggers Cloudflare Pages to rebuild/i);
  assert.doesNotMatch(operations, /through that protected preview/i);
  assert.doesNotMatch(operations, /stays a preview/i);
  assert.match(
    evidenceSurvey,
    /2026-07-28 preview recheck[\s\S]{0,140}Pages\s+automatic preview deployments[\s\S]{0,80}Access-restricted/i
  );

  assert.doesNotMatch(
    readme,
    /WAF-ceiling verification, container-log retention\/query verification[\s\S]*remain operator work/i
  );
  assert.doesNotMatch(
    goLive,
    /Container-log retention\/query verification, WAF-ceiling verification[\s\S]*remain external/i
  );
  assert.match(evidenceSurvey, /2026-09-05 recheck[\s\S]{0,140}Pages\s+automatic\s+preview deployments are disabled/i);
  assert.match(evidenceSurvey, /2026-09-05 recheck[\s\S]{0,220}existing preview deployments[\s\S]{0,60}Access-protected/i);
  assert.doesNotMatch(goLive, /receipt covers only\s+`POST \/api\/scan`/i);
});

test("delete-canary activation is explicit, independently credentialed, and reversible", () => {
  const runbook = source("docs/deploy-cloudflare-containers.md");
  const workflow = source(".github/workflows/production-health.yml");

  assert.match(runbook, /SITE_BEHAVIOR_LAB_R2_DELETE_CANARY_TOKEN/);
  assert.match(source("wrangler.r2-delete-canary.jsonc"), /SITE_BEHAVIOR_LAB_R2_DELETE_CANARY_TOKEN/);

  for (const name of [
    "PRODUCTION_R2_DELETE_CANARY_TOKEN",
    "PRODUCTION_R2_DELETE_CANARY_URL",
    "PRODUCTION_R2_DELETE_CANARY_REQUIRED"
  ]) {
    assert.match(runbook, new RegExp(name));
    assert.match(workflow, new RegExp(name));
  }

  assert.match(runbook, /wrangler deploy -c wrangler\.r2-delete-canary\.jsonc/);
  assert.match(runbook, /node scripts\/smoke-production-r2-delete\.mjs/);
  assert.match(runbook, /Only then make credential loss fail loudly/i);
  assert.match(runbook, /PRODUCTION_R2_DELETE_CANARY_REQUIRED --body 1/);
  assert.match(runbook, /wrangler delete site-behavior-lab-r2-delete-canary --force/i);
  assert.match(runbook, /Never delete or rename the production reports bucket/i);
});

test("durable rollout docs require isolated staging teardown before production activation", () => {
  const nodeRunbook = source("docs/deploy-node-container.md");
  const goLive = source("docs/go-live-public-scanner.md");
  const envExample = source(".env.example");

  assert.match(nodeRunbook, /isolated-staging gate/i);
  assert.match(nodeRunbook, /Tear down[\s\S]*Only then prepare a \*\*separate reviewed production change\*\*/i);
  assert.doesNotMatch(nodeRunbook, /Deploy with `SITE_BEHAVIOR_LAB_DURABLE_JOBS=1` while public ingress remains locked/i);
  assert.match(goLive, /Do \*\*not\*\* install production\s+durable credentials as the first rollout step/i);
  assert.match(goLive, /new production-only values[\s\S]*normal CI-gated promotion/i);
  // The template keeps the rollout rule as a design record: durable jobs no longer run.
  assert.match(envExample, /was never\s+#\s+to be enabled directly in production[\s\S]*isolated, token-gated staging topology/i);
  assert.doesNotMatch(envExample, /Do not enable it\s+#?\s*directly in production/i);
});

test("staging teardown docs preserve the exact hosted subject and post-candidate archive chronology", () => {
  const goLive = source("docs/go-live-public-scanner.md");
  const operator = source("docs/operator-evidence-capture.md");

  for (const document of [goLive, operator]) {
    assert.match(document, /research\/ops-evidence\/staging-teardown\.json/);
    assert.match(document, /before\s+(?:selecting\s+)?candidate `C`/i);
    assert.match(document, /after `C`/i);
    assert.match(document, /(?:profile `staging-teardown`|`staging-teardown` profile)/i);
    assert.match(document, /exactly one[\s\S]{0,80}`provider-capture`/i);
    assert.match(document, /private provider[- ]responses?[\s\S]{0,100}(?:must )?never/i);
  }
  assert.match(operator, /copy the hosted receipt byte-for-byte/i);
  assert.match(operator, /TEARDOWN_ARTIFACT_DIGEST/);
  assert.match(operator, /cmp -s[\s\S]{0,180}TEARDOWN_RECEIPT_SHA256/);
  assert.match(operator, /hosted-evidence-archive[\s\S]{0,100}change:\"added\"/);
  assert.match(goLive, /do \*\*not\*\* merge a receipt carrier[\s\S]{0,160}flag-only child `F`/i);
});

test("scanner staging uses one routed hostname without granting certificate deletion", () => {
  const goLive = source("docs/go-live-public-scanner.md");
  const scanner = goLive.split("### Isolated scanner staging")[1].split("### ")[0];
  const operator = source("docs/operator-evidence-capture.md");
  const epoch = source("docs/toolchain-epoch.md");
  for (const document of [scanner, operator, epoch]) {
    assert.ok(document.includes("`scan-staging.sitebehavior.org/*`"));
  }
  assert.match(scanner, /one proxied AAAA[\s\S]{0,100}`100::`[\s\S]{0,50}`ttl: 1`/);
  assert.match(scanner, /Universal SSL\s+coverage for `\*\.sitebehavior\.org`/);
  assert.match(scanner, /no overlapping route/i);
  assert.match(scanner, /HTTP 401[\s\S]{0,80}GET \/api\/health/);
  assert.match(scanner, /\/heartbeat`[\s\S]{0,100}HTTP 404[\s\S]{0,200}HTTP 400/);
  const writer = operator.split("- `STAGING_TEARDOWN_CF_DNS_TOKEN`")[1].split("\n- ")[0];
  const reader = operator.split("- `STAGING_TEARDOWN_CAPTURE_CF_DNS_READ_TOKEN_FILE`")[1].split("\n- ")[0];
  assert.match(writer, /DNS Write[\s\S]*Workers Routes Write/);
  assert.match(writer, /Do not grant certificate writes for scanner staging/);
  for (const permission of ["Zone Read", "DNS Read", "Workers Routes Read", "SSL and Certificates Read"]) {
    assert.ok(reader.includes(`**${permission}**`), permission);
  }
  assert.doesNotMatch(reader, /\bWrite\b/);
  assert.match(operator, /route-only and record-only\s+recovery/);
  assert.match(epoch, /verify the original route ID,\s+script, pattern and proxied DNS record/i);
});

test("the staging guide isolates deploy-hook access from both read-only observers", () => {
  const operator = source("docs/operator-evidence-capture.md");
  const policy = (name: string) => operator.split("- `" + name + "`")[1].split("\n- ")[0];
  for (const name of [
    "STAGING_TEARDOWN_CF_OBSERVATION_TOKEN",
    "STAGING_TEARDOWN_CAPTURE_CF_OBSERVATION_READ_TOKEN_FILE"
  ]) {
    const observer = policy(name);
    assert.match(observer, /user-scoped/);
    assert.match(observer, /\*\*Workers CI Read\*\*/);
    assert.doesNotMatch(observer, /\bWrite\b/);
  }
  const hooks = policy("STAGING_TEARDOWN_CF_DEPLOY_HOOKS_TOKEN").replace(/\s+/g, " ");
  assert.match(hooks, /short-lived .*user-scoped API token.*exact account with only \*\*Workers CI Write\*\*/);
  const hookLinks = hooks.matchAll(/\[List deploy hooks\]\(([^)]*)\)/g);
  assert.deepEqual(
    Array.from(hookLinks, (link) => link[1]),
    ["https://developers.cloudflare.com/api/builds/deploy-hooks/methods/list/"]
  );
  assert.ok(hooks.includes("only `GET /accounts/{account_id}/builds/workers/{script_name}/deploy_hooks`"));
  assert.match(hooks, /Never use this credential for a write or for local target capture/);
  assert.match(operator, /deploy-hook client has a separate budget of four GETs/);
  assert.match(operator, /revoke all six Cloudflare API tokens/);
  assert.match(operator, /revoke the five Cloudflare capture tokens/);
});

test("the staging guide requires complete identity checks for unnumbered Worker search results", () => {
  const operator = source("docs/operator-evidence-capture.md");
  const fallback = operator.split("When `workers/scripts-search`")[1].split("\n\n")[0].replace(/\s+/g, " ");
  assert.match(fallback, /Only if `result_info` is absent.*first page with fewer than 100 rows/);
  assert.match(fallback, /one-to-one match.*independently fetched, unfiltered `workers\/scripts`/);
  assert.match(fallback, /`script_name`.*`id`.*immutable `id`.*`tag`.*`created_on`.*`modified_on`/);
});

test("toolchain cleanup and replay use the reviewed identities without dispatching a durable archive", () => {
  const operator = source("docs/operator-evidence-capture.md");
  const workflow = source(".github/workflows/archive-hosted-evidence.yml");
  const dispatch = operator.match(/gh workflow run archive-hosted-evidence\.yml[^\n]*(?:\n  -f [^\n]+)*/g);
  assert.equal(dispatch?.length, 1);
  const inputs = [...workflow.split("\npermissions:")[0].matchAll(/^      ([a-z_0-9]+):$/gm)].map(m => m[1]);
  const supplied = [...dispatch![0].matchAll(/-f ([a-z_0-9]+)=/g)].map(m => m[1]);
  assert.ok(inputs.length > 0);
  assert.deepEqual(supplied.sort(), inputs.sort());
  assert.doesNotMatch(dispatch![0], /profile=|subject_path=|sources_json=/);
  assert.match(operator, /ARCHIVE_RUN_ID="\$ARCHIVE_RUN_ID"/);
  assert.match(operator, /jq -er \.stagingSourceCommit\)" = "\$STAGING_SOURCE_COMMIT"/);
  assert.match(operator, /jq -er \.targetManifestSha256\)" = "\$STAGING_TEARDOWN_TARGETS_SHA256"/);
  const retired = operator.match(/teardown_variable_names=\(\n([^)]+)\)/)?.[1].trim().split(/\s+/);
  for (const name of ["WORKFLOW_COMMIT", "APPROVED_RUN_ID", "SOURCE_COMMIT"]) {
    assert.ok(retired?.includes(`STAGING_TEARDOWN_${name}`), `Retire the ${name} binding after verification`);
  }
});

test("operator docs distinguish landed code from remaining configuration work", () => {
  const hosted = source("docs/hosted-evidence-provenance.md");
  const calibrationChecklist = source(
    "docs/calibration-prereg-drafts/operator-checklist.md"
  );
  const frameConstruction = source(
    "docs/calibration-prereg-drafts/frame-construction.md"
  );
  const release = source("RELEASE.md");

  assert.match(
    hosted,
    /staging teardown adapter `cloudflare-github-exact-v1` is implemented and\s+source-closed/i
  );
  assert.doesNotMatch(hosted, /fails closed\s+until its exact provider adapter/i);
  assert.match(calibrationChecklist, /new study requires a reviewed custody path[\s\S]*v3 assembly\s+command is retired/i);
  assert.doesNotMatch(calibrationChecklist, /refuses at line 35 today/i);
  assert.match(frameConstruction, /v3 assembly command\s+is retired[\s\S]*requires a reviewed custody path/i);
  assert.doesNotMatch(frameConstruction, /same PR as the assemble custody wiring/i);
  assert.match(
    release,
    /RELEASE_TAG_GOVERNANCE_RECEIPT_SHA256=<receipt-sha256>[\s\\]*npm run release:readiness/
  );
});

test("sensitive release and teardown inputs never enter shell history or linger on disk", () => {
  const release = source("RELEASE.md");
  const operator = source("docs/operator-evidence-capture.md");
  const goLive = source("docs/go-live-public-scanner.md");

  assert.doesNotMatch(
    release,
    /^\s*(?:GH_TOKEN|RELEASE_APP_JWT|PROMOTION_APP_JWT)=<[^>]+>/m
  );
  assert.match(release, /cleanup_release_governance_credentials\(\)/);
  assert.match(release, /trap cleanup_release_governance_credentials EXIT/);
  for (const name of [
    "GH_TOKEN",
    "RELEASE_APP_JWT",
    "PROMOTION_APP_JWT"
  ]) {
    assert.match(release, new RegExp(`IFS= read -r -s ${name}`));
  }
  assert.match(release, /export GH_TOKEN RELEASE_APP_JWT PROMOTION_APP_JWT/);

  assert.match(operator, /TEARDOWN_TARGET_DIR="\$\(mktemp -d/);
  assert.match(operator, /chmod 0700 "\$TEARDOWN_TARGET_DIR"/);
  assert.match(operator, /trap cleanup_staging_teardown_target EXIT/);
  assert.match(operator, /rm -rf -- "\$TEARDOWN_TARGET_DIR"/);
  assert.match(
    operator,
    /staging:teardown-targets --[\s\\]*--capture[\s\S]{0,400}--private-dir "\$TEARDOWN_TARGET_DIR\/provider-responses"/
  );
  assert.match(operator, /test ! -e "\$TEARDOWN_TARGET_DIR\/provider-responses"/);
  assert.doesNotMatch(operator, /staging:teardown-targets` CLI does not query Cloudflare or GitHub/i);
  assert.doesNotMatch(operator, /command "\$TEARDOWN_EDITOR"/);
  for (const name of [
    "STAGING_TEARDOWN_CAPTURE_CF_COMPUTE_READ_TOKEN_FILE",
    "STAGING_TEARDOWN_CAPTURE_CF_DNS_READ_TOKEN_FILE",
    "STAGING_TEARDOWN_CAPTURE_CF_R2_READ_TOKEN_FILE",
    "STAGING_TEARDOWN_CAPTURE_CF_TOKEN_READ_TOKEN_FILE",
    "STAGING_TEARDOWN_CAPTURE_CF_OBSERVATION_READ_TOKEN_FILE",
    "STAGING_TEARDOWN_CAPTURE_GITHUB_APP_READ_TOKEN_FILE"
  ]) {
    assert.match(operator, new RegExp(name));
  }
  assert.match(operator, /repository \*\*Administration read\*\*/);
  assert.match(operator, /full dedicated Advanced Certificate pack[\s\S]{0,240}nested certificate's id/);
  assert.match(
    operator,
    /Capture and teardown list only the default jurisdiction[\s\S]{0,120}`cf-r2-jurisdiction` to\s+`default`/
  );
  assert.match(operator, /A missing listing requires HTTP 404 with Cloudflare error\s+code `10006`/);
  assert.match(operator, /immediately before each bucket removal/);
  assert.match(operator, /`jobs` must be absent or exactly `false`/);
  assert.doesNotMatch(operator, /`jobs` must be absent,/);
  assert.doesNotMatch(operator, /application must omit `jobs`/i);
  assert.match(
    operator,
    /TEARDOWN_TARGET_SHA256="\$\([\s\S]{0,500}--verify[\s\S]{0,500}jq -er/
  );
  assert.match(
    operator,
    /gh secret set STAGING_TEARDOWN_TARGETS_JSON[\s\S]{0,120}--env release-evidence[\s\S]{0,160}< "\$TEARDOWN_TARGET_DIR\/staging-teardown-targets\.sealed\.json"/
  );
  assert.match(
    operator,
    /gh variable set STAGING_TEARDOWN_TARGETS_SHA256[\s\S]{0,120}--body "\$TEARDOWN_TARGET_SHA256"/
  );
  assert.doesNotMatch(operator, /STAGING_TEARDOWN_TARGETS_JSON=/);
  assert.match(operator, /LESSSECURE=1[^\n]*less >\/dev\/tty[\s\S]+?read -r REVIEWED_TARGET_SHA256 <\/dev\/tty\ntest "\$REVIEWED_TARGET_SHA256" = "\$TEARDOWN_TARGET_SHA256"[\s\S]+?shasum -a 256[\s\S]+?gh secret set STAGING_TEARDOWN_TARGETS_JSON/);
  assert.match(
    operator,
    /Do not automate credential retirement inside the hosted teardown job/i
  );
  assert.match(operator, /partial attempt needs the same narrowly scoped authorities/i);
  for (const name of [
    "STAGING_TEARDOWN_CF_COMPUTE_TOKEN",
    "STAGING_TEARDOWN_CF_DNS_TOKEN",
    "STAGING_TEARDOWN_CF_R2_TOKEN",
    "STAGING_TEARDOWN_CF_TOKEN_ADMIN_TOKEN",
    "STAGING_TEARDOWN_CF_OBSERVATION_TOKEN",
    "STAGING_TEARDOWN_CF_DEPLOY_HOOKS_TOKEN",
    "STAGING_TEARDOWN_RUNNER_APP_PRIVATE_KEY"
  ]) {
    assert.match(operator, new RegExp(`\\n  ${name}\\n`));
  }
  assert.match(operator, /gh secret delete "\$name" --env release-evidence/);
  assert.match(operator, /gh variable delete "\$name" --env release-evidence/);
  assert.match(operator, /gh secret list --env release-evidence --json name/);
  assert.match(operator, /gh variable list --env release-evidence --json name/);
  assert.match(operator, /name-only\s+absence readback/i);
  assert.match(operator, /uninstall or disable[\s\S]{0,100}repository-only App installation/i);

  assert.doesNotMatch(
    goLive,
    /(?:SMOKE_SCAN_ACCESS_TOKEN|DURABLE_REPLAY_ACCESS_TOKEN|DURABLE_REPLAY_FAULT_TOKEN)=<[^>]+>/
  );
  assert.match(goLive, /trap cleanup_durable_replay_credentials EXIT/);
  const replayShaGuard = goLive.indexOf(
    '[[ "$DURABLE_REPLAY_EXPECTED_SHA" =~ ^[0-9a-f]{40}$ ]]'
  );
  const firstReplayReceiptPath = goLive.indexOf(
    'LEASE_EXPIRY_RECEIPT="$DURABLE_REPLAY_RECEIPT_DIR/${DURABLE_REPLAY_EXPECTED_SHA}-lease-expiry.json"'
  );
  assert.ok(replayShaGuard >= 0);
  assert.ok(
    firstReplayReceiptPath > replayShaGuard,
    "the exact replay-parent SHA must be validated before it enters a receipt path"
  );
  assert.match(
    goLive,
    /IFS= read -r -s DURABLE_REPLAY_ACCESS_TOKEN[\s\S]{0,180}IFS= read -r -s DURABLE_REPLAY_FAULT_TOKEN/
  );
  assert.match(
    goLive,
    /export DURABLE_REPLAY_ACCESS_TOKEN DURABLE_REPLAY_FAULT_TOKEN/
  );
  assert.match(
    goLive,
    /run_durable_replay lease-expiry "\$LEASE_EXPIRY_RECEIPT"[\s\S]{0,120}run_durable_replay lost-resolve "\$LOST_RESOLVE_RECEIPT"/
  );
  assert.match(goLive, /trap cleanup_scanner_smoke_token EXIT/);
  assert.match(goLive, /IFS= read -r -s SMOKE_SCAN_ACCESS_TOKEN/);
});

test("measurement-freeze policy distinguishes stale proposals from the controlled collection lane", () => {
  const release = source("RELEASE.md");

  assert.match(release, /featured-gallery[\s\S]{0,100}05:23 UTC on 2026-08-03 and\s+2026-08-10/);
  assert.match(release, /all 13 formerly deferred sites/);
  assert.match(release, /07:23 UTC seed-catalog legs do not cover these sites/);
  assert.match(release, /2026-08-11 through 2026-08-17 inclusive/);
  assert.match(
    release,
    /Re-defer only[\s\S]{0,80}same closed unavailable reason repeated\s+in both complete\s+cycles/
  );
  assert.match(release, /Only after that PR[\s\S]{0,220}SITE_BEHAVIOR_LAB_MEASUREMENT_FREEZE=1/);

  assert.match(
    release,
    /`automation\/\*` proposal whose[\s\S]{0,100}began \*\*before\*\* freeze activation[\s\S]{0,100}must not be merged/
  );
  assert.match(
    release,
    /post-activation `automation\/featured-scan-\*` proposals[\s\S]{0,120}may be reviewed and merged\s+during the freeze/
  );
  assert.match(
    release,
    /Until a later code-enforced Dependabot pause\s+exists, no `dependabot\/\*` PR may be merged while the freeze is active/
  );
  assert.doesNotMatch(release, /do not MERGE any\s+open `automation\/\*` proposal during a freeze window/);
});

/**
 * The README said the weekly Brave Shields list refresh was "currently
 * disabled by the operator" and that the toolchain drift issue "therefore"
 * stayed open. The workflow had been re-enabled on 2026-09-07 and then ran on
 * three Mondays, and the drift job never depended on the refresh. Whether an
 * operator has disabled a workflow in GitHub is not visible from the
 * repository, so this pins only what the committed workflow determines: the
 * hand-off to a human identity declaration, the committed quiesce switch, and
 * the drift job's independence from the refresh job.
 */
test("the operations document describes the Brave-list refresh the committed workflow implements", () => {
  // This passage moved from the README into its own docs/operations.md
  // section on 2026-11-16.
  const operations = source("docs/operations.md");
  const workflow = source(".github/workflows/update-brave-lists.yml");

  assert.match(workflow, /run: npm run lists:adoption/);
  assert.match(workflow, /PROPOSAL_BRANCH: automation\/brave-list-refresh/);
  assert.match(workflow, /vars\.SITE_BEHAVIOR_LAB_MEASUREMENT_FREEZE != '1'/);
  const driftJobStart = workflow.indexOf("\n  toolchain-drift-check:");
  assert.ok(driftJobStart >= 0, "the toolchain drift job was not found");
  const driftJobHeader = workflow.slice(driftJobStart, workflow.indexOf("steps:", driftJobStart));
  assert.doesNotMatch(
    driftJobHeader,
    /\bneeds:|\bif:/,
    "the drift job became conditional; revisit how docs/operations.md explains the drift issue"
  );

  const start = operations.indexOf("Brave Shields list refresh");
  assert.ok(start >= 0, "docs/operations.md no longer describes the Brave-list refresh");
  // The passage is one paragraph; it may be the last one in the file.
  const end = operations.indexOf("\n\n", start);
  const passage = operations.slice(start, end >= 0 ? end : operations.length);
  assert.match(passage, /`npm run lists:adoption`/);
  assert.match(passage, /automation\/brave-list-refresh/);
  assert.match(passage, /NODE_R2_CURRENT_ADBLOCK_IDENTITY/);
  assert.match(passage, /SITE_BEHAVIOR_LAB_MEASUREMENT_FREEZE/);
  assert.match(
    passage,
    /separate job[\s\S]{0,320}drift\s+issue/i,
    "the drift issue is kept by its own job, not by the refresh lane"
  );
  assert.doesNotMatch(passage, /drift issue it maintains\s+therefore/i);
});

test("operator commands and topology names target explicit Wrangler configs", () => {
  const readme = source("README.md");
  const envExample = source(".env.example");
  const productionConfig = source("wrangler.container.jsonc");

  // Every operator secret command names its config explicitly: no root
  // wrangler.jsonc exists, so a defaulted command would target nothing.
  assert.match(
    envExample,
    /wrangler secret put SITE_BEHAVIOR_LAB_SCAN_ACCESS_TOKEN -c wrangler\.container\.jsonc/
  );
  assert.match(envExample, /wrangler secret put TURNSTILE_SECRET_KEY -c wrangler\.container\.jsonc/);
  assert.match(
    envExample,
    /wrangler secret put -c wrangler\.container\.jsonc SITE_BEHAVIOR_LAB_SYNTHETIC_MONITOR_TOKEN/
  );
  assert.match(productionConfig, /the only scanner deployment/i);

  // The Browser Run worker was deleted, not gated. Nothing may reference its
  // config, its risk-acceptance flag, or its npm scripts again: a stale command
  // would silently target a file that does not exist.
  const packageJson = source("package.json");
  for (const [name, text] of [
    ["README.md", readme],
    [".env.example", envExample],
    ["wrangler.container.jsonc", productionConfig],
    ["package.json", packageJson]
  ] as const) {
    assert.doesNotMatch(text, /-c wrangler\.browser-run\.jsonc/, `${name} still runs a deleted config`);
    assert.doesNotMatch(
      text,
      /SITE_BEHAVIOR_LAB_ACCEPT_BROWSER_RUN_DNS_REBINDING_RISK/,
      `${name} still documents the deleted risk flag`
    );
  }
  assert.doesNotMatch(packageJson, /"cf:(deploy|dev|kv:create)"/);
});

test("release runbook matches the current Wrangler and five-gate CI contract", () => {
  const goLive = source("docs/go-live-public-scanner.md");
  const packageLock = JSON.parse(source("package-lock.json")) as {
    packages?: Record<string, { version?: string }>;
  };
  const wranglerVersion = packageLock.packages?.["node_modules/wrangler"]?.version;

  assert.ok(wranglerVersion, "package-lock must resolve Wrangler");
  assert.match(goLive, new RegExp(`currently locks Wrangler ${RegExp.escape(wranglerVersion)}`));
  assert.match(
    goLive,
    /all\s+five promotion gates \(`supply-chain`, `app`, `smoke`, `docker`, and `attest`\)/i
  );
  assert.doesNotMatch(goLive, /After both\s+test jobs pass/i);
});

test("release operators get a fail-closed scaffold for every attestation gate", () => {
  const release = source("RELEASE.md");
  const packageJson = JSON.parse(source("package.json")) as {
    scripts?: Record<string, string>;
  };
  const scaffold = source("scripts/release-attestation-scaffold.mjs");

  assert.equal(
    packageJson.scripts?.["release:attestation-scaffold"],
    "node scripts/run-schema-cli.mjs release-attestation-scaffold"
  );
  // The example names a gate the committed manifest still defines. The
  // operator gates it used to name are deferred or removed, and an operator
  // following the runbook must not be sent to prepare an attestation the
  // release does not need or the command refuses.
  assert.match(
    release,
    /npm run release:attestation-scaffold -- --gate durable-soak/
  );
  assert.doesNotMatch(
    release,
    /release:attestation-scaffold -- --gate (?:egress-backstop|log-retention|waf-ceilings|container-image-licensing)/
  );
  assert.match(release, /\*\*Operator attestations\.\*\* Release 1\.0 requires none\./);
  assert.match(release, /collectionEnvironmentDigest/);
  assert.match(release, /collectionProducerCommitsDigest/);
  assert.match(release, /docs\/operator-evidence-capture\.md/);
  assert.match(
    release,
    /derives the attestation's candidate, deployment, and policy\s+bindings/
  );
  assert.match(release, /"true": false/);
  assert.match(scaffold, /releaseAttestationScaffold/);
  assert.doesNotMatch(
    release,
    /"candidateCommit": "<full-40-character-sha>"[\s\S]{0,100}"networkPolicyDigest"/
  );
});

test("release documents say what the two removed operator gates leave unverified", () => {
  // The egress-backstop and log-retention gates could not pass as written.
  // They were deferred on 2026-11-10 and removed, records and all, on
  // 2026-11-11. With no record left, the documents are the only place a
  // reader learns that 1.0 verifies neither protection. Without this check a
  // runbook could read as if 1.0 verified one, or as if a gate were still
  // deferred or open. The set is pinned against the manifest, so putting an
  // operator gate back fails here until the documents and this check are
  // revisited together.
  const REMOVED = ["egress-backstop", "log-retention"];
  const manifest = JSON.parse(source("RELEASE_READINESS.json")) as {
    gates: Record<string, { kind: string }>;
    deferredGates: Record<string, { kind: string; deferredTo: string }>;
  };
  for (const id of REMOVED) {
    assert.equal(Object.hasOwn(manifest.gates, id), false, `${id} is a live gate again`);
    assert.equal(Object.hasOwn(manifest.deferredGates, id), false, `${id} is deferred again`);
  }
  assert.deepEqual(
    [...Object.values(manifest.gates), ...Object.values(manifest.deferredGates)].filter((gate) => gate.kind === "operator-attestation"),
    [],
    "the 1.0 manifest has an operator gate again"
  );
  const flat = (file: string) => source(file).replace(/\s+/g, " ");

  // The evidence-boundary document names each gate and states the limit.
  const qualification = flat("docs/v1-release-qualification.md");
  for (const id of REMOVED) {
    assert.match(
      qualification,
      new RegExp(`\\(\`${id}\`, removed 2026-11-11\\)\\.\\*\\* Release 1\\.0 does not (?:re-)?verify `),
      `docs/v1-release-qualification.md must say what 1.0 does not verify for ${id}`
    );
  }
  assert.match(qualification, /Two operator gates were removed from the 1\.0 contract on 2026-11-11/);
  assert.match(qualification, /application's own egress guard is the only boundary that exists/);
  assert.match(qualification, /configured retention and the redaction tests are what exist/);
  assert.doesNotMatch(qualification, /production egress, admission, retention/);

  // Every document that describes these two controls says the same thing.
  // The README stopped describing them on 2026-11-16 (docs/operations.md,
  // below, now carries its wording). It still names the removal, and it may
  // never present either gate as deferred or open.
  const readme = flat("README.md");
  assert.match(readme, /release gates removed on 2026-11-11/, "README.md must still name the removal");
  assert.doesNotMatch(
    readme,
    /(?:egress[- ]backstop|log[- ]retention)[^.]{0,120}(?:is|are|both) deferred to 1\.1\.0/i,
    "README.md still describes a removed operator gate as deferred"
  );
  assert.doesNotMatch(readme, /defers both to 1\.1\.0/, "README.md");
  assert.doesNotMatch(
    readme,
    /`log-retention` release gates both still report open/,
    "README.md still describes the removed log-retention gate as an open 1.0 gate"
  );
  for (const file of [
    "RELEASE.md",
    "docs/limitations.md",
    "docs/operations.md",
    "docs/deploy-cloudflare-containers.md",
    "docs/go-live-public-scanner.md",
    "docs/operator-evidence-capture.md",
    "docs/v1-release-qualification.md"
  ]) {
    const document = flat(file);
    assert.match(
      document,
      /does not re-verify (?:log retention|the log-retention window)/i,
      `${file} must say 1.0 does not re-verify log retention`
    );
    assert.match(
      document,
      /(?:does not verify an (?:independent egress backstop|egress boundary (?:that is )?independent of (?:the application guard|application code))|verifies no egress boundary independent of the application guard)/i,
      `${file} must say 1.0 verifies no independent egress boundary`
    );
    assert.match(document, /removed (?:from the 1\.0 contract )?on 2026-11-11|removed the same day/, `${file} must say the gates were removed`);
    // No document may still present either gate as deferred or open.
    assert.doesNotMatch(
      document,
      /(?:egress[- ]backstop|log[- ]retention)[^.]{0,120}(?:is|are|both) deferred to 1\.1\.0/i,
      `${file} still describes a removed operator gate as deferred`
    );
    assert.doesNotMatch(document, /defers both to 1\.1\.0/, file);
    assert.doesNotMatch(
      document,
      /`log-retention` release gates both still report open/,
      `${file} still describes the removed log-retention gate as an open 1.0 gate`
    );
  }
});

test("the supply-chain document says plainly that no license review exists and that the ledger is a record", () => {
  // Three release gates once promised a human license review that was never
  // performed. They are gone, and this document is where a reader learns
  // what exists instead. Each sentence is held, and so is the fact it states:
  // the container ledger must still have no reviewed row, or the sentence
  // that calls every row unreviewed has become false.
  const assurance = source("docs/supply-chain-assurance.md").replace(/\s+/g, " ");
  assert.match(assurance, /inventoried with their declared licenses, and the inventories are checked by machine/);
  assert.match(assurance, /No human license review has been performed, of the third-party items or of the container packages\./);
  assert.match(assurance, /What a package's metadata or a scanner says about a license is evidence, not a legal conclusion\./);
  assert.match(assurance, /No release gate asks for a license review, and release 1\.0 does not claim one\./);
  assert.match(assurance, /`CONTAINER_IMAGE_PACKAGE_REVIEWS\.json`, which is a record of the image's package set with every row `unreviewed`, not a release requirement\./);
  assert.doesNotMatch(assurance, /license review (?:is|was|has been) (?:complete|completed)\b/i);
  const ledger = JSON.parse(source("CONTAINER_IMAGE_PACKAGE_REVIEWS.json")) as { reviews: { status: string }[] };
  const rows = ledger.reviews;
  assert.ok(Array.isArray(rows) && rows.length > 0, "the container ledger has no rows this test can read");
  assert.deepEqual([...new Set(rows.map((row) => row.status))], ["unreviewed"]);
  const manifest = JSON.parse(source("RELEASE_READINESS.json")) as { gates: Record<string, { kind: string; title?: string }>; deferredGates: Record<string, { kind: string; title?: string }> };
  for (const [id, gate] of [...Object.entries(manifest.gates), ...Object.entries(manifest.deferredGates)]) {
    assert.doesNotMatch(`${id} ${gate.kind} ${gate.title ?? ""}`, /licens|legal|review-ledger|package-review/i, `${id} reads as a license review gate`);
  }
});

test("the README names the methodology version the scanner actually records", () => {
  // The README quoted a methodology string that drifted twice over: it still
  // said playwright-1.61.1 against a 1.62.0 runtime, and predated the
  // subject-validity/detector-coverage suffixes entirely. A reader checking a
  // report's recorded methodology against the documentation would not have
  // found the documented one anywhere. Pin the prose to the constant instead
  // of to a transcription of it.
  const readme = source("README.md");
  assert.match(
    readme,
    new RegExp(RegExp.escape(NODE_SCANNER_METHODOLOGY_VERSION)),
    "README must quote the current NODE_SCANNER_METHODOLOGY_VERSION verbatim"
  );
  // No superseded Playwright component may survive anywhere in the prose.
  assert.doesNotMatch(readme, /playwright-1\.61\.\d+/);
});

test("the README does not describe Access-protected Pages previews as public", () => {
  // The preview state moved from the README into docs/operations.md on
  // 2026-11-16; the positive statement is held there.
  const readme = source("README.md");
  const operations = source("docs/operations.md");
  assert.doesNotMatch(readme, /preview deployments are (?:currently )?enabled and public/i);
  assert.doesNotMatch(readme, /public by default/i);
  assert.match(readme, /records the rest of the operating\s+state: preview and non-production builds/);
  assert.match(operations, /preview deployments[\s\S]{0,60}Access-protected/i);
});

test("calibration docs never assert a corpus size the corpus contradicts", () => {
  // REGRESSION. Both calibration docs stated "the committed corpus holds six r2
  // runs, all clean" and the design doc derived ceremony survival odds from it.
  // The corpus refreshed at #144 one day after those docs landed, to 126 r2 runs
  // with 73 censored, and #159/#161 built on the new corpus without correcting
  // the sizing surface. Nothing read these docs, so nothing noticed.
  //
  // Present-tense claims only: describing the historical premise is how the
  // correction itself is written, and must stay allowed.
  const reportsDir = path.join(process.cwd(), "public", "reports");
  let actualR2Runs = 0;
  for (const file of readdirSync(reportsDir)) {
    if (!file.endsWith(".json") || file.includes("provenance")) continue;
    let wire: Record<string, unknown>;
    try {
      wire = JSON.parse(readFileSync(path.join(reportsDir, file), "utf8"));
    } catch {
      continue;
    }
    for (const arm of ["run", "baseline", "variant"]) {
      const run = wire[arm] as { qualityFacts?: unknown; quality?: { byFamily?: unknown } } | undefined;
      if (run?.qualityFacts && run.quality?.byFamily) actualR2Runs += 1;
    }
  }
  assert.ok(actualR2Runs > 0, "corpus probe found no r2 runs; the guard would be vacuous");

  // The docs write these sentences with an adverb between subject and verb
  // ("it now holds"), markdown emphasis on the number ("**126"), and would
  // legitimately comma-group a four-digit count. The first version of this
  // regex allowed none of those, so it matched ZERO sentences in the committed
  // docs and passed no matter what they claimed. The verbs stay present-tense
  // only: "held" must never match, because past-tense framing of the
  // superseded premise is how the correction itself is written.
  const present =
    /\b(?:corpus|it)\s+(?:(?:now|currently|today)\s+)?(?:holds|contains)\s+(?:only\s+)?[*_]{0,3}([a-z0-9,]+)[*_]{0,3}\s+r2\s+runs/gi;
  let presentTenseClaims = 0;
  for (const doc of ["calibration-cname-uncloaking-design.md", "calibration-findings.md"]) {
    const text = readFileSync(path.join(process.cwd(), "docs", doc), "utf8");
    for (const match of text.matchAll(present)) {
      presentTenseClaims += 1;
      const claimed = Number(match[1].replaceAll(",", ""));
      assert.ok(
        Number.isFinite(claimed) && claimed === actualR2Runs,
        `${doc} claims the corpus holds ${match[1]} r2 runs; it holds ${actualR2Runs}. ` +
          `State the count in digits matching the corpus, or state a superseded premise in the past tense.`
      );
    }
  }
  // Without this, a wording drift that blinds the regex reads as a clean pass,
  // which is exactly how the first version shipped inert.
  assert.ok(
    presentTenseClaims > 0,
    "the guard matched no present-tense corpus-size sentence in either calibration doc; " +
      "its regex no longer sees the docs' own phrasing"
  );
});

test("the supply-chain docs count the Cargo packages and filter-list sources the inventory leaves unlicensed", () => {
  // REGRESSION. docs/limitations.md and docs/supply-chain-assurance.md each
  // state how many third-party Cargo packages and filter-list sources the
  // checked inventories establish no license for. The 2026-10 toolchain epoch
  // added syn 3.0.6 to tools/adblock-wasm/Cargo.lock, THIRD_PARTY_INVENTORY.json
  // moved from 68 to 69 Cargo packages, and both sentences kept saying 68:
  // nothing read them against the inventory. Derive both counts from the
  // inventory's own summary so the next Cargo graph move cannot leave them
  // stale. The inventory's Cargo total already excludes the workspace crate.
  const inventory = JSON.parse(source("THIRD_PARTY_INVENTORY.json")) as {
    summary: {
      cargo: { total: number; unknown: number };
      filterLists: { total: number; unknown: number };
    };
  };
  const cargo = inventory.summary.cargo;
  const filterLists = inventory.summary.filterLists;
  assert.ok(cargo.total > 0 && filterLists.total > 0, "the inventory summary is empty; the guard would be vacuous");
  // Both sentences claim that NONE of the packages or sources has an
  // established license. If a review ever declares one, the sentences need a
  // different shape ("N of M"), not a new number.
  assert.equal(cargo.unknown, cargo.total, "the docs say no Cargo package has an established license");
  assert.equal(filterLists.unknown, filterLists.total, "the docs say no filter-list source has an established license");

  const limitations = source("docs/limitations.md");
  const assurance = source("docs/supply-chain-assurance.md");
  assert.match(
    limitations,
    new RegExp(
      `do not establish licenses for ${cargo.unknown} third-party Cargo packages or any of the ${filterLists.unknown} filter-list sources`
    ),
    `docs/limitations.md must count ${cargo.unknown} Cargo packages and ${filterLists.unknown} filter-list sources`
  );
  assert.match(
    assurance,
    new RegExp(
      `Cargo\\.lock proves no\\s+licenses for its ${cargo.unknown} third-party packages, and the filter metadata proves no\\s+licenses for its ${filterLists.unknown} sources`
    ),
    `docs/supply-chain-assurance.md must count ${cargo.unknown} Cargo packages and ${filterLists.unknown} filter-list sources`
  );
});

test("the supply-chain docs count the npm entries the lockfile leaves outside development", () => {
  // REGRESSION. docs/supply-chain-assurance.md said "61 of the 149 npm
  // entries" from 2026-08-09 until the 2026-10 toolchain epoch, while the
  // inventory had grown to 75 of 167. Derive both numbers from the inventory
  // rows the sentence describes.
  const inventory = JSON.parse(source("THIRD_PARTY_INVENTORY.json")) as {
    summary: { npm: { total: number } };
    npm: Array<{ developmentOnly: boolean }>;
  };
  const total = inventory.npm.length;
  const runtime = inventory.npm.filter((entry) => entry.developmentOnly !== true).length;
  assert.equal(total, inventory.summary.npm.total, "the inventory's npm rows and summary disagree");
  assert.ok(runtime > 0 && runtime < total, "the guard would be vacuous without both kinds of entry");
  assert.match(
    source("docs/supply-chain-assurance.md"),
    new RegExp(`${runtime} of the ${total} npm entries are not marked\\s+development-only in \`package-lock\\.json\``),
    `docs/supply-chain-assurance.md must say ${runtime} of the ${total} npm entries are not development-only`
  );
});

/**
 * docs/configuration.md called itself the complete list while the code read
 * variables it never named, one of which
 * (SITE_BEHAVIOR_LAB_REQUIRE_EGRESS_REGION) stops every public r2 scan and was
 * documented nowhere. The property is a set of names, so it is checked as
 * one: every application variable the runtime trees name must appear in the
 * reference. A new variable then fails here until an operator can find it.
 */
function applicationSourceFiles(directory: string): string[] {
  return readdirSync(path.join(root, directory), { withFileTypes: true }).flatMap((entry) => {
    const relative = `${directory}/${entry.name}`;
    if (entry.isDirectory()) return applicationSourceFiles(relative);
    return /\.(?:ts|tsx|mjs)$/.test(entry.name) && !/\.test\.(?:ts|tsx|mjs)$/.test(entry.name) ? [relative] : [];
  });
}

test("docs/configuration.md names every application variable the code names", () => {
  const variable = /\b(?:NEXT_PUBLIC_)?SITE_BEHAVIOR_LAB_[A-Z0-9]+(?:_[A-Z0-9]+)*\b/g;
  const files = [...["lib", "app", "cloudflare"].flatMap(applicationSourceFiles), "next.config.mjs"];
  const named = new Map<string, string>();
  for (const file of files) {
    for (const name of source(file).match(variable) ?? []) {
      if (!named.has(name)) named.set(name, file);
    }
  }
  assert.ok(named.size > 40, "the scan for variable names found too few to be reading the code");
  assert.ok(named.has("SITE_BEHAVIOR_LAB_SCAN_ACCESS_TOKEN"), "the scan no longer finds a variable known to exist");

  const documented = new Set(source("docs/configuration.md").match(variable) ?? []);
  const missing = [...named].filter(([name]) => !documented.has(name)).map(([name, file]) => `${name} (${file})`);
  assert.deepEqual(missing, [], "docs/configuration.md does not name a variable the application code names");
});

// The home page offered "Maintainer scan (repository access)", a link to
// .github/workflows/scan.yml built from the repository name, after that
// workflow had been deleted; GitHub answered the link with a 404.
test("every GitHub Actions workflow link the application builds names a workflow file that exists", () => {
  const workflowLink = /actions\/workflows\/([A-Za-z0-9._-]+\.ya?ml)/g;
  assert.deepEqual(
    [..."https://github.com/owner/repo/actions/workflows/ci.yml".matchAll(workflowLink)].map((match) => match[1]),
    ["ci.yml"],
    "the link pattern reads a workflow file name"
  );
  const existing = new Set(readdirSync(path.join(root, ".github/workflows")));
  assert.ok(existing.has("ci.yml"), "the workflow folder is read");
  const files = [...["lib", "app", "cloudflare"].flatMap(applicationSourceFiles), "next.config.mjs"];
  assert.ok(files.length > 100, "the scan reads the application code");
  const dead: string[] = [];
  for (const file of files) {
    for (const match of source(file).matchAll(workflowLink)) {
      if (!existing.has(match[1])) dead.push(`${match[1]} (${file})`);
    }
  }
  assert.deepEqual(dead, [], "the application links to a workflow file that does not exist");
});

// Restart-safe jobs, scheduled rescans and container sharding ran only on the
// retired POST /api/scan route and its private Node routes. Each operator
// section that describes them starts by saying so; lib/retired-scan-api.test.ts
// ties that to the code that keeps them unreachable.
test("operator docs say restart-safe jobs, scheduled rescans and sharding no longer run", () => {
  const flat = (file: string) => source(file).replace(/\s+/g, " ").replace(/ ?> /g, " ");
  const expected: Array<[string, readonly string[], readonly string[]]> = [
    [
      "docs/operations.md",
      [
        "Restart-safe queued/running execution belonged to the retired `POST /api/scan` route and its private Node routes, so it no longer runs",
        "Accountless encrypted watches no longer run",
        "The job paths the rest of this paragraph describes depended on the retired `POST /api/scan` route or on the private Node routes removed with it, so none of them runs.",
        "| Hosted Node / Playwright | yes | yes | yes | no | no (retired with `POST /api/scan`) |"
      ],
      ["Restart-safe queued/running execution is implemented behind", "Production therefore uses the in-process queue plus the IDs-only restart-recovery registry"]
    ],
    [
      "docs/configuration.md",
      [
        "| `SITE_BEHAVIOR_LAB_DURABLE_JOBS` | `0` | **No longer runs:**",
        "| `SITE_BEHAVIOR_LAB_CONTAINER_SHARDING` | `0` | **Nothing to route:**",
        "| `SITE_BEHAVIOR_LAB_ENCRYPTED_WATCHES` | `0` | **No longer runs:**",
        "| `SITE_BEHAVIOR_LAB_ASYNC_SCANS` | unset | **No longer read:**"
      ],
      []
    ],
    [
      ".env.example",
      ["# No longer read. It switched on 202 job submissions from /api/scan and polling"],
      ["# Return 202 job submissions from /api/scan"]
    ],
    [
      "docs/deploy-node-container.md",
      [
        "| `SITE_BEHAVIOR_LAB_DURABLE_JOBS` | `0` | **No longer runs:**",
        "| `SITE_BEHAVIOR_LAB_ENCRYPTED_WATCHES` | `0` | **No longer runs:**",
        "| `SITE_BEHAVIOR_LAB_ASYNC_SCANS` | unset | **No longer read:**",
        "## 7. Roll out durable execution (Cloudflare Containers only) **No longer runs.**",
        "The Phase-2 path and the scheduled rescans described next depended on the retired `POST /api/scan` route or on the private Node routes removed with it, and no longer run.",
        "neither state means durable jobs or watches can run: both are computed from configuration, not from the routes."
      ],
      ["it proves the private fresh-DNS preparation boundary", "before enabling it."]
    ],
    [
      "docs/deploy-cloudflare-containers.md",
      [
        "so none of them runs; the rest of this paragraph and the next describe them as designed.",
        "SITE_BEHAVIOR_LAB_ASYNC_SCANS=1 # no longer read; retired with POST /api/scan",
        "Each scan is one synchronous `POST /api/v3/scan` request:"
      ],
      ["It tolerates async scan mode", "# long scans don't hold the connection"]
    ],
    [
      "docs/go-live-public-scanner.md",
      [
        "## Durable-job ship gate (committed off) **No longer runs.**",
        "### Post-durability container sharding **Nothing to route.**",
        "### Post-durability encrypted scheduled rescans **No longer runs.**",
        "and it no longer runs because restart-safe jobs were retired with `POST /api/scan`",
        "container sharding routed only restart-safe jobs, which no longer run."
      ],
      ["Bounded durable-execution sharding is now implemented behind", "After durable jobs are proven, enable `SITE_BEHAVIOR_LAB_CONTAINER_SHARDING=1` separately"]
    ]
  ];
  expected.push(
    [
      "docs/limitations.md",
      [
        "so no visit is retried that way now.",
        "Optional durable execution, which belonged to the retired `POST /api/scan` route and no longer runs, could abandon an attempt",
        "Durable jobs, once tracked as a release gate, belonged to the retired `POST /api/scan` route"
      ],
      [
        "With optional durable execution, an attempt",
        "Optional durable execution may abandon an attempt",
        "treat durable jobs and an independent egress backstop as prerequisites"
      ]
    ],
    [
      "docs/deployment-topology.md",
      [
        "Bounded durable-execution sharding was implemented behind its own flag",
        "| Async job queue | retired with `POST /api/scan` | no |",
        "**Durable async jobs (P5).** Retired:"
      ],
      ["is implemented but separately flag-gated", "are implemented behind independent activation gates", "| Async job queue | yes (in-process) |"]
    ],
    [
      "docs/runtime-boundaries.md",
      [
        "run by `npm run test:investigation-seam`",
        "including `lib/scanner.ts` and `lib/seam-visit-mark.ts`.",
        "Its path filters also include `cloudflare/investigation-*` and `wrangler.*.jsonc`"
      ],
      [
        "It runs in the serial lane of the unit tests",
        "Node Playwright scanner, async job queue,",
        "but no test stage runs it",
        "and the scanner's own files are not among them"
      ]
    ],
    [
      "docs/configuration.md",
      ["a requested durable-jobs mode is still reported misconfigured in `/api/health`", "The live v3 scan route does not read it."],
      [
        "from the live API and async jobs",
        "Durable jobs fail closed unless",
        "Durable jobs require this effective age policy",
        "Exact fail-closed gate for returning and persisting ScanReport v2/r2 from the live API"
      ]
    ],
    [
      "docs/runtime-boundaries.md",
      ["`saveScanReport` and a durable job's publication also called it; neither has a live caller now."],
      ["`saveScanReport`, a durable job's publication, the qualification acquirer"]
    ],
    ["docs/deploy-node-container.md", ["There is no async job queue to fall back to"], ["/api/scans/:id", "fall back to the in-memory queue"]],
    [
      "docs/deploy-cloudflare-containers.md",
      ["Wait for every scan accepted before the gate to finish"],
      ["/api/scans/:id", "Drain or cancel every scan accepted before the gate"]
    ],
    [
      ".env.example",
      ["# No longer runs: restart-safe jobs depended on the retired /api/scan route", "# No longer runs: creating or running a scheduled rescan"],
      []
    ]
  );
  for (const [file, says, retracted] of expected) {
    const text = flat(file);
    for (const sentence of says) assert.ok(text.includes(sentence), `${file} no longer says: ${sentence}`);
    for (const sentence of retracted) assert.ok(!text.includes(sentence), `${file} says again: ${sentence}`);
  }
});

// docs/runtime-boundaries.md says the seam setting test is compiled with the
// investigation tests and run by test:investigation-seam, which the
// Investigation Workspace workflow runs through test:investigation:all, and
// that the workflow is not a required check. The workflow's push and
// pull_request path filters are verified independently in
// lib/script-test-suite-wiring.test.ts.
test("the seam setting test runs only in the investigation workflow, as the boundaries doc says", () => {
  const unitConfig = JSON.parse(source("tsconfig.test.json")) as { exclude?: string[]; files?: string[] };
  assert.ok(unitConfig.files?.includes("lib/investigation-seam.test.ts"), "the required unit suites must exercise the scanner and public readers");
  assert.ok(!unitConfig.files?.includes("lib/investigation-seam-setting.test.ts"));
  assert.ok((unitConfig.exclude ?? []).includes("lib/investigation-*.test.ts"), "the unit tests now compile the investigation tests: re-check docs/runtime-boundaries.md");
  const investigationConfig = JSON.parse(source("tsconfig.investigation-test.json")) as { include?: string[] };
  assert.ok((investigationConfig.include ?? []).includes("lib/investigation-*.test.ts"), "the investigation build no longer compiles the seam setting test: re-check docs/runtime-boundaries.md");
  const scripts = (JSON.parse(source("package.json")) as { scripts: Record<string, string> }).scripts;
  assert.match(scripts["test:investigation-seam"] ?? "", /\.investigation-test-dist\/lib\/investigation-seam-setting\.test\.js/, "test:investigation-seam no longer runs the seam setting test");
  assert.match(scripts["test:investigation:all"] ?? "", /npm run test:investigation-seam(?![\w:-])/, "test:investigation:all no longer runs test:investigation-seam");

  const workflow = source(".github/workflows/investigation.yml");
  assert.match(workflow, /^name: Investigation Workspace$/m);
  assert.match(workflow, /npm run test:investigation:all(?![\w:-])/, "the Investigation Workspace workflow no longer runs test:investigation:all");
  const jobNames = [...workflow.matchAll(/^ {4}name: (.+)$/gm)].map((match) => match[1].trim());
  assert.ok(jobNames.length > 0, "the investigation workflow's job names could not be read");
  const required = (JSON.parse(source(".github/required-ci-jobs.json")) as { jobs: string[] }).jobs;
  for (const name of jobNames) assert.ok(!required.includes(name), `${name} is now a required check: re-check docs/runtime-boundaries.md`);
});

test("teardown readback fails on any remaining name without querying the provider", () => {
  const guide = source("docs/operator-evidence-capture.md");
  const start = guide.indexOf("require_absent() {");
  const end = guide.indexOf("unset remaining_secret_names", start);
  assert.ok(start > 0 && end > start);
  const check = guide.slice(start, end);
  assert.doesNotMatch(check, /\bgh\b/);
  for (const [secrets, variables, code] of [
    ["", "", 0], ["TEST_ALPHA_EXTRA", "SOME_TEST_BETA", 0],
    ["OTHER\nTEST_ALPHA\nKEEP", "", 1], ["", "TEST_BETA", 1], ["LAST", "OTHER", 1]
  ] as const) {
    const result = spawnSyncBounded("bash", ["--noprofile", "--norc", "-c",
      "set -euo pipefail\nteardown_secret_names=(TEST_ALPHA LAST)\nteardown_variable_names=(TEST_BETA)\n" +
      check + "\necho verified"], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, remaining_secret_names: secrets, remaining_variable_names: variables }
    });
    assert.equal(result.status, code, result.stderr);
    assert.equal(result.stdout.includes("verified"), code === 0);
    if (code) assert.match(result.stderr, /Still present/);
  }
});

test("provider guides identify the hosted WAF capture as retired", () => {
  for (const file of ["operator-evidence-capture", "deploy-cloudflare-containers", "go-live-public-scanner"]) {
    const guide = source("docs/" + file + ".md");
    assert.doesNotMatch(guide, /hosted WAF capture[\s\S]{0,24}remains/);
    assert.match(guide, /2bffb6d1` removed the hosted WAF capture/);
    assert.match(guide, /provider-review\.md#recheck-after-a-provider-change/);
  }
});
