import type { Cookie } from "playwright";
import { sha256Hex } from "../../sha256";
import { partyKey } from "../../domain-utils";
import { crossSiteAncestor, topPageCookiesV3 } from "../cookie-scope";
import { attributeDomainV3 } from "../entity-catalog";
import { CMP_COOKIE_NAMES_V3, type RawCmpCookieV3 } from "../probes/consent-probe";
import type { CookieRecordV3, ScanPhaseName } from "../schema";
import { raceTimeout, type CdpReadSourceV3 } from "./cdp-read";
import { waitForScanOperationV3 } from "./wait-for-operation";

export const MAX_V3_COOKIES = 500;

type CookieSample = { first: ScanPhaseName; digest: string; changed?: ScanPhaseName };

// Chromium can keep a partitioned cookie and an ordinary cookie with the
// same domain, path and name. The leading dot distinguishes a domain cookie
// from a host-only cookie. Neither the value nor a change of value is an ID.
function cookieKey(cookie: Cookie): string {
  return JSON.stringify([
    cookie.domain.toLowerCase(), cookie.path, cookie.name,
    cookie.partitionKey, crossSiteAncestor(cookie)
  ]);
}

/** Only the phase of a sampled change leaves the collector. These transient
 * equality checks never identify a writer or survive into the report. */
export class CdpCookiesV3 {
  private readonly samples = new Map<string, CookieSample>();

  constructor(private readonly source: Pick<CdpReadSourceV3, "page" | "context" | "firstPartyReg" | "currentPhase">) {}

  private observe(cookie: Cookie, phase: ScanPhaseName): CookieSample {
    const key = cookieKey(cookie);
    const digest = sha256Hex(cookie.value);
    const previous = this.samples.get(key);
    if (!previous) {
      const sample = { first: phase, digest };
      this.samples.set(key, sample);
      return sample;
    }
    if (previous.digest !== digest) {
      previous.changed ??= phase;
      previous.digest = digest;
    }
    return previous;
  }

  async snapshotPhase(phase: ScanPhaseName, isCurrent: () => boolean): Promise<boolean> {
    // A page-target Storage.getCookies can return the default browser
    // context. Use the visit's context for every snapshot and the final jar.
    let cookies: Cookie[];
    try {
      cookies = await raceTimeout(this.source.context.cookies(), 1_500, []);
    } catch {
      return isCurrent();
    }
    if (!isCurrent()) return false;
    for (const cookie of cookies.slice(0, MAX_V3_COOKIES)) {
      if (typeof cookie.name !== "string" || !cookie.domain) continue;
      this.observe(cookie, phase);
    }
    return true;
  }

  async collect(signal?: AbortSignal) {
    const nowSec = Date.now() / 1000;
    const rawCmpCookies: RawCmpCookieV3[] = [];
    const cookies: CookieRecordV3[] = [];

    // Playwright checks domain, path and secure scope for a URL, but can
    // include cookies from other top-level sites. Check the partition too.
    let cmpCookiePageHostname: string | null = null;
    let selectedUrl: string | undefined;
    let applicable = new Map<string, Cookie>();
    const readScope = async (url: string) => {
      signal?.throwIfAborted();
      const copy = new Map<string, Cookie>();
      const scoped = await waitForScanOperationV3(topPageCookiesV3(this.source.context, url), signal);
      for (const cookie of scoped) {
        if (!CMP_COOKIE_NAMES_V3.has(cookie.name)) continue;
        const key = cookieKey(cookie);
        if (copy.has(key) || copy.size >= MAX_V3_COOKIES) throw Error("Ambiguous consent cookie scope");
        copy.set(key, cookie);
      }
      return copy;
    };
    try {
      selectedUrl = this.source.page.url();
      applicable = await readScope(selectedUrl);
      cmpCookiePageHostname = new URL(selectedUrl).hostname;
    } catch {
      cmpCookiePageHostname = null;
    }

    let jar: Cookie[];
    try {
      signal?.throwIfAborted();
      jar = await waitForScanOperationV3(this.source.context.cookies(), signal);
    } catch {
      return { cookies, cookieReadSucceeded: false, rawCmpCookies, cmpCookiePageHostname, omittedCookies: 0 };
    }

    // A consent cookie can fall beyond the stored slice. Scan the full
    // jar for these cookies and bound the transient set separately.
    const remaining = new Map(applicable);
    for (const raw of jar) {
      const { name, domain, path, value } = raw;
      if (!name || !domain) continue;
      if (CMP_COOKIE_NAMES_V3.has(name) && typeof raw.value === "string") {
        // A changed or missing applicable copy must not make its sibling
        // look unique. Compare only in memory, across these two reads.
        if (rawCmpCookies.length >= MAX_V3_COOKIES) {
          cmpCookiePageHostname = null;
          break;
        }
        const key = cookieKey(raw);
        const selected = remaining.get(key);
        if (selected && (selected.value !== value || selected.secure !== raw.secure)) cmpCookiePageHostname = null;
        remaining.delete(key);
        rawCmpCookies.push({
          name,
          value,
          domain,
          path,
          appliesToPage: selected !== undefined
        });
      }
    }

    if (remaining.size) cmpCookiePageHostname = null;
    if (cmpCookiePageHostname && selectedUrl) {
      try {
        // An extra copy in the full jar may be on another path, or it
        // may have appeared since the scoped read. Ask the browser again
        // only when that distinction could change a positive reading.
        if (applicable.size && rawCmpCookies.some(cookie => !cookie.appliesToPage)) {
          const after = await readScope(selectedUrl);
          if (after.size !== applicable.size) cmpCookiePageHostname = null;
          for (const [key, cookie] of applicable) {
            const current = after.get(key);
            if (!current || cookie.value !== current.value || cookie.secure !== current.secure) cmpCookiePageHostname = null;
          }
        }
        if (selectedUrl !== this.source.page.url()) cmpCookiePageHostname = null;
      } catch {
        cmpCookiePageHostname = null;
      }
    }
    if (!cmpCookiePageHostname) rawCmpCookies.length = 0;

    const omittedCookies = Math.max(0, jar.length - MAX_V3_COOKIES);
    for (const raw of jar.slice(0, MAX_V3_COOKIES)) {
      // A Set-Cookie token without '=' can produce an empty name. Never
      // use its value as a substitute name or as a key in exported data.
      const name = raw.name === "" ? "[unnamed]" : raw.name;
      const domain = String(raw.domain ?? "").replace(/^\./, "").toLowerCase();
      if (!name || !domain) continue;
      const reg = partyKey(domain).toLowerCase();
      const thirdParty = reg !== this.source.firstPartyReg;
      const expires = typeof raw.expires === "number" ? raw.expires : -1;
      const isSession = expires <= 0;
      const ttlDays = isSession ? null : Math.max(0, Math.round(((expires - nowSec) / 86_400) * 10) / 10);
      const httpOnly = Boolean(raw.httpOnly);
      // A setter call can fail, delete a cookie or target another domain,
      // path or partition. Only HttpOnly rules out a script setter here.
      const setVia: CookieRecordV3["setVia"] = httpOnly ? "http" : "unknown";

      const cookiePath = typeof raw.path === "string" ? raw.path : "/";
      const sample = this.observe(raw, this.source.currentPhase);
      cookies.push({
        name,
        domain,
        registrableDomain: reg,
        path: cookiePath,
        sameSite:
          typeof raw.sameSite === "string" && raw.sameSite.trim().length > 0 ? raw.sameSite.trim() : "Unspecified",
        secure: Boolean(raw.secure),
        httpOnly,
        session: isSession,
        thirdParty,
        ttlDays,
        partitionKey: raw.partitionKey || null,
        setVia,
        phase: sample.first,
        ...(sample.changed ? { observations: { changedIn: sample.changed } } : {}),
        entity: attributeDomainV3(domain, { registrableDomain: reg })
      });
    }

    return { cookies, cookieReadSucceeded: true, rawCmpCookies, cmpCookiePageHostname, omittedCookies };
  }
}
