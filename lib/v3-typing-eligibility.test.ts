import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright";
import { typeCanaryInDocument } from "./v3/probes/keystroke-probe";

test("Chromium typing exercises only visible, editable controls", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const canary = "sblcanary0123456789abcdef";

  async function check(html: string, expected: string[], types: string[], shadow = 0, extra: { limits?: string[]; searchExcluded?: number } = {}) {
    const page = await browser.newPage();
    try {
      await page.setContent(html);
      await page.evaluate(() => {
        const sent: string[] = [];
        document.addEventListener("input", event => {
          sent.push((event.composedPath()[0] as HTMLElement).id);
          document.body.dataset.sent = JSON.stringify(sent);
        }, true);
      });
      const result = await page.evaluate(typeCanaryInDocument, { canary, maxFields: 6 });
      assert.deepEqual(await page.evaluate(() => JSON.parse(document.body.dataset.sent ?? "[]")), expected);
      assert.deepEqual(result, {
        fieldsAttempted: expected.length, fieldsTyped: expected.length, readbackFailedFields: 0,
        fieldTypes: types, shadowDomFieldsTyped: shadow, ...extra
      });
    } finally {
      await page.close();
    }
  }

  await t.test("a disabled fieldset permits its first legend only", () => check(`
    <fieldset disabled>
      <legend><span><input id="legend" type="email"></span><input disabled id="direct"></legend>
      <textarea id="disabled"></textarea>
      <legend><input id="second"></legend>
    </fieldset>
    <textarea id="comment"></textarea>
  `, ["legend", "comment"], ["email", "textarea"]));

  await t.test("search and suggestion controls do not consume the field budget", () => check(`
    <input id="a" name="search_query"><input id="b" name="productSearchBox">
    <textarea id="c" placeholder="Search"></textarea>
    <textarea id="d" aria-label="site-search"></textarea>
    <input id="e" class="address_auto_complete"><input id="f" name="gsc_input">
    <input id="g" type="search"><textarea id="h" role="searchbox"></textarea>
    <textarea id="i" aria-autocomplete="list"></textarea>
    <input id="j" onfocus="this.name='search_query'">
    <input id="k" name="site_typeahead"><textarea id="l" class="auto-suggest"></textarea>
    <form action="/search_results"><textarea id="m"></textarea></form>
    <input id="kept" name="first_name" autocomplete="given-name">
  `, ["kept"], ["text"], 0, { searchExcluded: 13, limits: ["input-field-changed"] }));

  await t.test("a conflicting search hint overrides contact names while ordinary autofill stays eligible", () => check(`
    <input id="a" name="contact_name" placeholder="Location">
    <textarea id="b" name="contact_message" placeholder="Your query"></textarea>
    <textarea id="c" name="research_notes"></textarea>
    <input id="d" autocomplete="email" type="email">
    <input id="e" autocomplete="tel" type="tel">
    <textarea id="f" name="customerComment" class="search-result"></textarea>
  `, ["c", "d", "e"], ["email", "tel", "textarea"], 0, { searchExcluded: 3 }));

  await t.test("labels, alternate languages, referenced names and keyboard hints exclude lookups", () => check(`
    <label for="a">Search this website</label><input id="a">
    <label>Search for a contact<input id="b" name="contactSearch"></label>
    <input type="email" aria-label="Search by email">
    <span id="what">Suche</span><input aria-labelledby="what">
    <input aria-label="Buscar" type="tel"><input enterkeyhint="search">
    <input aria-label="検索"><input name="q"><input id="valid" type="email">
  `, ["valid"], ["email"], 0, { searchExcluded: 8 }));

  await t.test("unresolved labels limit coverage separately from actual lookup hints", () => check(`
    <input aria-labelledby="missing"><span id="outer">Email</span>
    <div id="host"></div><script>
      document.getElementById("host").attachShadow({ mode: "open" }).innerHTML =
        '<input id="cross-root" aria-labelledby="outer"><input id="reachable" type="tel">';
    </script>
    <span id="find">Search contacts</span><input aria-labelledby="missing find">
    <input name="postal_code"><input name="billingCity">
    <input id="valid" type="email" aria-labelledby="outer">
  `, ["valid", "reachable"], ["email", "tel"], 1, { searchExcluded: 3, limits: ["input-label-unresolved"] }));

  await t.test("one shadow root with a missing label cannot hide nested or sibling inputs", () => check(`
    <div id="one"></div><div id="two"></div>
    <script>
      const first = document.getElementById("one").attachShadow({ mode: "open" });
      first.innerHTML = '<input aria-labelledby="missing"><div id="inner"></div>';
      first.getElementById("inner").attachShadow({ mode: "open" }).innerHTML =
        '<input type="search"><input type="email" id="nested">';
      document.getElementById("two").attachShadow({ mode: "open" }).innerHTML =
        '<input type="password"><textarea id="sibling"></textarea>';
    </script>
  `, ["nested", "sibling"], ["email", "textarea"], 2, { searchExcluded: 1, limits: ["input-label-unresolved"] }));

  await t.test("a missing label does not relax the field limit", () => check(`
    <input aria-labelledby="missing"><input id="a"><input id="b"><input id="c">
    <input id="d"><input id="e"><input id="f"><div id="root"></div>
    <script>document.getElementById("root").attachShadow({ mode: "open" }).innerHTML = '<input id="extra">';</script>
  `, ["a", "b", "c", "d", "e", "f"], ["text"], 0, { limits: ["input-label-unresolved", "input-field-limit"] }));

  await t.test("a late shadow root records that discovery was cut short", () => check(`
    <input id="quiet">${"<span></span>".repeat(1500)}<div id="root"></div>
    <script>document.getElementById("root").attachShadow({mode:"open"}).innerHTML = '<input type="email">';</script>
  `, ["quiet"], ["text"], 0, { limits: ["input-element-limit"] }));

  await t.test("inert and fully transparent controls do not spend the six-field budget", () => check(`
    <input inert id="inert"><section inert><textarea id="inside"></textarea></section>
    <input style="opacity:0" id="transparent"><div style="opacity:0"><input id="faded"></div>
    <input type="password"><input readonly><input hidden>
    <input id="faint" style="opacity:0.1"><input id="below" style="position:absolute;top:3000px">
    <input id="a"><input id="b"><input id="c"><input id="d"><input id="beyond">
  `, ["faint", "below", "a", "b", "c", "d"], ["text"], 0, { limits: ["input-field-limit"] }));

  await t.test("open shadow hosts and assigned slots respect their composed ancestors", () => check(`
    <div inert><div id="held"></div></div>
    <div style="opacity:0" id="clear"></div>
    <div id="slotHost"><input id="slotted"></div>
    <div id="usable"></div>
    <script>
      for (const host of ["held", "clear", "usable"]) {
        document.getElementById(host).attachShadow({mode:"open"}).innerHTML =
          '<input type="tel" id="' + host + '-field">';
      }
      document.getElementById("slotHost").attachShadow({mode:"open"}).innerHTML =
        '<div inert><slot></slot></div>';
    </script>
  `, ["usable-field"], ["tel"], 1));

  await t.test("input and focus handlers can revoke eligibility before a value is set", () => check(`
    <input id="first" oninput="
      document.getElementById('later').disabled = true;
      document.getElementById('changed').type = 'password';
      document.getElementById('removed').remove();">
    <input id="later"><input id="changed"><input id="removed">
    <input id="onFocus" onfocus="this.parentElement.style.opacity = '0'">
  `, ["first"], ["text"], 0, { limits: ["input-field-changed"] }));

  await t.test("a page containing only inaccessible fields records no attempt", () => check(`
    <fieldset disabled><input id="hidden"></fieldset><textarea inert></textarea>
  `, [], []));

  await t.test("a modal makes the rest of the document implicitly inert", () => check(`
    <input id="outside"><dialog><input id="inside" type="email"></dialog>
    <script>document.querySelector("dialog").showModal()</script>
  `, ["inside"], ["email"], 0, { limits: ["input-field-changed"] }));
});
