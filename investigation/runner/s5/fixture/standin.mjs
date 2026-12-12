// Loopback-only counterpart of the handler. Keep the recorded logical call fields stable:
// an object's body is the exact incoming bytes, and its optional digest is checked separately.
// The caller's token is never recorded. The case machine itself stays in the case object.
import http from "node:http";
import { appendFileSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { CALL_CAPS } from "../runner/handler-client.mjs";

export const CALL_FIELDS = Object.freeze({
  "runner-token": ["attemptId", "call", "caseId"],
  runner: ["call", "caseId", "event", "token", "viewedHead"],
  "runner-object": ["body", "call", "caseId", "token"]
});
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const refuse = (status, refusal) => [status, { ok: false, refusal }];
const digest = (value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
// The image imports only the event lists. Match case-runner.ts's per-attempt limits here.
export const OBJECT_LIMITS = Object.freeze({ count: 40, bytes: 128 * 1024 * 1024 });

export function startStandIn({ port, outDir, plan, core }) {
  const { decodeEvent, RUNNER_EVENT_TYPES, CLEANUP_EVENT_TYPES } = core;
  mkdirSync(`${outDir}/objects`, { recursive: true });
  const callsFile = `${outDir}/calls.jsonl`;
  const requestsFile = `${outDir}/requests.jsonl`;
  writeFileSync(callsFile, "");
  writeFileSync(requestsFile, "");
  const s = plan.standin;
  const state = { handed: false, revoked: false, head: sha256(`stand-in genesis ${plan.caseId}`), seq: 0, writes: 0, outcome: false };
  let n = 0;
  const record = (entry) => appendFileSync(callsFile, JSON.stringify({ n: ++n, t: new Date().toISOString(), ...entry }).replaceAll(s.token, "[redacted]") + "\n");
  const advance = (what) => { state.seq += 1; state.head = sha256(`${state.head}\n${what}`); };
  const stored = new Set();
  let storedBytes = 0;
  let objectInFlight = false;

  const answerFor = (call, expected) => {
    if (call.caseId !== plan.caseId) return refuse(400, "not-this-attempt");
    if (call.call === "runner-token") {
      if (call.attemptId !== plan.attemptId) return refuse(400, "not-this-attempt");
      if (s.refuseToken === true) return refuse(200, "no-such-attempt");
      if (state.revoked) return refuse(200, "token-revoked");
      if (state.handed) { state.revoked = true; return refuse(200, "token-already-handed"); }
      state.handed = true;
      return [200, { ok: true, token: s.token, head: state.head, seq: state.seq }];
    }
    const event = call.event;
    const slot = event?.type === "evidence-recorded" ? event.data?.row?.slot : event?.data?.slot;
    if (slot !== undefined && slot !== plan.slot) return refuse(400, "not-this-attempt");
    if (!state.handed || state.revoked || call.token !== s.token) return refuse(200, "token-refused");
    if (call.call === "runner-object") {
      if (state.outcome) return refuse(200, "attempt-ended");
      const hash = sha256(call.body);
      if (expected !== undefined && expected !== hash) return refuse(200, "digest-mismatch");
      const file = `${outDir}/objects/${hash}`;
      if (!stored.has(hash)) {
        if (stored.size >= OBJECT_LIMITS.count || storedBytes + call.body.length > OBJECT_LIMITS.bytes) return refuse(200, "object-bound");
        try { writeFileSync(file, call.body, { flag: "wx" }); }
        catch (error) { if (error.code !== "EEXIST") throw error; }
      }
      const info = lstatSync(file);
      if (!info.isFile() || info.size !== call.body.length || !readFileSync(file).equals(call.body)) return refuse(200, "object-collision");
      if (!stored.has(hash)) { stored.add(hash); storedBytes += call.body.length; }
      return [200, { ok: true, digest: hash }];
    }
    if (!RUNNER_EVENT_TYPES.includes(event?.type)) return [200, { ok: false, refusal: "not-a-runner-event", at: null, head: state.head }];
    if (state.outcome && !CLEANUP_EVENT_TYPES.includes(event.type)) return [200, { ok: false, refusal: "attempt-ended", at: null, head: state.head }];
    state.writes += 1;
    if (state.writes === s.ownerWriteBefore) { advance("an owner write the stand-in makes"); record({ call: "owner-write", head: state.head, seq: state.seq }); }
    if (call.viewedHead !== state.head) return [200, { ok: false, refusal: "conflict", at: null, head: state.head }];
    const decoded = decodeEvent(event);
    if (!decoded.ok) return [200, { ok: false, refusal: decoded.refusal, at: decoded.at, head: state.head }];
    if (event.type === "attempt-finished") state.outcome = true;
    if (CLEANUP_EVENT_TYPES.includes(event.type)) state.revoked = true;
    advance(JSON.stringify(event));
    return [200, { ok: true, head: state.head, seq: state.seq }];
  };

  const server = http.createServer((req, res) => {
    const send = ([status, answer]) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(answer));
    const reject = (status, reason) => {
      res.setHeader("connection", "close");
      send(refuse(status, reason));
    };
    if (req.method !== "POST" || req.url !== "/") {
      // Page traffic may carry arbitrary data in the URL and headers.
      appendFileSync(requestsFile, JSON.stringify({ t: new Date().toISOString(), method: req.method }) + "\n");
      return reject(400, "malformed-call");
    }
    const binary = req.headers["x-runner-call"] === "runner-object";
    const cap = binary ? CALL_CAPS["runner-object"] : CALL_CAPS.runner;
    const length = req.headers["content-length"];
    if (binary && length === undefined) return reject(411, "length-required");
    if (length !== undefined && Number(length) > cap) return reject(413, "body-too-large");
    const expected = req.headers["x-runner-digest"];
    const caseId = req.headers["x-runner-case"];
    const token = req.headers["x-runner-token"];
    if (binary) {
      if (caseId !== plan.caseId) return reject(400, "not-this-attempt");
      if (token === undefined || (expected !== undefined && !digest(expected))) return reject(400, "malformed-call");
      if (!state.handed || state.revoked || token !== s.token) return reject(200, "token-refused");
      if (objectInFlight) return reject(200, "object-in-flight");
      objectInFlight = true;
    }
    let holdsObject = binary;
    const release = () => {
      if (!holdsObject) return;
      holdsObject = false;
      objectInFlight = false;
    };
    req.on("error", release);
    req.on("aborted", release);
    const chunks = [];
    let size = 0;
    req.on("data", (d) => {
      size += d.length;
      if (size <= cap) chunks.push(d);
      else { req.pause(); release(); reject(413, "body-too-large"); }
    });
    req.on("end", () => {
      release();
      if (res.writableEnded) return;
      if (length !== undefined && Number(length) !== size) return reject(400, "body-length-mismatch");
      const bytes = Buffer.concat(chunks);
      let call;
      if (binary) call = { call: "runner-object", caseId, token, body: bytes };
      else {
        try { call = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
        catch { return reject(400, "malformed-call"); }
        if (call?.call !== "runner-token" && call?.call !== "runner") return reject(400, "malformed-call");
      }
      const fields = Object.keys(call).sort();
      const wanted = CALL_FIELDS[call.call];
      if (fields.length !== wanted.length || fields.some((key, i) => key !== wanted[i])) return reject(400, "malformed-call");
      if (size > CALL_CAPS[call.call]) return reject(413, "body-too-large");
      try {
        const [status, answer] = answerFor(call, expected);
        const tokenMatched = "token" in call ? call.token === s.token : null;
        const kept = { call: call.call, fields, status, tokenMatched, viewedHead: tokenMatched && digest(call.viewedHead) ? call.viewedHead : null };
        if (call.call === "runner" && kept.tokenMatched && call.event && typeof call.event === "object") {
          const d = decodeEvent(call.event);
          if (d.ok) kept.event = call.event;
          kept.decoded = d.ok ? "ok" : d.refusal;
        }
        if (binary) kept.bytes = size;
        kept.answer = answer.ok && "token" in answer ? { ok: true, tokenHanded: true, head: answer.head, seq: answer.seq } : answer;
        record(kept);
        send([status, answer]);
      } catch {
        reject(503, "unavailable");
      }
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve({ server, state }));
  });
}
