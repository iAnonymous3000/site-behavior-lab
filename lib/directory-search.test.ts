import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeDirectorySearchQuery as search } from "./directory-search";
import { makeIndexedRowV3 } from "./v3-test-fixtures";
import { mountWithHooksV3 } from "./v3-test-hooks";
import { withHostScope } from "./v3/public-seed-snapshot";

const sites = ["facebook.com", "bbc.co.uk", "gov.uk", "example.org", "github.io", "user.github.io"]
  .map(domain => withHostScope({ domain }));
const normalizeDirectorySearchQuery = (value: string) => search(value, sites);

test("directory search normalizes pasted full URLs to their host", () => {
  assert.equal(
    normalizeDirectorySearchQuery("  HTTPS://www.Example.COM:443/articles/story?source=test#details  "),
    "example.com"
  );
  assert.equal(normalizeDirectorySearchQuery("http://example.net/path"), "example.net");
  assert.equal(normalizeDirectorySearchQuery("https://m.facebook.com/story?id=123"), "facebook.com");
  assert.equal(normalizeDirectorySearchQuery("https://news.bbc.co.uk/story"), "bbc.co.uk");
  assert.equal(normalizeDirectorySearchQuery("https://www.gov.uk/browse/benefits"), "gov.uk");
});

test("directory search accepts www host forms without a URL scheme", () => {
  assert.equal(normalizeDirectorySearchQuery("www.Example.com"), "example.com");
  assert.equal(normalizeDirectorySearchQuery("WebMD.com/health/topic?ref=1"), "webmd.com");
  assert.equal(normalizeDirectorySearchQuery("shop.example.org?campaign=a"), "example.org");
  assert.equal(normalizeDirectorySearchQuery("example.org#section"), "example.org");
  assert.equal(normalizeDirectorySearchQuery("News & media/TV"), "news & media/tv");
  assert.equal(normalizeDirectorySearchQuery("www.example.com/path?q=1"), "example.com");
});

test("directory search preserves ordinary substring queries", () => {
  assert.equal(normalizeDirectorySearchQuery("  AMPLe  "), "ample");
  assert.equal(normalizeDirectorySearchQuery("example.com"), "example.com");
  assert.equal(normalizeDirectorySearchQuery(""), "");
});

test("one local lookup filters loaded v3 pages without sending a pasted site to the index", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; });
  const requests: URL[] = [];
  const exact = makeIndexedRowV3({ canonicalDomain: "www.gov.uk" });
  globalThis.fetch = async (input) => {
    const url = new URL(String(input), "https://local.invalid");
    requests.push(url);
    if (url.searchParams.has("view")) return Response.json({ stats: null });
    const row = url.searchParams.has("offset") ? exact : makeIndexedRowV3({ reportId: "other" });
    return Response.json({ total: 2, items: [row] });
  };
  const directory = {
    query: normalizeDirectorySearchQuery("https://www.gov.uk/private?token=secret"),
    categories: new Map([["gov.uk", "Government"]]),
    renderLookup: (result: { count: number | null; more: boolean; exact: { href: string } | null }) =>
      `matches=${result.count} more=${result.more} shortcut=${result.exact?.href ?? "none"}`
  };
  const view = mountWithHooksV3(
    "app/_components/v3/DeepCorpusSection.tsx", "DeepCorpusSection", { directory },
    { "@/app/client-runtime": { STATIC_EXPORT: true, STATIC_BASE_PATH: "/lab", LIVE_SCAN_API_BASE: "" } },
    ["./useCorpusSearchV3", "./useLoadMoreV3"]
  );
  t.after(() => view.unmount());
  assert.match(view.render(), /matches=null more=false shortcut=none/);
  t.mock.timers.tick(150);
  const first = await view.waitFor((html) => html.includes("Load more reports"), "first v3 page");
  assert.match(first, /matches=0 more=true shortcut=none/);
  assert.match(first, /No matches among the reports loaded so far/);
  assert.doesNotMatch(first, /Filter domain|Search domain|shop\.example/);
  const more = view.findElement((tag, props) => tag === "button" && String(props.children).startsWith("Load more reports"));
  (more.onClick as () => void)();
  const second = await view.waitFor((html) => html.includes("matches=1 more=false"), "completed directory lookup");
  const expectedHref = `/lab/v3/reports/${exact.reportId}.json`;
  const result = view.findElement((tag, props) => tag === "a" && props.children === exact.canonicalDomain);
  assert.equal(result.href, expectedHref);
  assert.ok(second.includes(`matches=1 more=false shortcut=${expectedHref}`));
  assert.match(second, /Open report JSON/);
  assert.doesNotMatch(second, /Visit history|shop\.example/);
  directory.query = "govern";
  assert.match(view.render(), /matches=1 more=false shortcut=none/);
  directory.query = "";
  assert.match(view.render(), /matches=2 more=false shortcut=none/);
  assert.ok(requests.every((url) => !url.searchParams.has("q") && !/govern|gov\.uk|private|secret/.test(url.href)));
});

test("a pasted child host never borrows a public suffix's report", () => {
  for (const host of ["service.gov.uk", "other.github.io", "unrelatedexample.org", "shop.other.org"]) {
    assert.equal(search(`https://${host}/path?private=yes`, sites), host);
  }
  assert.equal(search("https://www.gov.uk/", sites), "gov.uk");
  assert.equal(search("https://docs.user.github.io./", sites), "user.github.io");
  assert.equal(search("https://a.b.example.org/path", [...sites, { domain: "b.example.org" }]), "b.example.org");
});
