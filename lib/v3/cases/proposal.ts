/** An assistant can suggest a question. Only the person reviewing the
 * plan enters a site, selects active checks and authorizes a visit. */
import { visitCeiling } from "../online/protocol";

const questions = {
  signals: ["Do responses change with a privacy signal?", "Compare default visits, Global Privacy Control and Do Not Track. Check the document header and browser property separately."],
  refusal: ["What continues after a refusal?", "For an authorized HTTPS site, select refusal checks. Verify the saved choice, then compare the still-open page and the reopened page."],
  policy: ["Does a notice describe the activity?", "Compare the precise wording and linked documents with the covered page, signal and browser response. Check exceptions and dates."],
  markers: ["Can a test value travel onward?", "Select URL markers only with permission. The site receives the test query. Other recipients may record it too."]
} as const;
export type Topic = keyof typeof questions;
export const topics = Object.keys(questions) as Topic[];
export function proposal(topic: unknown) {
  if (typeof topic !== "string" || !Object.hasOwn(questions, topic)) return null;
  const [question, steps] = questions[topic as Topic];
  return {
    schema: "sbl-proposal/1", topic, question, steps,
    maximumVisits: visitCeiling(topic === "refusal", topic === "markers"),
    review: "https://sitebehavior.org/investigate/live/#review=" + topic,
    permission: "No website, visit or authorization supplied. The person opening the link must choose the site and review the final plan. Refusals and markers start off."
  };
}
export const proposalTool = {
  name: "propose", description: "Suggest one bounded investigation for human review. No site, credentials, authorization or action. Show the user the review link.",
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: { type: "object", properties: { topic: { type: "string", enum: topics } }, required: ["topic"], additionalProperties: false }
};
