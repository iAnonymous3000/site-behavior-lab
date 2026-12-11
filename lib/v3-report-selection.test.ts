import assert from "node:assert/strict";
import test from "node:test";
import { makeLegacyStoredReportV3 } from "./v3-test-fixtures";
import { mountWithHooksV3 } from "./v3-test-hooks";

for (const duplicateOf of ["variant", "lead"] as const) {
  test(`a visit sharing the ${duplicateOf} ID shows its own evidence when selected`, () => {
    const report = makeLegacyStoredReportV3();
    const first = duplicateOf === "lead" ? report.leadArm : report.comparisonArms[0];
    const second = structuredClone(first);
    second.label = "Second visit";
    first.network[1].url = "https://www.google-analytics.com/first-visit";
    second.network[1].url = "https://www.google-analytics.com/second-visit";
    report.comparisonArms.push(second);

    const view = mountWithHooksV3("app/_components/v3/ReportViewV3.tsx", "ReportViewV3", {
      report,
      initialArmId: first.armId
    });
    const card = (label: string) => view.findElement((type, { children }) =>
      type === "button" && Array.isArray(children) && children[0]?.props?.children === label
    );
    function assertSelected(visit: typeof first, other: typeof first) {
      const html = view.render();
      assert.ok(html.includes(`Key Observed Behaviors (${visit.label})`));
      assert.ok(html.includes(visit.network[1].url));
      assert.ok(!html.includes(other.network[1].url));
      assert.equal(card(visit.label)["aria-pressed"], true);
      assert.equal(card(other.label)["aria-pressed"], false);
      assert.equal(html.match(/interventionCardActive/g)?.length, 1);
      assert.match(html, /Not compared \(ambiguous comparison\)/);
    }
    assertSelected(first, second);
    (card(second.label).onClick as () => void)();
    assertSelected(second, first);
    (card(first.label).onClick as () => void)();
    assertSelected(first, second);
    view.unmount();
  });
}
