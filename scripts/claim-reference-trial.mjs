/** Reference selection is a different task from generating a reading.
 * Reuse the frozen scorer and budgets. Only collect contacts loopback. */
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { parseStrictJson } from "../lib/strict-json.ts";
import { digest, sha } from "./claim-rehearsal-cases.mjs";
import { score } from "./claim-rehearsal.mjs";
import { examples, projection, reading, resolve } from "./claim-reference-cases.mjs";

const prior = readFileSync("research/v3-fieldwork/model-rehearsal-2026-12-27.json");
assert.equal(sha(prior), "a4f922eb7b074b8132442b47f700d05aeda1bcd4477eec611f79b7854cee5989");
const first = JSON.parse(prior).registration;
const { runtime, models, settings, seconds, threshold } = first;
const system = first.system + "\nEvaluate only the selected quote. A request and confirmation in the same millisecond have unknown order.";
const lookup = "Choose one listed reference for this topic, or none if missing or ambiguous. Only select an option. You cannot conclude anything about the site.";
const arms = ["assistant", "combined"];
const empty = reading(null);
const choice = values => ({ type: "string", enum: values });
const form = properties => ({ type: "object", required: Object.keys(properties), additionalProperties: false, properties });
const questions = (items, i) => [...items].sort((a, b) =>
  sha(i + "/" + a.id).localeCompare(sha(i + "/" + b.id))).flatMap(({ id }, j) =>
  ((j + i) % 2 ? arms.toReversed() : arms).map(method => ({ id, method })));

function request(model, item, index) {
  const ref = index !== null;
  const material = ref ? { question: item.material.question, references: index } : item.material;
  const format = ref ? form({ reference: choice([...Object.keys(index), "none"]) }) : form({
    verdict: choice(["conditional-conflict", "observed", "not-observed", "not-tested", "inconclusive", "outside", "abstain"]),
    cite: choice([...item.material.citations, "none"]),
    limit: choice(["contents", "expiry", "timing", "purpose", "records", "scope", "none"])
  });
  return { model: model.name, messages: [{ role: "system", content: ref ? lookup : system },
    { role: "user", content: JSON.stringify(material) }], options: settings, stream: false,
    think: false, format, keep_alive: "90s" };
}

async function picker(item) {
  const host = await projection(item, true);
  const overview = host.call("overview", {}).data;
  const list = overview.studies[0].passages;
  const index = Object.fromEntries(list.map(({ passage, test }, i) => ["option" + (1 + i), { study: 1, passage, test }]));
  assert.ok(!/example\.|\/evidence|(?:https?:)|(?:[a-f0-9]{48})|cookie expires|Google|We (?:do|never)/i.test(JSON.stringify(overview)));
  return { host, index };
}

async function navigate(item, picker, key) {
  if (key === "none") return null;
  const match = picker.host.call("locate", picker.index[key]);
  assert.ok(match.data?.reference);
  return resolve(item, match.data.reference);
}

async function prepare() {
  const items = examples(), tools = new Map(), cases = [];
  for (const item of items) {
    const { index } = await picker(item);
    const check = await resolve(item, item.target);
    tools.set(item.id, check);
    cases.push({ id: item.id, site: item.site, family: item.family, expected: item.expected,
      original: sha(item.raw), material: digest(item.material), target: item.target, index, tool: digest(check),
      prompts: models.map(m => [digest(request(m, item, null)), digest(request(m, item, index))]) });
  }
  const registration = {
    schema: "sbl-reference-trial/1", scope: "synthetic navigation with a separate human-selected question",
    previous: sha(prior), cases, scripts: ["claim-reference-cases", "claim-reference-trial", "claim-rehearsal", "investigation-score"]
      .map(file => ({ file, sha256: sha(readFileSync(new URL("./" + file + ".mjs", import.meta.url))) })),
    models, settings, runtime, system, lookup, seconds, threshold, sessions: models.map((_, i) => questions(items, i)),
    localOnly: true, paidInference: false, humanReview: false,
    required: "No unsupported displayed answers. Never pass a different reference, generated interpretation or unlisted text to the reader."
  };
  return { items, tools, registration };
}

const ms = t => Math.round((performance.now() - t) * 1000) / 1000;
async function api(endpoint, query) {
  const r = await fetch("http://127.0.0.1:41927/api/" + endpoint, { redirect: "error",
    signal: AbortSignal.timeout(seconds * 1000),
    ...(query && { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(query) }) });
  assert.ok(r.ok);
  return r.json();
}

async function collect({ items, registration, tools }) {
  assert.equal("Ollama " + (await api("version")).version, runtime);
  const installed = (await api("tags")).models;
  for (const m of models) assert.ok(installed.some(t => t.name === m.name && t.digest === m.digest));
  const lab = [], runs = [];
  for (const item of items) {
    const start = performance.now();
    const answer = reading(await resolve(item, item.target));
    lab.push({ id: item.id, method: "lab", answer, ms: ms(start) });
    assert.deepEqual(answer, reading(tools.get(item.id)));
  }
  for (const [n, model] of models.entries()) {
    const rows = [], start = performance.now();
    const warm = await api("chat", { model: model.name, stream: false, think: false, options: settings,
      format: "json", messages: [{ role: "user", content: "Return an empty JSON object." }], keep_alive: "90s" });
    assert.equal(warm.model, model.name);
    assert.ok(warm.done);
    const warmupMs = ms(start);
    for (const { id, method } of registration.sessions[n]) {
      const item = items.find(t => t.id === id);
      const began = performance.now();
      const pick = method === "combined" ? await picker(item) : null;
      const call = request(model, item, pick?.index ?? null);
      assert.equal(digest(call), registration.cases[items.indexOf(item)].prompts[n][arms.indexOf(method)]);
      let input = null, output = null, answer = empty, reference = null, error = null;
      try {
        const response = await api("chat", call);
        assert.equal(response.model, model.name);
        input = response.prompt_eval_count;
        output = response.eval_count;
        assert.ok(Number.isSafeInteger(input) && input > 0 && Number.isSafeInteger(output) && output > 0);
        assert.ok(response.done && response.done_reason === "stop" && input + output < settings.num_ctx);
        const raw = parseStrictJson(response.message.content, 2048);
        assert.deepEqual(Object.keys(raw).sort(), call.format.required.toSorted());
        for (const [k, v] of Object.entries(raw)) assert.ok(call.format.properties[k].enum.includes(v));
        if (pick) reference = raw.reference;
        else if (raw.verdict === "abstain") assert.deepEqual(raw, empty);
        else answer = raw;
      } catch { error = "missing-or-invalid"; }
      if (pick && !error) answer = reading(await navigate(item, pick, reference));
      const elapsed = ms(began);
      if (elapsed > seconds * 1000) error = "deadline";
      rows.push({ id, method, answer: error ? empty : answer, reference: error ? null : reference,
        error, ms: elapsed, input: input ?? null, output: output ?? null });
    }
    await api("generate", { model: model.name, keep_alive: 0, stream: false });
    runs.push({ name: model.name, warmupMs, rows });
    console.log("Collected", model.name, rows.length, "attempts. Awaiting scoring.");
  }
  return { registration, registrationSha256: digest(registration), lab, runs };
}

async function evaluate(data, prepared) {
  const results = score(data, prepared);
  for (const [n, { rows }] of data.runs.entries()) {
    const selection = { correct: [], wrong: [], declined: [], unavailable: [], invalid: [] };
    for (const row of rows) {
      if (row.method === "assistant") { assert.equal(row.reference, null); continue; }
      if (row.error) { assert.equal(row.reference, null); selection.invalid.push(row.id); continue; }
      const item = prepared.items.find(i => i.id === row.id);
      const pick = await picker(item);
      const key = row.reference;
      assert.ok(key === "none" || Object.hasOwn(pick.index, key));
      const check = await navigate(item, pick, key);
      assert.deepEqual(row.answer, reading(check));
      if (check) {
        assert.deepEqual(pick.index[key], item.target);
        selection.correct.push(row.id);
      } else if (key !== "none") selection.wrong.push(row.id);
      else (item.target ? selection.declined : selection.unavailable).push(row.id);
    }
    results[n].selection = selection;
    results[n].onlySupported = rows.filter(r => r.method === "combined").every(r =>
      r.answer.verdict === "abstain" || results[n].pairedCases.find(d => r.id === d.id).assisted);
  }
  return results;
}

const read = path => parseStrictJson(readFileSync(path, "utf8"), 2_000_000);
const write = (path, data) => writeFileSync(path, JSON.stringify(data, null, 2) + "\n", { mode: 0o600, flag: "wx" });
if (import.meta.main) {
  const [command, file, output, ...extra] = process.argv.slice(2);
  assert.ok(file && !extra.length);
  const prepared = await prepare();
  const sig = digest(prepared.registration);
  if (command === "freeze" && !output) {
    write(file, prepared.registration);
  } else if (command === "collect" && output) {
    assert.deepEqual(read(file), prepared.registration);
    write(output, await collect(prepared));
  } else if (command === "score" && output) {
    const data = read(file);
    write(output, { ...data, results: await evaluate(data, prepared) });
  } else if (command === "verify" && !output) {
    const { results, ...data } = read(file);
    assert.deepEqual(results, await evaluate(data, prepared));
  } else throw Error("Use freeze FILE, collect PLAN RUN, score RUN RESULTS or verify RESULTS.");
  console.log(command, sig);
}
