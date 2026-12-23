import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import {
  buildPrivacyPolicySummary,
  classifyEntityMentions,
  ENTITY_ALIASES,
  ENTITY_NAME_PATTERNS,
  extractPolicyClaims,
  isCurrentlyCheckablePolicyClaim,
  isAllowedPrivacyPolicyUrl,
  MIN_POLICY_TEXT_LENGTH,
  offersPrivacyPolicyLink,
  pickPrivacyPolicyLink,
  POLICY_HUB_MAX_PROSE_CHARS,
  policyProseCharacters,
  policyUrlIsSiteRoot,
  privacyPolicyDocumentQualifies,
  privacyPolicyPageIsHub
} from "./privacy-policy";
import { isTrackingRelatedEntity } from "./service-role";
import { trackerCatalogRecords } from "./tracker-catalog";

const PAD = " Lorem ipsum privacy boilerplate.".repeat(30);

test("cookie denials cannot borrow negation or drop a qualification", () => {
  for (const quote of [
    "We do not sell personal information, but we do use third-party cookies.",
    "We do not sell personal information; we use cookies.",
    "We do not use third-party cookies for advertising.",
    "We do not use cookies unless you consent.",
    "We do not use cookies, except for authentication.",
    "We currently do not use cookies.",
    "We do not allow partners to use third-party cookies."
  ]) {
    assert.equal(extractPolicyClaims(quote).some(c => c.kind.includes("cookies")), false, quote);
    for (const kind of ["no-cookies", "no-third-party-cookies"] as const) {
      assert.equal(isCurrentlyCheckablePolicyClaim({kind, quote}), false, quote);
    }
  }
  for (const quote of ["We never use any cookies.", "No cookies are stored on this site."]) {
    assert.deepEqual(extractPolicyClaims(quote).map(c => c.kind), ["no-cookies"]);
  }
});

test("catalog entity names recognize their parent company aliases", () => {
  assert.deepEqual(classifyEntityMentions("Our partners include Amazon and Oracle.", ["Amazon Ads", "Oracle Advertising", "Google"]), {
    mentioned: ["Amazon Ads", "Oracle Advertising"], unmentioned: ["Google"]
  });
});

test("Privacy Centre is not mistaken for a localized settings link", () => {
  assert.equal(pickPrivacyPolicyLink([{href: "https://shop.example/privacy", text: "Privacy Centre"}], "shop.example", "https://shop.example/"), "https://shop.example/privacy");
  assert.equal(pickPrivacyPolicyLink([{href: "https://shop.example/privacy", text: "Centre de preferences"}], "shop.example", "https://shop.example/"), null);
});

test("isAllowedPrivacyPolicyUrl keeps redirects within the site or an approved policy host", () => {
  assert.equal(isAllowedPrivacyPolicyUrl("https://legal.shop.example/privacy", "www.shop.example"), true);
  assert.equal(isAllowedPrivacyPolicyUrl("https://app.termly.io/document/privacy-policy/abc", "shop.example"), true);
  assert.equal(isAllowedPrivacyPolicyUrl("https://policies.other.example/privacy", "shop.example"), false);
  assert.equal(isAllowedPrivacyPolicyUrl("javascript:alert(1)", "shop.example"), false);
  assert.equal(isAllowedPrivacyPolicyUrl("not a url", "shop.example"), false);
});

test("policyUrlIsSiteRoot recognizes only a bare site root, never a redacted or addressed path", () => {
  assert.equal(policyUrlIsSiteRoot("https://www.bing.com/"), true);
  assert.equal(policyUrlIsSiteRoot("https://www.bing.com"), true);
  assert.equal(policyUrlIsSiteRoot("https://{label}.example.com/"), true);
  // A generalized segment hides a real path, usually the policy's own.
  assert.equal(policyUrlIsSiteRoot("https://www.eharmony.com/{seg}"), false);
  assert.equal(policyUrlIsSiteRoot("https://www.nasa.gov/privacy"), false);
  // A query can address a real policy page at the root path.
  assert.equal(policyUrlIsSiteRoot("https://blog.example/?page_id=3"), false);
  assert.equal(policyUrlIsSiteRoot("{invalid-url}"), false);
  assert.equal(policyUrlIsSiteRoot("ftp://example.com/"), false);
});

test("pickPrivacyPolicyLink prefers a same-site privacy policy link", () => {
  const url = pickPrivacyPolicyLink(
    [
      { href: "https://cdn.partner.example/privacy", text: "Privacy Policy" },
      { href: "https://shop.example/legal/privacy-policy", text: "Privacy Policy" },
      { href: "https://shop.example/careers", text: "Careers" }
    ],
    "www.shop.example",
    "https://www.shop.example/"
  );
  assert.equal(url, "https://shop.example/legal/privacy-policy");
});

test("pickPrivacyPolicyLink picks the real /privacy/ policy over a 'Privacy features' marketing page", () => {
  // Reproduces the brave.com miss: the marketing link's text contains the word
  // "privacy" while the actual policy's link text ("Brave Browser") does not.
  const url = pickPrivacyPolicyLink(
    [
      { href: "https://brave.com/privacy-features/", text: "Privacy features" },
      { href: "https://brave.com/web-standards-at-brave/4-global-privacy-control/", text: "Global Privacy Control" },
      { href: "https://brave.com/privacy-updates/", text: "Privacy updates" },
      { href: "https://brave.com/privacy/browser/", text: "Brave Browser" },
      { href: "https://brave.com/privacy/website/", text: "Website & email" }
    ],
    "brave.com",
    "https://brave.com/"
  );
  assert.equal(url, "https://brave.com/privacy/browser/");
});

test("pickPrivacyPolicyLink breaks ties toward the shallowest (most canonical) policy path", () => {
  const url = pickPrivacyPolicyLink(
    [
      { href: "https://shop.example/legal/privacy/mobile-app/", text: "Privacy" },
      { href: "https://shop.example/privacy/", text: "Privacy" }
    ],
    "shop.example",
    "https://shop.example/"
  );
  assert.equal(url, "https://shop.example/privacy/");
});

test("pickPrivacyPolicyLink ignores a bare 'privacy' mention with no policy path", () => {
  assert.equal(
    pickPrivacyPolicyLink(
      [
        { href: "https://shop.example/why-privacy-matters", text: "Why privacy matters to us" },
        { href: "https://shop.example/blog/privacy-tips", text: "Our privacy tips" }
      ],
      "shop.example",
      "https://shop.example/"
    ),
    null
  );
});

test("pickPrivacyPolicyLink accepts a known policy-hosting service but not arbitrary off-site policies", () => {
  // A CMP-hosted document is still the site's own policy.
  assert.equal(
    pickPrivacyPolicyLink([{ href: "https://app.termly.io/document/privacy-policy/abc", text: "Privacy Policy" }], "shop.example", "https://shop.example/"),
    "https://app.termly.io/document/privacy-policy/abc"
  );
  // Another company's policy (Cloudflare challenge page, reCAPTCHA badge) must
  // never be attributed to the scanned site.
  assert.equal(
    pickPrivacyPolicyLink(
      [
        { href: "https://www.cloudflare.com/privacypolicy/", text: "Privacy Policy" },
        { href: "https://policies.google.com/privacy", text: "Privacy Policy" }
      ],
      "shop.example",
      "https://shop.example/"
    ),
    null
  );
});

test("pickPrivacyPolicyLink never picks Do Not Sell opt-out links or non-http schemes", () => {
  assert.equal(
    pickPrivacyPolicyLink(
      [
        { href: "https://shop.example/dns", text: "Do Not Sell My Personal Information" },
        { href: "javascript:openPrivacy()", text: "Privacy Policy" }
      ],
      "shop.example",
      "https://shop.example/"
    ),
    null
  );
});

test("pickPrivacyPolicyLink recognizes exact localized policy paths without relying on link text", () => {
  const cases = [
    {
      locale: "Spanish policy",
      href: "https://shop.example/legal/politica-de-privacidad",
      text: "Legal"
    },
    {
      locale: "Spanish privacy notice",
      href: "https://shop.example/legal/aviso-de-privacidad.html",
      text: "Legal"
    },
    {
      locale: "French policy",
      href: "https://shop.example/legal/politique-de-confidentialite",
      text: "Legal"
    },
    {
      locale: "French percent-encoded path",
      href: "https://shop.example/legal/politique-de-confidentialit%C3%A9",
      text: "Legal"
    },
    {
      locale: "German declaration",
      href: "https://shop.example/legal/datenschutzerklaerung",
      text: "Legal"
    },
    {
      locale: "German percent-encoded declaration",
      href: "https://shop.example/legal/datenschutzerkl%C3%A4rung",
      text: "Legal"
    },
    {
      locale: "Dutch policy",
      href: "https://shop.example/legal/privacybeleid",
      text: "Legal"
    },
    {
      locale: "Dutch statement",
      href: "https://shop.example/legal/privacyverklaring",
      text: "Legal"
    },
    {
      locale: "Portuguese policy",
      href: "https://shop.example/legal/politica-de-privacidade",
      text: "Legal"
    },
    {
      locale: "Portuguese notice",
      href: "https://shop.example/legal/aviso-de-privacidade",
      text: "Legal"
    }
  ];

  for (const fixture of cases) {
    assert.equal(
      pickPrivacyPolicyLink([{ href: fixture.href, text: fixture.text }], "shop.example", "https://shop.example/"),
      fixture.href,
      fixture.locale
    );
  }
});

test("pickPrivacyPolicyLink accepts localized policy labels on a generic legal path", () => {
  for (const fixture of [
    { href: "https://shop.example/legal/es", text: "Política de privacidad" },
    { href: "https://shop.example/legal/es-notice", text: "Declaración de privacidad" },
    { href: "https://shop.example/legal/fr", text: "Politique de confidentialité" },
    { href: "https://shop.example/legal/fr-data", text: "Politique de protection des données" },
    { href: "https://shop.example/legal/de", text: "Datenschutzerklärung" },
    { href: "https://shop.example/legal/de-notice", text: "Datenschutzhinweise" },
    { href: "https://shop.example/legal/nl", text: "Privacyverklaring" },
    { href: "https://shop.example/legal/nl-data", text: "Gegevensbeschermingsbeleid" },
    { href: "https://shop.example/legal/pt", text: "Política de privacidade" },
    { href: "https://shop.example/legal/pt-notice", text: "Declaração de privacidade" },
    { href: "https://shop.example/legal/pt-data", text: "Política de proteção de dados" },
    { href: "https://shop.example/legal/it", text: "Informativa sulla privacy" },
    { href: "https://shop.example/legal/sv", text: "Integritetspolicy" },
    { href: "https://shop.example/legal/fi", text: "Tietosuojaseloste" },
    { href: "https://shop.example/legal/fi-practice", text: "Tietosuojakäytäntö" },
    // Turkish keeps its dotless i through accent stripping, so "politikası"
    // never becomes the ASCII "politikasi" the href carries.
    { href: "https://shop.example/legal/tr", text: "Gizlilik Politikası" },
    { href: "https://shop.example/legal/tr-notice", text: "Gizlilik Bildirimi" },
    { href: "https://shop.example/legal/cs", text: "Zásady ochrany soukromí" },
    { href: "https://shop.example/legal/hu", text: "Adatvédelmi tájékoztató" },
    // The Nordic ae ligature survives accent stripping the same way.
    { href: "https://shop.example/legal/no", text: "Personvernerklæring" },
    { href: "https://shop.example/legal/no-ascii", text: "Personvernerklaering" },
    { href: "https://shop.example/legal/da", text: "Politik om personoplysninger" },
    { href: "https://shop.example/legal/pl", text: "Polityka prywatności" }
  ]) {
    assert.equal(
      pickPrivacyPolicyLink([{ href: fixture.href, text: fixture.text }], "shop.example", "https://shop.example/"),
      fixture.href,
      fixture.text
    );
  }
});

// One vocabulary, two files: the bounded in-page collector decides WHICH links
// come back and this selector decides which of them is the policy. A stem the
// collector matches but the selector cannot score is published as "the site
// offers no policy link", an instrument gap reported as a property of the site.
// Derive the cases from the collector's own declared list rather than from a
// hand-written fixture set, so a stem added there without an answer here fails.
test("every policy-link stem the bounded collector matches is answerable at the selector", async () => {
  // href/text pairs a real site would publish for each collector stem. The
  // collector lowercases but does not strip accents, so at least one of the two
  // must contain the stem verbatim in lower case, exactly as the page probe
  // tests it.
  const answers: Record<string, { href: string; text: string }> = {
    privacy: { href: "https://shop.example/privacy", text: "Privacy Policy" },
    privacidad: { href: "https://shop.example/politica-de-privacidad", text: "Política de privacidad" },
    privacidade: { href: "https://shop.example/politica-de-privacidade", text: "Política de privacidade" },
    privatezza: { href: "https://shop.example/informativa-privatezza", text: "Informativa sulla privatezza" },
    datenschutz: { href: "https://shop.example/datenschutzerklaerung", text: "Datenschutzerklärung" },
    confidentialit: { href: "https://shop.example/politique-de-confidentialite", text: "Politique de confidentialité" },
    "protection des donn": { href: "https://shop.example/legal/fr", text: "Politique de protection des données" },
    gegevensbescherming: { href: "https://shop.example/gegevensbeschermingsbeleid", text: "Juridisch" },
    "protecao de dados": { href: "https://shop.example/legal/pt", text: "Politica de protecao de dados" },
    "proteção de dados": { href: "https://shop.example/legal/pt-br", text: "Política de proteção de dados" },
    personvern: { href: "https://shop.example/personvernerklaering", text: "Personvernerklæring" },
    integritetspolicy: { href: "https://shop.example/integritetspolicy", text: "Integritetspolicy" },
    tietosuoja: { href: "https://shop.example/tietosuojaseloste", text: "Tietosuojaseloste" },
    privatlivspolitik: { href: "https://shop.example/da", text: "Privatlivspolitik" },
    persondatapolitik: { href: "https://shop.example/da", text: "Persondatapolitik" },
    "adatvédelmi": { href: "https://shop.example/hu", text: "Adatvédelmi tájékoztató" },
    personoplysninger: {
      href: "https://shop.example/politik-om-personoplysninger",
      text: "Politik om personoplysninger"
    },
    prywatno: { href: "https://shop.example/polityka-prywatnosci", text: "Polityka prywatności" },
    gizlilik: { href: "https://shop.example/gizlilik-politikasi", text: "Gizlilik Politikası" },
    soukrom: { href: "https://shop.example/ochrana-soukromi", text: "Ochrana soukromí" },
    adatvedelmi: { href: "https://shop.example/adatvedelmi-tajekoztato", text: "Adatvédelmi tájékoztató" }
  };

  const collector = await readFile(path.join(process.cwd(), "lib/bounded-page-collector.ts"), "utf8");
  const declaration = /const POLICY_LINK_TERMS = \[([\s\S]*?)\];/.exec(collector);
  assert.ok(declaration, "the bounded collector must declare POLICY_LINK_TERMS");
  const stems = (declaration[1].replace(/\/\/[^\n]*/g, "").match(/"([^"]*)"/g) ?? []).map((quoted) =>
    quoted.slice(1, -1)
  );
  assert.ok(stems.length >= 10, `parsed too few collector stems: ${stems.length}`);

  for (const stem of stems) {
    const answer = answers[stem];
    assert.ok(answer, `collector stem "${stem}" has no selector answer`);
    assert.ok(
      answer.href.toLowerCase().includes(stem) || answer.text.toLowerCase().includes(stem),
      `the fixture for "${stem}" would not be collected in the first place`
    );
    assert.equal(
      pickPrivacyPolicyLink([answer], "shop.example", "https://shop.example/"),
      answer.href,
      `collector stem "${stem}" is collected but scores too low at the selector`
    );
  }

  for (const stem of Object.keys(answers)) {
    assert.ok(stems.includes(stem), `stale selector answer for a stem the collector no longer matches: "${stem}"`);
  }
});

test("pickPrivacyPolicyLink keeps localized marketing, preferences, and bare mentions out", () => {
  assert.equal(
    pickPrivacyPolicyLink(
      [
        { href: "https://shop.example/blog/por-que-la-privacidad-importa", text: "Por qué importa la privacidad" },
        { href: "https://shop.example/legal/es", text: "Cómo redactar una política de privacidad" },
        { href: "https://shop.example/legal/fr", text: "Guide de la politique de confidentialité" },
        { href: "https://shop.example/legal/de", text: "Was gehört in eine Datenschutzerklärung?" },
        { href: "https://shop.example/legal/nl", text: "Voorbeeld privacyverklaring" },
        { href: "https://shop.example/legal/pt", text: "Modelo de política de privacidade" },
        { href: "https://shop.example/privacidad", text: "Preferencias de privacidad" },
        { href: "https://shop.example/confidentialite", text: "Préférences de confidentialité" },
        { href: "https://shop.example/datenschutz", text: "Datenschutz-Tipps" },
        { href: "https://shop.example/privacybeleid", text: "Voorbeeld privacybeleid" },
        { href: "https://shop.example/privacidade", text: "Dicas de privacidade" },
        { href: "https://shop.example/legal%2Fprivacy", text: "Legal" },
        { href: "https://shop.example/gdpr", text: "GDPR" },
        // The added localized nouns stay as weak on their own as bare
        // "privacy": a label has to name a policy, notice, or statement.
        { href: "https://shop.example/legal/sv", text: "Integritet" },
        { href: "https://shop.example/legal/no", text: "Personvern" },
        { href: "https://shop.example/legal/fi", text: "Tietosuoja" },
        { href: "https://shop.example/legal/hu", text: "Adatvédelem" }
      ],
      "shop.example",
      "https://shop.example/"
    ),
    null
  );
});

test("pickPrivacyPolicyLink never attributes a localized policy to another site", () => {
  assert.equal(
    pickPrivacyPolicyLink(
      [{ href: "https://other.example/legal", text: "Política de privacidad" }],
      "shop.example",
      "https://shop.example/"
    ),
    null
  );
});

test("pickPrivacyPolicyLink never picks a policy-labeled link back to the site root or the scanned page", () => {
  // The bing.com shape: a text-only "Privacy Statement" link whose href is the
  // homepage. Before, it tied a real policy path on score and won the depth
  // tie-break, so the homepage was read as the policy.
  assert.equal(
    pickPrivacyPolicyLink(
      [
        { href: "https://shop.example/", text: "Privacy Statement" },
        { href: "https://shop.example/legal/privacy", text: "Legal" }
      ],
      "shop.example",
      "https://shop.example/"
    ),
    "https://shop.example/legal/privacy"
  );

  const scannedProduct = "https://shop.example/products/lamp?color=red";
  for (const href of [
    "https://shop.example/",
    // The root by path: stored URLs keep only origin and path.
    "https://shop.example/?ref=footer",
    // A script-driven link whose href is "#" resolves to the scanned page.
    "https://shop.example/products/lamp?color=red#",
    "https://shop.example/products/lamp/"
  ]) {
    const links = [{ href, text: "Privacy Policy" }];
    assert.equal(pickPrivacyPolicyLink(links, "shop.example", scannedProduct), null, href);
    // The page still OFFERS a policy link; the scanner just cannot read one.
    assert.equal(offersPrivacyPolicyLink(links, "shop.example"), true, href);
  }

  // A text-only link elsewhere on the site stays eligible, and so does a link
  // back to the scanned page when that page is itself a policy path.
  assert.equal(
    pickPrivacyPolicyLink([{ href: "https://shop.example/legal", text: "Privacy Policy" }], "shop.example", scannedProduct),
    "https://shop.example/legal"
  );
  assert.equal(
    pickPrivacyPolicyLink(
      [{ href: "https://shop.example/privacy#", text: "Privacy Policy" }],
      "shop.example",
      "https://shop.example/privacy"
    ),
    "https://shop.example/privacy#"
  );
  // The same path on another host of the site is another document.
  assert.equal(
    pickPrivacyPolicyLink(
      [{ href: "https://legal.shop.example/products/lamp", text: "Privacy Policy" }],
      "shop.example",
      scannedProduct
    ),
    "https://legal.shop.example/products/lamp"
  );
  assert.equal(offersPrivacyPolicyLink([{ href: "https://shop.example/about", text: "About us" }], "shop.example"), false);
});

const POLICY_BODY =
  `Privacy Policy. This privacy policy explains what we collect and why. ${PAD}`;
const HOMEPAGE_BODY =
  `Welcome to our shop. Lamps, rugs and chairs. ${PAD} Terms of use. Privacy Policy. Contact.`;

function qualifies(overrides: Partial<Parameters<typeof privacyPolicyDocumentQualifies>[0]>): boolean {
  return privacyPolicyDocumentQualifies({
    selectedUrl: "https://shop.example/privacy-policy",
    landedUrl: "https://shop.example/privacy-policy",
    scannedPageUrl: "https://shop.example/",
    title: "Privacy Policy | Shop",
    headings: ["Privacy Policy"],
    text: POLICY_BODY,
    ...overrides
  });
}

test("privacyPolicyDocumentQualifies accepts a policy document", () => {
  assert.equal(qualifies({}), true);
  // A redirect that keeps a policy path, including a localized one.
  assert.equal(qualifies({ landedUrl: "https://legal.shop.example/en-us/privacy/" }), true);
  assert.equal(
    qualifies({
      landedUrl: "https://shop.example/de/datenschutz",
      title: "Datenschutzerklärung | Shop",
      headings: ["Datenschutzerklärung"],
      text: `Verantwortlicher im Sinne der Datenschutz-Grundverordnung ist die Shop GmbH. ${PAD}`
    }),
    true
  );
  // A bare "Privacy" title or heading is how many policies label themselves.
  assert.equal(qualifies({ title: "Privacy", headings: [], text: `How we handle your data. ${PAD}` }), true);
  assert.equal(qualifies({ title: "Shop", headings: ["Privacy"], text: `How we handle your data. ${PAD}` }), true);
  // Running text alone suffices, in any language the selector reads.
  assert.equal(qualifies({ title: "", headings: [], text: `Bu gizlilik politikası verilerinizi açıklar. ${PAD}` }), true);
  assert.equal(qualifies({ title: "", headings: [], text: `Consulte nuestra política de privacidad. ${PAD}` }), true);
  // A text-only link to a generic path is judged by its content.
  assert.equal(
    qualifies({ selectedUrl: "https://shop.example/legal", landedUrl: "https://shop.example/legal" }),
    true
  );
});

test("privacyPolicyDocumentQualifies rejects a same-site page that is not the policy", () => {
  // Each case keeps site chrome with a "Privacy Policy" footer label in its
  // text, which is what every page of a real site carries: the text signal
  // alone never tells these apart from a policy.
  const chrome = { text: HOMEPAGE_BODY, title: "Shop", headings: ["Shop"] };

  // A policy link that redirects to the homepage.
  assert.equal(qualifies({ ...chrome, landedUrl: "https://shop.example/" }), false);
  // A policy path that redirects to a page whose path names no policy.
  assert.equal(qualifies({ ...chrome, landedUrl: "https://shop.example/welcome" }), false);
  // A text-only policy link that redirects to the homepage or back to the
  // scanned page itself.
  assert.equal(
    qualifies({ ...chrome, selectedUrl: "https://shop.example/legal", landedUrl: "https://shop.example/" }),
    false
  );
  assert.equal(
    qualifies({
      ...chrome,
      selectedUrl: "https://shop.example/legal",
      landedUrl: "https://shop.example/products/lamp",
      scannedPageUrl: "https://shop.example/products/lamp"
    }),
    false
  );
  // A soft 404 answered with status 200 at the policy path, announced by its
  // title or by its heading, even when the title otherwise reads as a policy.
  for (const announcement of [
    { title: "Page not found | Shop", headings: ["Shop"] },
    { title: "404 | Shop", headings: [] },
    { title: "Shop", headings: ["Shop", "Sorry, this page could not be found"] },
    { title: "Privacy Policy | Shop", headings: ["Oops! That page can’t be found."] },
    { title: "Seite nicht gefunden", headings: [] },
    { title: "Shop", headings: ["Página no encontrada"] },
    // Soft-404 and error templates that never say "not found".
    { title: "Shop", headings: ["Sorry, we can’t find that page"] },
    { title: "Shop", headings: ["Oops! We couldn't find that page."] },
    { title: "Shop", headings: ["We can't seem to find the page you're looking for"] },
    { title: "Can't find the page | Shop", headings: [] },
    { title: "Shop", headings: ["This page isn't available"] },
    { title: "Shop", headings: ["This page is no longer available"] },
    { title: "Page unavailable | Shop", headings: [] },
    { title: "Shop", headings: ["Page missing"] },
    { title: "Shop", headings: ["Hmm, the page you were looking for doesn't seem to exist anymore."] },
    { title: "Shop", headings: ["This page has moved"] },
    { title: "Oops! | Shop", headings: ["Oops, something went wrong"] }
  ]) {
    assert.equal(qualifies({ ...chrome, ...announcement }), false, JSON.stringify(announcement));
  }
  // A help widget's question is not an announcement: a real policy page that
  // carries one as a second h1 is still read.
  assert.equal(qualifies({ headings: ["Privacy Policy", "Can't find what you're looking for? Contact us"] }), true);
  // A document with no privacy signal anywhere.
  assert.equal(
    qualifies({ title: "Shop", headings: ["Our stores"], text: `Opening hours and directions. ${PAD.replace(/privacy/g, "store")}` }),
    false
  );
  // A marketing title does not stand in for a policy.
  assert.equal(
    qualifies({ title: "Privacy features | Shop", headings: [], text: `What we built. ${PAD.replace(/privacy/g, "store")}` }),
    false
  );
});

test("extractPolicyClaims matches first-person testable statements with quotes", () => {
  const claims = extractPolicyClaims(
    "About us. We do not use third-party cookies on this website. " +
      "We will not sell or share your personal information with anyone. " +
      "We honor the Global Privacy Control signal as a valid opt-out."
  );

  const kinds = claims.map((claim) => claim.kind).sort();
  assert.deepEqual(kinds, ["honors-gpc", "no-selling-or-sharing", "no-third-party-cookies"]);
  const cookieClaim = claims.find((claim) => claim.kind === "no-third-party-cookies");
  assert.ok(cookieClaim?.quote.includes("third-party cookies"));
});

test("extractPolicyClaims never reads a negated GPC sentence as an honors-gpc claim", () => {
  // Each of these states the OPPOSITE of honoring GPC; extracting them as
  // support would invert the policy's meaning.
  for (const sentence of [
    "We do not honor Global Privacy Control signals.",
    "Our systems will not process Global Privacy Control signals at this time.",
    "This website does not currently recognize Global Privacy Control.",
    "We cannot honor Global Privacy Control requests."
  ]) {
    assert.deepEqual(extractPolicyClaims(sentence), [], sentence);
  }

  // The plain positive statement still extracts.
  const positive = extractPolicyClaims("We honor Global Privacy Control signals.");
  assert.deepEqual(
    positive.map((claim) => claim.kind),
    ["honors-gpc"]
  );
});

test("extractPolicyClaims ignores opt-out link labels and scoped cookie statements", () => {
  const claims = extractPolicyClaims(
    "Do Not Sell Or Share My Personal Information. " +
      "We do not use cookies for advertising purposes. " +
      "Your Privacy Choices."
  );
  assert.deepEqual(claims, []);
});

test("extractPolicyClaims keeps only blanket combined no-selling-and-sharing statements", () => {
  for (const sentence of [
    "We do not sell or share your personal information with anyone.",
    "We never share or sell personal data.",
    "Our website will not rent, sell, or share your personal information.",
    "We do not sell your personal information to third parties, nor share it with advertisers."
  ]) {
    assert.deepEqual(
      extractPolicyClaims(sentence).map((claim) => claim.kind),
      ["no-selling-or-sharing"],
      sentence
    );
  }
});

test("extractPolicyClaims requires selling and sharing under the same explicit negation", () => {
  for (const sentence of [
    "We do not sell your personal information.",
    "We do not share your personal information.",
    "We do not sell personal data. We do not share personal data.",
    "We do not sell personal data and we do not share it.",
    "We do not sell and share personal information.",
    "We do not restrict partners from selling or sharing your personal information.",
    "We do not sell personal information to partners who share it."
  ]) {
    assert.deepEqual(extractPolicyClaims(sentence), [], sentence);
  }
});

test("extractPolicyClaims does not turn qualified real-policy wording into blanket combined claims", () => {
  // These reproduce the clauses that generated false policy conflicts in the
  // committed eHarmony, Scholastic, Citi, and Psychology Today reports.
  const qualifiedOrContradictory = [
    "We do not knowingly collect, share, or sell the personal information of minors under 16 years of age.",
    "We do not knowingly sell children’s CCPA Personal Information.",
    "Please also note, for purposes of California law, we do not knowingly sell or share the Personal Information of minors under 16 years of age.",
    "Although we do not “sell” personal data for direct monetary gain, some data sharing for cross-context behavioral advertising may be considered a “sale” under CCPA.",
    "While we do not currently sell personal data for monetary gain, certain types of data sharing may qualify as a sale under applicable state laws."
  ];

  for (const sentence of qualifiedOrContradictory) {
    assert.deepEqual(extractPolicyClaims(sentence), [], sentence);
  }
});

test("extractPolicyClaims rejects other population, time, value, and exception qualifiers", () => {
  for (const sentence of [
    "We currently do not sell or share your personal information.",
    "We do not sell or share your personal information at this time.",
    "We do not sell or share sensitive personal information.",
    "We do not sell or share personal data for monetary consideration.",
    "We do not sell or share personal data in exchange for payment.",
    'We do not "sell" or "share" Personal Data as defined under those laws.',
    "We do not sell or share your personal information except to complete a merger.",
    "We do not sell or share your personal information without your consent.",
    "We do not sell personal data, but we may share it with advertising partners.",
    "We do not restrict our partners from selling or sharing your personal information."
  ]) {
    assert.deepEqual(extractPolicyClaims(sentence), [], sentence);
  }
});

test("a qualified combined transfer sentence does not suppress other checkable policy claims", () => {
  const claims = extractPolicyClaims(
    "We do not knowingly sell or share the personal information of minors under 16 years of age. " +
      "We do not use third-party cookies. " +
      "We honor Global Privacy Control signals."
  );

  assert.deepEqual(
    claims.map((claim) => claim.kind).sort(),
    ["honors-gpc", "no-third-party-cookies"]
  );
});

test("extractPolicyClaims matches a blanket no-cookies statement", () => {
  const claims = extractPolicyClaims("We do not use cookies on this site at all.");
  assert.deepEqual(
    claims.map((claim) => claim.kind),
    ["no-cookies"]
  );
});

test("classifyEntityMentions applies aliases (Facebook counts as Meta, Twitter as X)", () => {
  const { mentioned, unmentioned } = classifyEntityMentions(
    "We share data with Facebook and with Twitter for advertising.",
    ["Meta", "X", "Criteo"]
  );
  assert.deepEqual(mentioned, ["Meta", "X"]);
  assert.deepEqual(unmentioned, ["Criteo"]);
});

test("buildPrivacyPolicySummary rejects text too short to be a real policy", () => {
  assert.equal(
    buildPrivacyPolicySummary({ url: "https://shop.example/privacy", policyText: "404 not found", trackingEntities: ["Meta"] }),
    null
  );
});

test("buildPrivacyPolicySummary builds claims and mention lists from real-length text", () => {
  const text = `We do not use third-party cookies. We work with Google for analytics.${PAD}`;
  assert.ok(text.length >= MIN_POLICY_TEXT_LENGTH);

  const summary = buildPrivacyPolicySummary({
    url: "https://shop.example/privacy",
    policyText: text,
    trackingEntities: ["Google", "Meta"]
  });

  assert.ok(summary);
  assert.deepEqual(
    summary.claims.map((claim) => claim.kind),
    ["no-third-party-cookies"]
  );
  assert.deepEqual(summary.mentionedEntities, ["Google"]);
  assert.deepEqual(summary.unmentionedEntities, ["Meta"]);
  assert.equal(summary.policyTextLength, text.length);
});

test("a policy naming Meta by its own name is a mention, not an accusation", () => {
  // "meta" cannot join the case-insensitive alias list ("meta tags", "metadata"),
  // and that gap published "Meta is never named" over policies that disclosed
  // "Meta Platforms" by legal name. Over-matching merely withholds an accusation;
  // under-matching invents one.
  const named = classifyEntityMentions(
    "We share information with Meta Platforms, Inc. and with our analytics vendors.",
    ["Meta"]
  );
  assert.deepEqual(named.mentioned, ["Meta"]);

  const midSentence = classifyEntityMentions("Advertising partners such as Meta receive hashed identifiers.", ["Meta"]);
  assert.deepEqual(midSentence.mentioned, ["Meta"]);

  // Ordinary uses of the word must not count as naming the company.
  const metaTags = classifyEntityMentions("We use meta tags and collect meta data about usage.", ["Meta"]);
  assert.deepEqual(metaTags.unmentioned, ["Meta"]);

  const xNamed = classifyEntityMentions("We share conversion data with X for advertising measurement.", ["X"]);
  assert.deepEqual(xNamed.mentioned, ["X"]);

  const xAxis = classifyEntityMentions("charts plot time on the x axis of the dashboard", ["X"]);
  assert.deepEqual(xAxis.unmentioned, ["X"]);
});

function catalogTrackingEntities(): string[] {
  const categories = new Map<string, string[]>();
  for (const record of trackerCatalogRecords()) {
    categories.set(record.entity, [...(categories.get(record.entity) ?? []), record.category]);
  }
  return [...categories].filter(([, entityCategories]) => isTrackingRelatedEntity(entityCategories)).map(([entity]) => entity);
}

// Words a vendor happens to share with ordinary English. A case-insensitive
// alias on any of them turns plain prose into a claim that the policy named a
// company: "clarity" made "For clarity, we..." read as naming Microsoft.
const ORDINARY_WORD_ALIAS_COLLISIONS = ["clarity", "segment", "meta", "x", "oath", "rubicon", "smart", "trade"];

test("entity aliases are keyed by current catalog tracking entities and avoid ordinary words", () => {
  const tracking = new Set(catalogTrackingEntities());
  for (const key of [...Object.keys(ENTITY_ALIASES), ...Object.keys(ENTITY_NAME_PATTERNS)]) {
    assert.ok(tracking.has(key), `alias key "${key}" is not a current catalog entity with a tracking role`);
  }
  for (const [entity, aliases] of Object.entries(ENTITY_ALIASES)) {
    for (const alias of aliases) {
      assert.equal(ORDINARY_WORD_ALIAS_COLLISIONS.includes(alias), false, `${entity} alias "${alias}" is an ordinary word`);
    }
  }

  // Through the matcher itself, so a case-sensitive name pattern is held to
  // the same bar: plain prose using these words names no company at all.
  const prose =
    "For clarity, this segment of the page uses meta tags. Clarity matters to us. " +
    "Segment totals appear on the x axis. We take an oath to keep smart, fair trade policies. " +
    "We double verify your email address.";
  assert.deepEqual(classifyEntityMentions(prose, [...tracking]).mentioned, []);
});

test("multiword policy names survive extraction whitespace without joining separate words or changing the recorded length", () => {
  const text = "We use Microsoft \u00a0 Clarity, The Trade\nDesk and Rubicon\t Project. " +
    "Our privacy policy describes information handling. ".repeat(12);
  const summary = buildPrivacyPolicySummary({
    url: "https://shop.example/privacy",
    policyText: text,
    trackingEntities: ["Microsoft Clarity", "The Trade Desk", "Magnite", "DoubleVerify"]
  });
  assert.deepEqual(summary?.mentionedEntities, ["Microsoft Clarity", "The Trade Desk", "Magnite"]);
  assert.deepEqual(summary?.unmentionedEntities, ["DoubleVerify"]);
  assert.equal(summary?.policyTextLength, text.trim().length);
  assert.deepEqual(classifyEntityMentions("Partners include x   corp and Verizon\n Media.", [
    "X", "Yahoo Advertising", "constructor"
  ]), { mentioned: ["X", "Yahoo Advertising"], unmentioned: ["constructor"] });
  assert.deepEqual(classifyEntityMentions("For clarity, Microsoft. Clarity matters. Double verify the name.", [
    "Microsoft Clarity", "DoubleVerify"
  ]).mentioned, []);
});

test("every catalog tracking entity is named by its own catalog name", () => {
  // A key replaces the exact-name fallback, so a key whose aliases omit the
  // catalog spelling would stop matching the company's own name.
  for (const entity of catalogTrackingEntities()) {
    assert.deepEqual(
      classifyEntityMentions(`Our partners include ${entity} and others.`, [entity]).mentioned,
      [entity],
      entity
    );
  }
});

test("reviewed trade names name their catalog entities, and ordinary clarity names none", () => {
  for (const [text, entity] of [
    ["Our advertising partners include Yahoo.", "Yahoo Advertising"],
    ["Ads are served by Verizon Media.", "Yahoo Advertising"],
    ["We buy media through Trade Desk.", "The Trade Desk"],
    ["Customer data flows through Segment.io.", "Twilio Segment"],
    ["Customer data is processed by Twilio.", "Twilio Segment"],
    ["Ad verification by DoubleVerify.", "DoubleVerify"],
    ["Ad verification by Double Verify.", "DoubleVerify"],
    ["We work with Smart AdServer.", "Equativ"],
    ["We work with Rubicon Project and Telaria.", "Magnite"],
    ["Session replay by Microsoft Clarity.", "Microsoft Clarity"],
    ["Session replay by Clarity by Microsoft.", "Microsoft Clarity"],
    ["Requests go to clarity.ms for analytics.", "Microsoft Clarity"]
  ] as const) {
    assert.deepEqual(classifyEntityMentions(text, [entity]).mentioned, [entity], text);
  }

  for (const text of ["For clarity, we do not sell data.", "Clarity, we believe, builds trust."]) {
    assert.deepEqual(
      classifyEntityMentions(text, ["Microsoft", "Microsoft Clarity"]),
      { mentioned: [], unmentioned: ["Microsoft", "Microsoft Clarity"] },
      text
    );
  }
  // Naming the product still names its parent company.
  assert.deepEqual(classifyEntityMentions("We use Microsoft Clarity.", ["Microsoft"]).mentioned, ["Microsoft"]);
});

test("policy prose counts sentences, never navigation or link labels", () => {
  const menu = "Shop Lighting Rugs Chairs Help Contact Careers Press Accessibility Sitemap ".repeat(40);
  assert.equal(policyProseCharacters(menu), 0);
  // Hidden or shown, a mega menu is labels without sentence punctuation.
  assert.equal(policyProseCharacters(`${menu}\n\n${menu}`), 0);

  const sentence = "We collect the information you give us when you order, and we use it to deliver.";
  assert.equal(policyProseCharacters(`${sentence} ${sentence}`), sentence.length * 2);
  // Whitespace inside and around sentences is collapsed before measuring.
  assert.equal(policyProseCharacters(`  ${sentence}\n\n\t${sentence}  `), sentence.length * 2);
  // Too short, too long, unpunctuated, or mostly capitalized labels.
  assert.equal(policyProseCharacters("We collect the information you give us today."), 0);
  assert.equal(policyProseCharacters(`${"we collect your information and ".repeat(20)}more.`), 0);
  assert.equal(policyProseCharacters(sentence.replace(/\.$/, "")), 0);
  assert.equal(policyProseCharacters("Read Our Privacy Policy And Cookie Policy For More Details On Data Use Today."), 0);
});

// The page's whole text and its text without closed panels, for a page that
// keeps nothing in an unopened dialog or an unselected tab.
function shown(text: string): { text: string; textWithoutClosedPanels: string } {
  return { text, textWithoutClosedPanels: text };
}

test("a privacy hub is a page that calls itself no policy, has little prose, and links to the policy elsewhere", () => {
  const cards = "Privacy Cookies Your choices Privacy settings Contact Support us Newsletters Sign in ".repeat(12);
  const hub = {
    selectedUrl: "https://www.example.com/info/privacy",
    landedUrl: "https://www.example.com/info/privacy",
    title: "Privacy | Example News",
    headings: [] as string[],
    ...shown(cards),
    links: [{ href: "https://www.example.com/help/privacy-policy", text: "" }],
    firstPartyHostname: "www.example.com"
  };
  assert.equal(policyProseCharacters(hub.text), 0);
  assert.equal(privacyPolicyPageIsHub(hub), true);
  // A policy-hosting service still holds the site's policy.
  assert.equal(
    privacyPolicyPageIsHub({ ...hub, links: [{ href: "https://app.termly.io/policy-viewer/policy.html?policyUUID=x", text: "Privacy Policy" }] }),
    true
  );

  // 1. A page that names itself a policy document is read as one.
  for (const title of ["Privacy Policy | Example News", "Privacy Notice", "Privacy & Cookie Policy", "Privacy Notices and Choices", "Privacy and Terms", "Politique de confidentialité"]) {
    assert.equal(privacyPolicyPageIsHub({ ...hub, title }), false, title);
  }
  assert.equal(privacyPolicyPageIsHub({ ...hub, headings: ["Online Privacy Statement"] }), false);

  // 2. Prose at the bound or above is a policy, whatever it is titled.
  const sentence = "We collect the information you give us when you order, and we use it to deliver.";
  const prose = Array.from({ length: Math.ceil(POLICY_HUB_MAX_PROSE_CHARS / (sentence.length + 1)) }, () => sentence).join(" ");
  const shorter = prose.slice(0, prose.length - sentence.length - 1);
  assert.ok(policyProseCharacters(prose) >= POLICY_HUB_MAX_PROSE_CHARS);
  assert.ok(policyProseCharacters(shorter) < POLICY_HUB_MAX_PROSE_CHARS);
  assert.equal(privacyPolicyPageIsHub({ ...hub, ...shown(`${prose} ${cards}`) }), false);
  assert.equal(privacyPolicyPageIsHub({ ...hub, ...shown(`${shorter} ${cards}`) }), true);
  // A sentence run straight on from a menu is part of an unpunctuated run past
  // 600 characters and is not counted: the measure errs low, toward a hub.
  assert.equal(policyProseCharacters(`${cards} ${sentence}`), 0);

  // 3. Only a link to another document of the site's counts: not one into the
  // page itself or its selected or landed address in any query or case, not
  // another party's policy, not the site root.
  for (const href of [
    "https://www.example.com/info/privacy#cards",
    "https://www.example.com/info/privacy/",
    "https://www.example.com/INFO/privacy?ref=footer",
    "https://other-party.example.net/privacy-policy",
    "https://www.example.com/"
  ]) {
    assert.equal(privacyPolicyPageIsHub({ ...hub, links: [{ href, text: "Privacy Policy" }] }), false, href);
  }
  assert.equal(privacyPolicyPageIsHub({ ...hub, links: [] }), false);
  assert.equal(
    privacyPolicyPageIsHub({
      ...hub,
      selectedUrl: "https://www.example.com/privacy",
      landedUrl: "https://www.example.com/privacy/overview",
      links: [{ href: "https://www.example.com/privacy", text: "Privacy Policy" }]
    }),
    false,
    "a link back to the address the redirect left is the same document"
  );
});

test("a hub is judged only on a page whose letters are mostly Latin script", () => {
  // naver.com's policy: a Korean title the label check cannot read, prose in a
  // script the prose measure does not count, and a link to a notice about the
  // policy. policy-text-cross-check@9 read it as the policy.
  const korean = "개인정보 처리방침은 이용자의 개인정보를 보호하기 위한 회사의 원칙입니다. 회사는 방문 측정을 위해 Google Analytics를 사용합니다. ".repeat(80);
  const naver = {
    selectedUrl: "https://policy.example.com/policy/privacy.html",
    landedUrl: "https://policy.example.com/policy/privacy.html",
    title: "개인정보 처리방침",
    headings: ["N 정책"],
    ...shown(`${korean} Privacy Policy Terms of Use Example Corp.`),
    links: [{ href: "https://notice.example.com/notices/privacypolicy/18572", text: "개인정보 처리방침 변경 안내" }],
    firstPartyHostname: "www.example.com"
  };
  assert.ok(policyProseCharacters(naver.text) < POLICY_HUB_MAX_PROSE_CHARS, "the prose measure cannot read it");
  assert.equal(privacyPolicyPageIsHub(naver), false);
  // A Japanese policy linking to its English version, a Russian one to its
  // cookie policy, each titled in its own language.
  const japanese = "当社は、お客様の個人情報を適切に管理し、定められた目的の範囲内でのみ利用します。".repeat(80);
  assert.equal(
    privacyPolicyPageIsHub({
      ...naver,
      title: "プライバシーポリシー | 株式会社Example",
      headings: ["プライバシーポリシー"],
      ...shown(japanese),
      links: [{ href: "https://policy.example.com/en/privacy/", text: "English" }]
    }),
    false
  );
  const russian = "Мы обрабатываем ваши персональные данные только в целях, указанных в этой политике. ".repeat(80);
  assert.equal(
    privacyPolicyPageIsHub({
      ...naver,
      title: "Политика конфиденциальности",
      headings: ["Политика конфиденциальности"],
      ...shown(russian),
      links: [{ href: "https://policy.example.com/privacy/cookies", text: "Политика cookie" }]
    }),
    false
  );

  // An English hub keeps its shape beside a language switcher in other
  // scripts; the scope counts letters, so it takes a page mostly in another
  // script to leave it. A hub written in another script is read, as every
  // earlier cross-check read it.
  const cards = "Privacy Cookies Your choices Privacy settings Contact Support us Newsletters Sign in ".repeat(12);
  const hub = {
    selectedUrl: "https://www.example.com/info/privacy",
    landedUrl: "https://www.example.com/info/privacy",
    title: "Privacy | Example News",
    headings: [] as string[],
    ...shown(`${cards} 日本語 한국어 Русский 中文 Ελληνικά`),
    links: [{ href: "https://www.example.com/help/privacy-policy", text: "" }],
    firstPartyHostname: "www.example.com"
  };
  assert.equal(privacyPolicyPageIsHub(hub), true);
  // The cards hold 876 Latin letters: 840 Hangul syllables beside them leave
  // the page mostly Latin, 1,120 do not.
  const koreanCards = (count: number) => "개인정보 보호 쿠키 설정 고객센터 ".repeat(count);
  assert.equal(privacyPolicyPageIsHub({ ...hub, ...shown(`${cards} ${koreanCards(60)}`) }), true);
  assert.equal(privacyPolicyPageIsHub({ ...hub, ...shown(`${cards} ${koreanCards(80)}`) }), false);
  // Letters are counted in code points: an Extension B ideograph is one
  // letter, as a Latin letter is.
  const latin = "a".repeat(50);
  assert.equal(privacyPolicyPageIsHub({ ...hub, ...shown(`${latin} ${"𠀀".repeat(50)}`) }), true);
  assert.equal(privacyPolicyPageIsHub({ ...hub, ...shown(`${latin} ${"𠀀".repeat(51)}`) }), false);
});

test("a policy's link to itself over http or on its www host is not another document", () => {
  const sentence = "We collect the information you give us when you order, and we use it to deliver.";
  const policy = {
    selectedUrl: "https://example.com/privacy",
    landedUrl: "https://example.com/privacy",
    title: "Example",
    headings: [] as string[],
    ...shown(Array.from({ length: 6 }, () => sentence).join(" ")),
    firstPartyHostname: "example.com"
  };
  for (const href of ["http://example.com/privacy", "https://www.example.com/privacy", "http://WWW.example.com/privacy/"]) {
    assert.equal(privacyPolicyPageIsHub({ ...policy, links: [{ href, text: "Privacy Policy" }] }), false, href);
  }
  // Another document on either host still counts.
  for (const href of ["https://www.example.com/privacy-policy", "http://example.com/legal/privacy"]) {
    assert.equal(privacyPolicyPageIsHub({ ...policy, links: [{ href, text: "Privacy Policy" }] }), true, href);
  }
});

test("a privacy hub is judged by its prose outside closed panels", () => {
  // walgreens.com/privacycenter: link cards around a few sentences, beside a
  // consent manager's preference center the page has not opened and two tabs
  // it has not selected, 7,457 characters of prose in all. Measured over the
  // whole text, as policy-text-cross-check@10 measured it, the closed panels'
  // prose read the hub as the policy.
  const cards = "Cookies Learn More Do Not Sell My Data Learn More State Privacy Rights Learn More Contact Us Learn More ".repeat(6);
  const intro = "You trust us with your health and wellness needs, and we take that responsibility seriously.";
  const sentence = "To opt out of the sale or sharing of your data, select the toggle above and save your preferences below.";
  const hidden = Array.from({ length: Math.ceil(POLICY_HUB_MAX_PROSE_CHARS / (sentence.length + 1)) + 20 }, () => sentence).join(" ");
  const hub = {
    selectedUrl: "https://www.example.com/privacycenter",
    landedUrl: "https://www.example.com/privacycenter",
    title: "Privacy Center | Example Pharmacy",
    headings: ["Privacy Center"],
    text: `${cards} ${intro} ${cards} ${hidden}`,
    textWithoutClosedPanels: `${cards} ${intro} ${cards}`,
    links: [{ href: "https://www.example.com/help/privacy-policy", text: "Online Privacy & Security Policy" }],
    firstPartyHostname: "www.example.com"
  };
  assert.ok(policyProseCharacters(hub.text) >= POLICY_HUB_MAX_PROSE_CHARS);
  assert.ok(policyProseCharacters(hub.textWithoutClosedPanels) < POLICY_HUB_MAX_PROSE_CHARS);
  assert.equal(privacyPolicyPageIsHub(hub), true);
  // The same prose outside a panel, folded in place or shown, is a policy's,
  // and the label and link conditions still keep a page with closed panels
  // read.
  assert.equal(privacyPolicyPageIsHub({ ...hub, textWithoutClosedPanels: hub.text }), false);
  assert.equal(privacyPolicyPageIsHub({ ...hub, title: "Privacy Policy | Example Pharmacy", headings: [] }), false);
  assert.equal(privacyPolicyPageIsHub({ ...hub, links: [] }), false);
});

test("a page whose text without closed panels was not read in full, or holds no letter, is judged on its whole text", () => {
  // As policy-text-cross-check@10 judged every page. A read that failed or
  // was cut short could undercount a policy's prose, and a page whose every
  // letter sits in a panel it has not opened shows no link cards of its own.
  const cards = "Privacy Cookies Your choices Privacy settings Contact Support us Newsletters Sign in ".repeat(12);
  const sentence = "We collect the information you give us when you order, and we use it to deliver.";
  const prose = Array.from({ length: Math.ceil(POLICY_HUB_MAX_PROSE_CHARS / (sentence.length + 1)) }, () => sentence).join(" ");
  const page = {
    selectedUrl: "https://www.example.com/info/privacy",
    landedUrl: "https://www.example.com/info/privacy",
    title: "Example News",
    headings: [] as string[],
    links: [{ href: "https://www.example.com/help/privacy-policy", text: "" }],
    firstPartyHostname: "www.example.com"
  };
  for (const textWithoutClosedPanels of [null, "", " \n\t ", "© 2026 | 1 2 3 · •"]) {
    const label = JSON.stringify(textWithoutClosedPanels);
    assert.equal(privacyPolicyPageIsHub({ ...page, text: `${prose} ${cards}`, textWithoutClosedPanels }), false, label);
    assert.equal(privacyPolicyPageIsHub({ ...page, text: cards, textWithoutClosedPanels }), true, label);
  }
  // A page with a letter outside its closed panels is judged on that text.
  assert.equal(privacyPolicyPageIsHub({ ...page, text: `${prose} ${cards}`, textWithoutClosedPanels: "Menu" }), true);
});

test("the script scope is judged on the text the hub rule measures", () => {
  // A Korean policy beside a consent manager that keeps an English
  // preference center in the page, unopened. Its whole text is mostly Latin
  // letters and its text outside that panel, the policy, is not; judged on
  // the whole text, the policy would measure no prose and be withheld.
  const korean = "개인정보 처리방침은 이용자의 개인정보를 보호하기 위한 회사의 원칙입니다. ".repeat(40);
  const sentence = "We and our partners use cookies to measure visits and to show you advertising that matches your interests.";
  const hiddenPreferences = Array.from({ length: 60 }, () => sentence).join(" ");
  const letters = (value: string, script: RegExp) => [...value].filter((character) => script.test(character)).length;
  const text = `${korean} ${hiddenPreferences}`;
  assert.ok(letters(text, /\p{Script=Latin}/u) > letters(text, /\p{Script=Hangul}/u));
  const policy = {
    selectedUrl: "https://policy.example.com/policy/privacy.html",
    landedUrl: "https://policy.example.com/policy/privacy.html",
    title: "개인정보 처리방침",
    headings: [] as string[],
    text,
    textWithoutClosedPanels: korean,
    links: [{ href: "https://notice.example.com/notices/privacypolicy/18572", text: "개인정보 처리방침 변경 안내" }],
    firstPartyHostname: "www.example.com"
  };
  assert.equal(privacyPolicyPageIsHub(policy), false);
  // The other two conditions hold, so the scope is what keeps it read.
  assert.equal(privacyPolicyPageIsHub({ ...policy, textWithoutClosedPanels: "Privacy Cookies Your choices Contact" }), true);
});

test("a shortened or conditional sale promise is not a blanket statement", () => {
  const check = (quote: string) => isCurrentlyCheckablePolicyClaim({ kind: "no-selling-or-sharing", quote });
  assert.equal(check("We do not sell or share your personal information."), true);
  for (const quote of [
    "If you opt out, we won't sell or share your personal information.",
    "We do not sell or share your personal information in California.",
    "We do not sell or share your personal information for advertising.",
    "We will not sell or share your personal data…", "Do we sell or share personal data?"
  ]) assert.equal(check(quote), false);
});

test("alternative service names qualify Comscore and VWO policy mentions", () => {
  assert.deepEqual(classifyEntityMentions("ScorecardResearch and Visual Website Optimizer", ["Comscore", "VWO"]),
    { mentioned: ["Comscore", "VWO"], unmentioned: [] });
});
