import type { Page } from "playwright";
import { POLICY_SHELL_SUSPECT_MAX_CHARS } from "../../privacy-policy";
import { partyKey } from "../../domain-utils";
import { attributeDomainV3, isTrackingCategoryV3 } from "../entity-catalog";
import { extractThirdPartyRedirectHopsV3 } from "../entity-evidence";
import {
  analyzePolicyTextV3,
  isPolicyDestinationV3,
  POLICY_LINK_TEXT_RE,
  POLICY_PATH_RE,
  selectPrivacyPolicyUrlV3,
  type PolicyLinkCandidateV3
} from "../probes/policy-probe";
import type { PolicySummaryV3, ScanArmV3 } from "../schema";
import { withEvalTimeout, type InteractionPhaseV3 } from "./interaction-phase";
import { waitForScanOperationV3 } from "./wait-for-operation";

type PolicyPageV3 = {
  url: string;
  title: string;
  headings: string[];
  text: string;
  truncated: boolean;
  settled: boolean;
  language: string | null;
};

export type PolicyCacheV3 = Map<string, Promise<PolicyPageV3 | null>>;
type PolicyEvidence = Pick<ScanArmV3, "network" | "cnameCloaks">;

function observedTrackingEntities({ network, cnameCloaks }: PolicyEvidence, firstPartyReg: string): string[] {
  // Cross-check ONLY curated tracking entities (advertising, analytics,
  // session-replay, CDP, identity brokers, tag managers, marketing automation,
  // sGTM) and CNAME-cloaked trackers — never flag CDNs, CMPs, anti-bot,
  // error monitors, or uncurated gov/infra domains as undisclosed trackers.
  return [
    ...new Set([
      ...network
        .filter(
          (r) =>
            !r.shields.blocked &&
            !r.fromServiceWorker &&
            r.thirdParty &&
            r.entity &&
            r.entity.confidence === "curated" &&
            isTrackingCategoryV3(r.entity.category)
        )
        .map((r) => r.entity!.entity),
      ...network.flatMap((r) => {
        // The redirecting servers already answered, independently of what
        // happened at the final address. Local worker redirects are excluded
        // by the collector before it appends a hop to this list.
        return extractThirdPartyRedirectHopsV3(r, firstPartyReg)
          .map((hop) => attributeDomainV3(hop.host, { registrableDomain: hop.registrableDomain }))
          .filter((ent): ent is NonNullable<typeof ent> =>
            Boolean(ent && ent.confidence === "curated" && isTrackingCategoryV3(ent.category))
          )
          .map((ent) => ent.entity);
      }),
      ...cnameCloaks
        .filter((c) => isTrackingCategoryV3(c.entity.category))
        .map((c) => c.entity.entity)
    ])
  ];
}

export async function runPolicyPhaseV3(phase: InteractionPhaseV3, input: {
  enabled: boolean;
  firstPartyReg: string;
  openPage: () => Promise<Page | null>;
  cache?: PolicyCacheV3;
  evidence: PolicyEvidence;
  probes: Pick<ScanArmV3["probes"], "policy">;
}): Promise<PolicySummaryV3 | null> {
  const { enabled, firstPartyReg, openPage, cache, evidence, probes } = input;
  if (!enabled || phase.loadOutcome !== "ok" || phase.deadlineExceeded) {
    const reason = !enabled ? "probe-disabled" : phase.deadlineExceeded ? "arm-deadline-exceeded" : phase.loadOutcome;
    probes.policy = { status: "skipped", reason };
    phase.finish({ status: "skipped", reason });
    return null;
  }
  const unavailable = (reason: string) => {
    probes.policy = phase.deadlineExceeded
      ? { status: "partial", reason: "arm-deadline-exceeded" }
      : { status: "unavailable", reason };
  };

  let policy: PolicySummaryV3 | null = null;
  try {
    const { selected, reason } = await findPolicyLinkV3(phase.page, firstPartyReg, phase.signal);
    phase.signal.throwIfAborted();
    if (!selected) {
      unavailable(reason);
    } else {
      const fetched = await waitForScanOperationV3(
        fetchPolicyTextShared(openPage, selected.url, cache, phase.signal),
        phase.signal
      );
      if (!fetched) {
        unavailable("policy-fetch-failed");
      } else if (!fetched.settled) {
        unavailable("policy-coverage-unverified");
      } else if (!isPolicyDestinationV3(fetched, firstPartyReg, partyKey)) {
        unavailable("policy-destination-unverified");
      } else {
        policy = analyzePolicyTextV3({
          url: fetched.url,
          text: fetched.text,
          language: fetched.language,
          fromIframe: selected.fromIframe,
          truncated: fetched.truncated,
          observedEntities: observedTrackingEntities(evidence, firstPartyReg)
        });
        if (!policy) {
          unavailable("policy-text-unreadable");
        } else if (fetched.truncated && probes.policy.status === "complete") {
          probes.policy = { status: "partial", reason: "policy-text-truncated" };
        }
      }
    }
    phase.finish({
      status: !phase.deadlineExceeded && policy ? "completed" : "partial",
      ...(phase.deadlineExceeded ? { reason: "arm-deadline-exceeded" } : {})
    });
  } catch {
    phase.assertNotAborted();
    unavailable("policy-probe-error");
    phase.finish({ status: phase.deadlineExceeded ? "partial" : "failed", reason: probes.policy.reason });
  }
  return policy;
}

export async function findPolicyLinkV3(page: Pick<Page, "frames" | "mainFrame">, firstPartyReg: string, signal?: AbortSignal) {
  const candidates: PolicyLinkCandidateV3[] = [];
  let failure: "policy-link-timeout" | "policy-probe-error" | undefined;
  for (const frame of page.frames()) {
    signal?.throwIfAborted();
    const isIframe = frame !== page.mainFrame();
    try {
      const links = await withEvalTimeout(
        frame.evaluate(({ path, label }) => {
          const res: { href: string; text: string }[] = [];
          let incomplete = false;
          const pathMatch = new RegExp(path, "i"), textMatch = new RegExp(label, "iu");
          const seen = new Set<string>();
          for (const selector of ["footer a[href], [role=contentinfo] a[href]", "a[href]"]) {
            const links = document.querySelectorAll<HTMLAnchorElement>(selector);
            if (links.length > 10_000) incomplete = true;
            for (let i = 0; i < Math.min(links.length, 10_000); i++) {
              if (res.length === 400) { incomplete = true; break; }
              const anchor = links[i];
              if (!anchor.href) continue;
              if (anchor.href.length > 8192) { incomplete = true; continue; }
              const text = (anchor.innerText || anchor.getAttribute("aria-label") || "").trim().slice(0, 120);
              if (!pathMatch.test(anchor.pathname) && !textMatch.test(text)) continue;
              const key = JSON.stringify([anchor.href, text]);
              if (seen.has(key)) continue;
              seen.add(key);
              res.push({ href: anchor.href, text });
            }
          }
          return { candidates: res, incomplete };
        }, { path: POLICY_PATH_RE.source, label: POLICY_LINK_TEXT_RE.source }),
        4_000,
        null
      );
      if (links === null) {
        failure = "policy-link-timeout";
        continue;
      }
      if (links.incomplete) failure ??= "policy-probe-error";
      for (const link of links.candidates) candidates.push({ ...link, fromIframe: isIframe });
    } catch {
      failure ??= "policy-probe-error";
    }
  }
  // A readable frame can still provide the policy. Only a finished search
  // can support a negative result when no candidate qualifies.
  const selected = selectPrivacyPolicyUrlV3(candidates, firstPartyReg, partyKey);
  return selected
    ? { selected, reason: null } as const
    : { selected: null, reason: failure ?? "no-policy-link-found" } as const;
}

async function fetchPolicyTextShared(
  openPage: () => Promise<Page | null>,
  url: string,
  cache: PolicyCacheV3 | undefined,
  signal: AbortSignal
): Promise<PolicyPageV3 | null> {
  const load = async () => {
    const policyPage = await openPage();
    if (!policyPage) return null;
    try {
      signal.throwIfAborted();
      const resp = await policyPage.goto(url, { waitUntil: "domcontentloaded", timeout: 10_000 });
      signal.throwIfAborted();
      if (!resp?.ok()) return null;
      return await withEvalTimeout(
        policyPage.evaluate(async shortRead => {
          // Wait inside the existing evaluation budget. A late script can
          // replace a complete-looking shell after DOMContentLoaded. Compare
          // text in the page so only the final bounded read crosses CDP.
          let previous = "";
          let previousUrl = "";
          let stable = 0;
          let settled = false;
          let fullText = "";
          const finalSample = 13;
          for (let sample = 0; sample <= finalSample; sample++) {
            if (sample) await new Promise<void>(resolve => setTimeout(resolve, 250));
            fullText = document.body?.innerText || "";
            const current = fullText.slice(0, 250_000);
            const short = current.trim().length < shortRead;
            stable = current && current === previous && location.href === previousUrl ? stable + 1 : 0;
            // A short shell can stay stable while a deferred body loads.
            // Use the full sampling window for it even if it settled early.
            if ((!short || sample === finalSample) && stable >= (short ? 6 : 3) && document.readyState === "complete") {
              settled = true;
              break;
            }
            previous = current;
            previousUrl = location.href;
          }
          return {
            settled,
            url: location.href,
            title: document.title.slice(0, 256),
            headings: Array.from(document.querySelectorAll("h1")).slice(0, 8)
              .filter(h => !h.closest("a,nav,footer,[role=navigation]") && !h.querySelector("a[href]") &&
                h.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))
              .map(h => h.innerText.slice(0, 256)),
            text: fullText.slice(0, 250_000),
            truncated: fullText.length > 250_000,
            language:
              typeof document.documentElement?.lang === "string"
                ? document.documentElement.lang.trim().slice(0, 32) || null
                : null
          };
        }, POLICY_SHELL_SUSPECT_MAX_CHARS),
        4_000,
        null
      );
    } catch {
      return null;
    } finally {
      // The context owns the page if this close never answers.
      void policyPage.close().catch(() => {});
    }
  };

  if (!cache) return load();
  const cached = cache.get(url);
  if (cached) return cached;
  const promise = load();
  cache.set(url, promise);
  return promise;
}
