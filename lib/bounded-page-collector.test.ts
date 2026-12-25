import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import vm from "node:vm";
import { test } from "node:test";
import { assertOrdered } from "./source-markers";
import {
  callBoundedElementCollector,
  callBoundedPageCollector,
  createBoundedPageCollectorKey,
  installBoundedPageCollector
} from "./bounded-page-collector";
import {
  collectBoundedPageContentText,
  collectBoundedPageHeadings,
  collectBoundedPageTitle,
  collectStorageEntriesWithCoverage,
  MAX_CAPTURED_STORAGE_RECORDS,
  MAX_PAGE_HEADING_CHARS,
  MAX_PAGE_HEADINGS
} from "./scan-runtime";
import { pickPrivacyPolicyLink } from "./privacy-policy";
import { collectPrivacyPolicyLinks } from "./scanner";

test("pre-page native collector survives hostile DOM getters and prototype poisoning", async () => {
  const key = createBoundedPageCollectorKey();
  const realm = hostileDomRealm();
  realm.run(`(${installBoundedPageCollector.toString()})(${JSON.stringify(key)})`);
  realm.run(`globalThis[${JSON.stringify(key)}] = { title() { return "forged"; } };`);
  realm.run(POISON_PAGE_REALM);

  assert.deepEqual(await collectBoundedPageTitle(realm.page, key), {
    value: "Safe title",
    truncated: false
  });
  realm.run(`__setTitle("x".repeat(1000000))`);
  assert.deepEqual(await collectBoundedPageTitle(realm.page, key), {
    value: "",
    truncated: true
  });

  const storage = await collectStorageEntriesWithCoverage(realm.page, key);
  assert.equal(storage.records.length, MAX_CAPTURED_STORAGE_RECORDS);
  assert.equal(storage.omittedCount, 5);
  assert.equal(storage.truncated, true);
  assert.deepEqual(storage.records[0], {
    area: "localStorage",
    key: "key-0",
    valueBytes: 3
  });

  const links = await collectPrivacyPolicyLinks(
    realm.page as unknown as Parameters<typeof collectPrivacyPolicyLinks>[0],
    key
  );
  assert.deepEqual(links.links, [{ href: "https://example.com/privacy", text: "Privacy policy" }]);
  assert.equal(links.truncated, true);

  assert.deepEqual(await collectBoundedPageContentText(realm.page, key), {
    value: "Policy body",
    truncated: false,
    available: true
  });
  // The privacy-policy read skips the same SCRIPT child. A vendor loader in
  // <body> is code, and reading it as policy text counted the policy as
  // naming every vendor whose domain the loader contains.
  assert.deepEqual(JSON.parse((await callBoundedPageCollector(realm.page, key, "text", 4_096)) ?? "null"), {
    value: "Policy body",
    truncated: false
  });
  // This realm has no rendering check to capture, so the read without closed
  // panels fails closed and the scanner measures the whole text instead.
  assert.deepEqual(JSON.parse((await callBoundedPageCollector(realm.page, key, "textWithoutClosedPanels", 4_096)) ?? "null"), {
    value: "",
    truncated: true
  });

  assert.equal(await callBoundedElementCollector(realm.element, key, "fieldType"), "email");
  assert.equal(await callBoundedElementCollector(realm.element, key, "blur"), true);
  assert.equal(realm.run("__wasBlurred()"), true);
});

test("the collector reads bounded top-level headings through natives captured before page script", async () => {
  const key = createBoundedPageCollectorKey();
  const realm = hostileDomRealm();
  realm.run(`(${installBoundedPageCollector.toString()})(${JSON.stringify(key)})`);
  realm.run(`__setHeadings([" Page not found ", ["Privacy", "Policy"], "x".repeat(1000)])`);
  realm.run(POISON_PAGE_REALM);
  realm.run(`Document.prototype.getElementsByTagName = function () { throw new Error("page method invoked"); };`);

  const headings = await collectBoundedPageHeadings(realm.page, key);
  assert.deepEqual(headings.values.slice(0, 2), ["Page not found", "Privacy Policy"]);
  assert.equal(headings.values[2], "x".repeat(MAX_PAGE_HEADING_CHARS));
  assert.equal(headings.truncated, true, "a heading cut at the character bound reports truncation");

  realm.run(`__setHeadings(Array.from({ length: 20 }, (_, index) => "Heading " + index))`);
  const many = await collectBoundedPageHeadings(realm.page, key);
  assert.equal(many.values.length, MAX_PAGE_HEADINGS);
  assert.equal(many.truncated, true);
  assert.deepEqual(await collectBoundedPageHeadings(realm.page, createBoundedPageCollectorKey()), {
    values: [],
    truncated: true
  });
});

test("an absent or forged collector capability fails closed", async () => {
  const realm = hostileDomRealm();
  const key = createBoundedPageCollectorKey();
  assert.deepEqual(await collectBoundedPageTitle(realm.page, key), { value: "", truncated: true });
  assert.deepEqual(await collectBoundedPageContentText(realm.page, key), {
    value: "",
    truncated: true,
    available: false
  });
});

test("the bounded collector discovers localized privacy-policy link candidates", async () => {
  const key = createBoundedPageCollectorKey();
  const realm = hostileDomRealm();
  realm.run(`(${installBoundedPageCollector.toString()})(${JSON.stringify(key)})`);
  realm.run(`
    __setLinks([
      { href: "https://example.com/legal/es", text: ["Política de", "privacidad"] },
      { href: "https://example.com/legal/fr", text: "Politique de confidentialité" },
      { href: "https://example.com/legal/de", text: "Datenschutzerklärung" },
      { href: "https://example.com/privacybeleid", text: "Juridisch" },
      { href: "https://example.com/legal/pt", text: "Política de privacidade" },
      { href: "https://example.com/legal/fr-data", text: "Politique de protection des données" },
      { href: "https://example.com/legal/nl-data", text: "Gegevensbeschermingsbeleid" },
      { href: "https://example.com/legal/pt-data", text: "Política de proteção de dados" },
      { href: "https://example.com/gdpr", text: "GDPR information" },
      { href: "https://example.com/ordinary", text: "Ordinary page" }
    ])
  `);

  const links = await collectPrivacyPolicyLinks(
    realm.page as unknown as Parameters<typeof collectPrivacyPolicyLinks>[0],
    key
  );
  assert.deepEqual(links, {
    links: [
      { href: "https://example.com/legal/es", text: "Política de privacidad" },
      { href: "https://example.com/legal/fr", text: "Politique de confidentialité" },
      { href: "https://example.com/legal/de", text: "Datenschutzerklärung" },
      { href: "https://example.com/privacybeleid", text: "Juridisch" },
      { href: "https://example.com/legal/pt", text: "Política de privacidade" },
      { href: "https://example.com/legal/fr-data", text: "Politique de protection des données" },
      { href: "https://example.com/legal/nl-data", text: "Gegevensbeschermingsbeleid" },
      { href: "https://example.com/legal/pt-data", text: "Política de proteção de dados" }
    ],
    truncated: false
  });
  for (const link of links.links) {
    assert.equal(
      pickPrivacyPolicyLink([link], "example.com", "https://example.com/"),
      link.href,
      `collector candidate must remain eligible at the selector handoff: ${link.text}`
    );
  }
});

test("the browser producer installs the immutable collector before creating the measured page", async () => {
  const scanner = await readFile(path.join(process.cwd(), "lib/scanner.ts"), "utf8");

  assertOrdered(scanner, [
    "context.addInitScript(installBoundedPageCollector, boundedPageCollectorKey)",
    "const page = await withSetupTimeout(context.newPage()"
  ], "lib/scanner.ts");
  assert.match(scanner, /callBoundedElementCollector\([\s\S]*"fieldType"/);
});

function hostileDomRealm(): {
  page: { evaluate<T, Arg>(pageFunction: (arg: Arg) => T, arg: Arg): Promise<T> };
  element: { evaluate<T, Arg>(pageFunction: (element: Element, arg: Arg) => T, arg: Arg): Promise<T> };
  run(source: string): unknown;
} {
  const context = vm.createContext({});
  vm.runInContext(REALM_SETUP, context);
  return {
    page: {
      async evaluate<T, Arg>(pageFunction: (arg: Arg) => T, arg: Arg): Promise<T> {
        (context as Record<string, unknown>).__arg = arg;
        return vm.runInContext(`(${pageFunction.toString()})(__arg)`, context) as T;
      }
    },
    element: {
      async evaluate<T, Arg>(
        pageFunction: (element: Element, arg: Arg) => T,
        arg: Arg
      ): Promise<T> {
        (context as Record<string, unknown>).__arg = arg;
        return vm.runInContext(`(${pageFunction.toString()})(__field, __arg)`, context) as T;
      }
    },
    run(source: string): unknown {
      return vm.runInContext(source, context);
    }
  };
}

const REALM_SETUP = String.raw`
  const nodeState = new WeakMap();
  const elementState = new WeakMap();
  const htmlState = new WeakMap();
  const inputState = new WeakMap();
  const anchorState = new WeakMap();
  const documentState = new WeakMap();
  const collectionState = new WeakMap();
  const storageState = new WeakMap();

  class Node {
    constructor(type = 1, value = null) {
      nodeState.set(this, { type, value, parent: null, children: [] });
    }
    get firstChild() { return nodeState.get(this).children[0] ?? null; }
    get nextSibling() {
      const state = nodeState.get(this);
      if (!state.parent) return null;
      const siblings = nodeState.get(state.parent).children;
      return siblings[siblings.indexOf(this) + 1] ?? null;
    }
    get parentNode() { return nodeState.get(this).parent; }
    get nodeType() { return nodeState.get(this).type; }
    get nodeValue() { return nodeState.get(this).value; }
    append(child) {
      nodeState.get(child).parent = this;
      const children = nodeState.get(this).children;
      children[children.length] = child;
    }
  }
  class Element extends Node {
    constructor(tagName) {
      super(1, null);
      elementState.set(this, { tagName, attributes: Object.create(null) });
    }
    get tagName() { return elementState.get(this).tagName; }
    getAttribute(name) { return elementState.get(this).attributes[name] ?? null; }
    setAttribute(name, value) { elementState.get(this).attributes[name] = value; }
  }
  class HTMLElement extends Element {
    constructor(tagName) {
      super(tagName);
      htmlState.set(this, { editable: false, blurred: false });
    }
    get isContentEditable() { return htmlState.get(this).editable; }
    blur() { htmlState.get(this).blurred = true; }
  }
  class HTMLInputElement extends HTMLElement {
    constructor(tagName) {
      super(tagName);
      inputState.set(this, { value: "" });
    }
    get value() { return inputState.get(this).value; }
    set value(next) { inputState.get(this).value = next; }
  }
  class HTMLAnchorElement extends HTMLElement {
    constructor(href, text) {
      super("A");
      anchorState.set(this, { href });
      for (const part of Array.isArray(text) ? text : [text]) this.append(new Node(3, part));
    }
    get href() { return anchorState.get(this).href; }
  }
  class HTMLCollection {
    constructor(values) { collectionState.set(this, values); }
    get length() { return collectionState.get(this).length; }
    item(index) { return collectionState.get(this)[index] ?? null; }
  }
  class Storage {
    constructor(entries) { storageState.set(this, entries); }
    get length() { return storageState.get(this).length; }
    key(index) { return storageState.get(this)[index]?.[0] ?? null; }
    getItem(key) {
      const entries = storageState.get(this);
      for (let index = 0; index < entries.length; index += 1) {
        if (entries[index][0] === key) return entries[index][1];
      }
      return null;
    }
  }
  class Document {
    constructor(title, links, body) { documentState.set(this, { title, links, body }); }
    get title() { return documentState.get(this).title; }
    get links() { return documentState.get(this).links; }
    get body() { return documentState.get(this).body; }
    getElementsByTagName(name) {
      return new HTMLCollection(name === "h1" ? documentState.get(this).headings ?? [] : []);
    }
  }

  const anchors = new Array(2002);
  anchors[0] = new HTMLAnchorElement("https://example.com/privacy", "Privacy policy");
  for (let index = 1; index < anchors.length; index += 1) {
    anchors[index] = new HTMLAnchorElement("https://example.com/page-" + index, "ordinary");
  }
  const body = new HTMLElement("BODY");
  const script = new HTMLElement("SCRIPT");
  script.append(new Node(3, "Sorry, we just need to make sure you're not a robot"));
  body.append(script);
  body.append(new Node(3, "Policy body"));
  const documentValue = new Document("Safe title", new HTMLCollection(anchors), body);
  const entries = new Array(1005);
  entries[0] = ["key-0", "€"];
  for (let index = 1; index < entries.length; index += 1) entries[index] = ["key-" + index, "v"];
  const localValue = new Storage(entries);
  const sessionValue = new Storage([]);
  const __field = new HTMLInputElement("INPUT");
  __field.setAttribute("type", "EMAIL");

  Object.defineProperty(globalThis, "document", { configurable: true, get() { return documentValue; } });
  Object.defineProperty(globalThis, "localStorage", { configurable: true, get() { return localValue; } });
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, get() { return sessionValue; } });
  globalThis.__setTitle = (value) => { documentState.get(documentValue).title = value; };
  globalThis.__setLinks = (links) => {
    documentState.get(documentValue).links = new HTMLCollection(
      links.map((link) => new HTMLAnchorElement(link.href, link.text))
    );
  };
  globalThis.__setHeadings = (texts) => {
    documentState.get(documentValue).headings = texts.map((text) => {
      const heading = new HTMLElement("H1");
      for (const part of Array.isArray(text) ? text : [text]) heading.append(new Node(3, part));
      return heading;
    });
  };
  globalThis.__wasBlurred = () => htmlState.get(__field).blurred;
  globalThis.__setFieldValue = (value) => { inputState.get(__field).value = value; };
`;

const POISON_PAGE_REALM = String.raw`
  const poisonedGetter = { configurable: true, get() { throw new Error("page getter invoked"); } };
  Object.defineProperty(globalThis, "document", poisonedGetter);
  Object.defineProperty(globalThis, "localStorage", poisonedGetter);
  Object.defineProperty(globalThis, "sessionStorage", poisonedGetter);
  Object.defineProperty(documentValue, "title", poisonedGetter);
  Object.defineProperty(anchors[0], "href", poisonedGetter);
  Object.defineProperty(__field, "tagName", poisonedGetter);
  __field.getAttribute = __field.blur = function () { throw new Error("page own method invoked"); };
  localValue.key = localValue.getItem = function () { throw new Error("page own method invoked"); };
  for (const [prototype, name] of [
    [Document.prototype, "title"], [Document.prototype, "links"], [Document.prototype, "body"],
    [Storage.prototype, "length"], [HTMLCollection.prototype, "length"],
    [HTMLAnchorElement.prototype, "href"], [Node.prototype, "firstChild"],
    [Node.prototype, "nextSibling"], [Node.prototype, "parentNode"],
    [Node.prototype, "nodeType"], [Node.prototype, "nodeValue"],
    [Element.prototype, "tagName"], [HTMLElement.prototype, "isContentEditable"],
    [HTMLInputElement.prototype, "value"]
  ]) Object.defineProperty(prototype, name, poisonedGetter);
  Storage.prototype.key = Storage.prototype.getItem = function () { throw new Error("page method invoked"); };
  HTMLCollection.prototype.item = function () { throw new Error("page method invoked"); };
  Element.prototype.getAttribute = function () { throw new Error("page method invoked"); };
  HTMLElement.prototype.blur = function () { throw new Error("page method invoked"); };
  Array.prototype.push = function () { throw new Error("page intrinsic invoked"); };
  String.prototype.slice = String.prototype.trim = String.prototype.toLowerCase =
    String.prototype.includes = String.prototype.indexOf = String.prototype.charCodeAt =
      function () { throw new Error("page intrinsic invoked"); };
  RegExp.prototype.test = function () { throw new Error("page intrinsic invoked"); };
  globalThis.Blob = function () { throw new Error("page Blob invoked"); };
  Reflect.apply = function () { throw new Error("page Reflect.apply invoked"); };
  JSON.stringify = function () { throw new Error("page JSON.stringify invoked"); };
`;

test("an image map does not cost the page its privacy-policy candidates", async () => {
  // `document.links` is <a href> AND <area href>. The href getter is captured
  // from HTMLAnchorElement.prototype and WebIDL brand-checks its receiver, so
  // calling it on an <area> throws "Illegal invocation". That failed the whole
  // wire, and the probe published the loss as a fact about the SITE: any page
  // carrying an image map lost its privacy-policy evidence.
  const { chromium } = await import("playwright");
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    const key = createBoundedPageCollectorKey();
    await context.addInitScript(installBoundedPageCollector, key);
    const page = await context.newPage();
    await page.setContent(
      `<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" usemap="#m">` +
        `<map name="m"><area shape="rect" coords="0,0,1,1" href="https://example.com/imagemap"></map>` +
        `<a href="https://example.com/privacy">Privacy</a>`
    );
    const collection = await collectPrivacyPolicyLinks(page, key);

    // The <area> comes first in document.links here, so before the fix the
    // collector returned its failure wire and no candidate survived.
    assert.deepEqual(
      collection.links.map((link) => link.href),
      ["https://example.com/privacy"]
    );
    assert.equal(collection.truncated, false);
  } finally {
    await browser.close();
  }
});

test("links into the page being read are left out only when the caller names that page", async () => {
  // A policy page's own URL names privacy, so each "#" control or contents
  // entry on it matches as a candidate: fourteen of them filled the list
  // before its link to another document. The scanned page's own collection
  // names no document and must be unchanged, including when the page plants
  // a skipDocument of its own on Object.prototype.
  const { chromium } = await import("playwright");
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    const key = createBoundedPageCollectorKey();
    await context.addInitScript(installBoundedPageCollector, key);
    const page = await context.newPage();
    await page.route("https://example.com/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body:
          Array.from({ length: 14 }, (_, index) => `<a href="#section-${index}">Section ${index}</a>`).join("") +
          `<a href="/privacy/full-policy">Full privacy policy</a>` +
          `<script>Object.prototype.skipDocument = "https://example.com/privacy";</script>`
      })
    );
    await page.goto("https://example.com/privacy");

    const scannedPage = await collectPrivacyPolicyLinks(page, key);
    assert.deepEqual(
      scannedPage.links.map((link) => link.href),
      Array.from({ length: 12 }, (_, index) => `https://example.com/privacy#section-${index}`)
    );
    assert.equal(scannedPage.truncated, true);

    const policyPage = await collectPrivacyPolicyLinks(page, key, { skipDocument: "https://example.com/privacy" });
    assert.deepEqual(policyPage.links, [{ href: "https://example.com/privacy/full-policy", text: "Full privacy policy" }]);
    assert.equal(policyPage.truncated, false);
  } finally {
    await browser.close();
  }
});

test("the text without closed panels leaves out only unopened dialogs and unselected tabs, whatever the page replaces", async () => {
  // The privacy hub rule measures prose outside a page's closed panels: a
  // dialog the page has not opened (a dialog element, role dialog or
  // alertdialog, aria-modal) and a tab panel it has not selected, which the
  // browser does not render. A collapsed details body, a menu kept
  // display: none and text hidden in place still count, as a policy's folded
  // sections must; so do an open dialog, the selected tab and a panel that is
  // a display: contents wrapper, which has no box of its own but renders its
  // content. The page's own replacements for the checks the collector uses
  // change nothing.
  const { chromium } = await import("playwright");
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    const key = createBoundedPageCollectorKey();
    await context.addInitScript(installBoundedPageCollector, key);
    const page = await context.newPage();
    await page.route("https://example.com/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body:
          `<!doctype html><title>Privacy Center</title><body>` +
          `<p>Shown.</p>` +
          `<div style="display:none"><p>Menu kept display none.</p></div>` +
          `<div hidden><p>Hidden attribute.</p></div>` +
          `<details><summary>Summary shown.</summary><p>Collapsed body.</p></details>` +
          `<div role="tablist"><button role="tab" aria-selected="true">One</button></div>` +
          `<div role="tabpanel"><p>Selected tab.</p></div>` +
          `<div role="tabpanel" hidden><p>Unselected tab.</p></div>` +
          `<div role=" TabPanel " style="display:none"><p>Unselected tab, spelled loosely.</p></div>` +
          `<div style="display:none"><div role="alertdialog" aria-modal="true"><p>Preference center.</p></div></div>` +
          `<div aria-modal="true" style="display:none"><p>Modal without a role.</p></div>` +
          `<div role="dialog" style="display:none"><p>Dialog by role alone.</p></div>` +
          `<dialog><p>Closed dialog.</p></dialog>` +
          `<dialog open><p>Open dialog.</p></dialog>` +
          `<div role="dialog" style="display:contents">Dialog wrapper text. <span>Wrapped span.</span></div>` +
          `<div role="tabpanel" style="display:contents"><p>Tab wrapper text.</p></div>` +
          `<div role="region" style="display:none"><p>Hidden region.</p></div>` +
          `<script>` +
          `Element.prototype.checkVisibility = function () { return true; };` +
          `Element.prototype.getAttribute = function () { return null; };` +
          `window.getComputedStyle = function () { return { getPropertyValue: function () { return "contents"; } }; };` +
          `CSSStyleDeclaration.prototype.getPropertyValue = function () { return "contents"; };` +
          `</script></body>`
      })
    );
    await page.goto("https://example.com/privacycenter");

    const read = async (method: "text" | "textWithoutClosedPanels") => {
      const wire = JSON.parse((await callBoundedPageCollector(page, key, method, 4_096)) ?? "null") as {
        value: string;
        truncated: boolean;
      };
      return { value: wire.value.replace(/\s+/g, " ").trim(), truncated: wire.truncated };
    };
    assert.deepEqual(await read("textWithoutClosedPanels"), {
      value:
        "Shown. Menu kept display none. Hidden attribute. Summary shown. Collapsed body. One Selected tab. " +
        "Open dialog. Dialog wrapper text. Wrapped span. Tab wrapper text. Hidden region.",
      truncated: false
    });
    // The policy text compared against the visit keeps everything.
    assert.deepEqual(await read("text"), {
      value:
        "Shown. Menu kept display none. Hidden attribute. Summary shown. Collapsed body. One Selected tab. " +
        "Unselected tab. Unselected tab, spelled loosely. Preference center. Modal without a role. Dialog by role alone. " +
        "Closed dialog. " +
        "Open dialog. Dialog wrapper text. Wrapped span. Tab wrapper text. Hidden region.",
      truncated: false
    });

    // The rendering check is the browser's answer now: a page that stops
    // rendering its body has closed every panel in it, and keeps the rest.
    await page.evaluate(() => document.body.setAttribute("style", "display:none"));
    assert.deepEqual(await read("textWithoutClosedPanels"), {
      value:
        "Shown. Menu kept display none. Hidden attribute. Summary shown. Collapsed body. One Hidden region.",
      truncated: false
    });
  } finally {
    await browser.close();
  }
});

test("a typed field is only counted when the scanner's sentinel actually landed", async () => {
  const key = createBoundedPageCollectorKey();
  const realm = hostileDomRealm();
  realm.run(`(${installBoundedPageCollector.toString()})(${JSON.stringify(key)})`);
  const sentinel = "sbl-sentinel-0123456789";

  // A field that refused the input reads back empty. Playwright's type()
  // resolves either way, so this readback is the only thing separating a
  // recorded keystroke from a claimed one.
  assert.equal(
    await callBoundedElementCollector(realm.element, key, "sentinelPresent", sentinel),
    false
  );

  realm.run(`__setFieldValue(${JSON.stringify(sentinel)})`);
  assert.equal(
    await callBoundedElementCollector(realm.element, key, "sentinelPresent", sentinel),
    true
  );

  // Only the scanner's own synthetic value counts; a field holding something
  // else is not evidence that this probe's keystrokes were accepted.
  realm.run(`__setFieldValue("someone else's text")`);
  assert.equal(
    await callBoundedElementCollector(realm.element, key, "sentinelPresent", sentinel),
    false
  );

  // An empty or missing expectation can never report success.
  realm.run(`__setFieldValue(${JSON.stringify(sentinel)})`);
  assert.equal(await callBoundedElementCollector(realm.element, key, "sentinelPresent", ""), false);
  assert.equal(await callBoundedElementCollector(realm.element, key, "sentinelPresent"), false);
});

test("a poisoned value accessor cannot change the sentinel answer", async () => {
  const key = createBoundedPageCollectorKey();
  const realm = hostileDomRealm();
  realm.run(`(${installBoundedPageCollector.toString()})(${JSON.stringify(key)})`);
  const sentinel = "sbl-sentinel-0123456789";
  realm.run(`__setFieldValue(${JSON.stringify(sentinel)})`);
  realm.run(POISON_PAGE_REALM);

  // The collector captured the value accessor before the page ran, so a
  // hostile getter cannot hide a landed sentinel.
  assert.equal(
    await callBoundedElementCollector(realm.element, key, "sentinelPresent", sentinel),
    true
  );

  // Nor can it manufacture one: a refused field still reads back as refused.
  const cleanRealm = hostileDomRealm();
  cleanRealm.run(`(${installBoundedPageCollector.toString()})(${JSON.stringify(key)})`);
  cleanRealm.run(POISON_PAGE_REALM);
  assert.equal(
    await callBoundedElementCollector(cleanRealm.element, key, "sentinelPresent", sentinel),
    false
  );
});
