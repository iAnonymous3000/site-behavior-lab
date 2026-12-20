import { canonicalJsonV3 } from "../canonical-json";
import { sha256BytesHex } from "../../sha256";
import { check, distinct, list, number, object, oneOf, optional, text } from "./shape";

export const VARIANTS = [
  "default", "gpc", "dnt", "gpc-header", "dnt-header", "markers", "untouched",
  "preview", "analytics-off", "preference-off", "both-off", "gpc-analytics-off", "telemetry-off", "withdraw"
] as const;
export type Variant = typeof VARIANTS[number];
export const variant = oneOf(...VARIANTS);
export const role = oneOf("settings", "reopened", "opt-out", "opt-out-reopened", "page", "prior");
export type Role = ReturnType<typeof role>;
export const STEP_LIMIT = 96;
export const REPORT_LIMIT = 8 * 1024 * 1024;
export const PLAN_LIMIT = 32 * 1024;
const id = text(/^[A-Za-z][A-Za-z0-9_-]{0,99}$/);
const path = text(/^\/(?!\/)[A-Za-z0-9._~\/-]{0,399}$/);
const key = text(/^[A-Za-z_-][A-Za-z0-9_.-]{0,99}$/);
export const promiseKind = oneOf("analytics-consent", "dnt-metrics", "telemetry-opt-out", "gpc", "no-cookies");
const readPlan = object({
  schema: oneOf("sbl-journey-plan/1"),
  origin: text(/^https:\/\/[a-z0-9.-]{1,253}$/),
  pages: list(path, 6, 1),
  variants: list(variant, VARIANTS.length, 1),
  rounds: number(1, 3),
  settings: optional(object({
    path, analyticsNo: id, preferenceNo: optional(id), savedClass: id,
    cookie: key, analyticsKey: key, preferenceKey: optional(key)
  })),
  optOut: optional(object({ path, buttonClass: id, cookie: key })),
  promises: list(object({ path, kind: promiseKind, phrase: text(/^[^\u0000-\u001f\u007f]{12,500}$/) }), 6)
});
export type JourneyPlan = ReturnType<typeof readPlan>;
export type Settings = JourneyPlan["settings"];

export const usesSettings = (v: Variant) =>
  ["untouched", "preview", "analytics-off", "preference-off", "both-off", "gpc-analytics-off", "withdraw"].includes(v);
export const savesSettings = (v: Variant) => usesSettings(v) && v !== "untouched" && v !== "preview";
export const changesChoice = (v: Variant) => savesSettings(v) || v === "preview" || v === "telemetry-off";
export const sendsGpc = (v: Variant) => v === "gpc" || v === "gpc-header" || v === "gpc-analytics-off";
export const sendsDnt = (v: Variant) => v === "dnt" || v === "dnt-header";

export type Step = { role: Role; page: number };
export function steps(v: Variant, pageCount: number, round: number): Step[] {
  if (v === "preview" || v === "untouched") return [{ role: "settings", page: 0 }];
  const prefix: Step[] = savesSettings(v)
    ? [{ role: "settings", page: 0 }, { role: "reopened", page: 0 }]
    : v === "telemetry-off" ? [{ role: "opt-out", page: 0 }, { role: "opt-out-reopened", page: 0 }] : [];
  const pages: Step[] = Array.from({ length: pageCount }, (_, i) => ({ role: "page", page: i + 1 }));
  // Load the last planned page first, before a settings change. Never count
  // this visit in the post-choice matrix, even on the reversed round.
  if (v === "withdraw") prefix.unshift({ role: "prior", page: pageCount });
  return prefix.concat(round % 2 ? pages : pages.reverse());
}

export function design(variants: Variant[], rounds: number, pageCount: number) {
  distinct(variants);
  const profiles = [];
  for (let round = 1; round <= rounds; round++) {
    // Alternate both condition order and page order to expose some order effects.
    for (const v of round % 2 ? variants : [...variants].reverse()) {
      profiles.push({ round, variant: v, steps: steps(v, pageCount, round) });
    }
  }
  check(profiles.reduce((n, p) => n + p.steps.length, 0) <= STEP_LIMIT);
  return profiles;
}

export function pathFor(plan: JourneyPlan, step: Step) {
  if (step.role === "page" || step.role === "prior") return plan.pages[step.page - 1];
  const control = step.role.startsWith("opt-out") ? plan.optOut : plan.settings;
  check(control);
  return control.path;
}

export function parsePlan(value: unknown): JourneyPlan {
  const p = readPlan(value);
  const url = new URL(p.origin);
  check(url.origin === p.origin && url.hostname.includes(".") &&
    url.hostname.split(".").every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part)));
  distinct(p.pages);
  const paths = new Set<string>();
  for (const profile of design(p.variants, p.rounds, p.pages.length)) {
    for (const step of profile.steps) paths.add(pathFor(p, step));
  }
  for (const k of [...paths, p.settings?.path, p.optOut?.path]) {
    if (k) check(!k.includes("//") && new URL(k, url).pathname === k);
  }
  for (const q of p.promises) check(paths.has(q.path) && q.phrase.trim().length >= 12);
  if (p.settings) {
    const c = p.settings;
    check(c.analyticsNo !== c.preferenceNo && c.analyticsKey !== c.preferenceKey);
    check((c.preferenceNo === null) === (c.preferenceKey === null));
  }
  if (p.variants.includes("preference-off") || p.variants.includes("both-off")) {
    check(p.settings?.preferenceNo && p.settings.preferenceKey &&
      p.settings.preferenceKey !== p.settings.analyticsKey && p.settings.preferenceNo !== p.settings.analyticsNo);
  }
  return p;
}

export function passivePlan(pages: string[], rounds = 2) {
  check(pages.length);
  const origin = new URL(pages[0]).origin;
  return parsePlan({
    schema: "sbl-journey-plan/1", origin,
    pages: pages.map(str => {
      const url = new URL(str);
      check(url.origin === origin && !url.username && !url.password && !/[?#\\\s]/.test(str) &&
        (url.href === str || str === origin));
      return url.pathname;
    }),
    variants: ["default", "gpc", "dnt"], rounds, settings: null, optOut: null, promises: []
  });
}

export function planSha256(p: JourneyPlan) {
  return sha256BytesHex(new TextEncoder().encode(canonicalJsonV3(p)));
}
