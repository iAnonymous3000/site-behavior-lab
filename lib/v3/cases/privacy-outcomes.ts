import results from "../../../public/verification/privacy-outcomes-2026-12-29.json";
import { stepsPath, type PrivacyGoal } from "./privacy-steps";

// Only the controls below support these observations. Keep them out of the
// site studies, search totals, comparison arms and scanner.
function example(goal: PrivacyGoal, arms: (keyof typeof results.procedures)[], finding: string) {
  const rows = results.samples.flatMap((s, i) => arms.some(arm => arm === s.arm) ? ["/samples/" + i] : []);
  return { goal, arms, rows, finding, url: "https://sitebehavior.org" + stepsPath + "#" + goal };
}

export const localChecks = {
  kind: "controlled-experiment",
  source: "https://sitebehavior.org/verification/privacy-outcomes-2026-12-29.json",
  sha256: "35f459a15415d69c608acc26630e4ba424bf728cd4b4ebd8cae5b0e97c83a343",
  measured: results.completed, chromium: results.samples[0].version,
  scope: results.scope, method: results.method,
  cases: [
    example("shared_history", ["history-entry", "site-cookies", "recent-history"],
      "Deleting just the gift entry removed its title and kept the other visits. Removing cookies left the title. Clearing the last hour of history also removed unrelated visits."),
    example("repeat_ads", ["all-data-restore-target", "recent-history-data"],
      "Clearing cookies and site data for all sites erased another site’s saved game and ad choice. Restoring the shop choice did not bring either back. We did not test ad delivery."),
    example("keep_opt_out", ["unchanged", "site-cookies", "site-cookies-restore"],
      "The shop’s first-party opt-out survived a restart. Removing its cookies erased the choice. Setting it again restored it. The test only checked the local marker."),
    example("site_reset", ["site-cookies", "reset-site", "reset-site-restore"],
      "Removing cookies left dark mode on. Resetting just the shop cleared the theme and the shop’s ad choice. Other history, the other site’s opt-out and its game save survived."),
    example("cookie_choice", ["refuse-check", "refuse-then-clear"],
      "The refusal was still saved after a restart unless we cleared that site’s storage. A saved refusal alone cannot show what a website actually sends."),
    example("game_progress", ["game-regular", "game-separate", "game-private", "game-cleared"],
      "A new level survived in the usual profile and in a separate persistent one. It was lost after closing the disposable session or clearing game data."),
    example("broken_page", ["lesson-no-change", "lesson-restore", "lesson-stays-open"],
      "A simulated rule blocked a local video. A lesson-only exception let it play. The same video stayed blocked on another page. The lesson remained exempt until we restored the rule.")
  ]
};
