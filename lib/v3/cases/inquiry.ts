/** A draft on the user's device. Never send or attach anything. */
export type Lead = {
  domain: string; date?: string; observation?: string; limit?: string;
  question: string; evidence?: string; agency?: string;
};
export type Audience = "operator" | "federal" | "local" | "reviewer";

export function inquiry(lead: Lead, audience: Audience) {
  const { domain, date, observation, limit, question, evidence, agency } = lead;
  const period = date ? " on " + date + " (UTC)" : " at the time of this request";
  if (audience === "federal" || audience === "local") {
    const federal = audience === "federal";
    return [
      (federal ? "Freedom of Information Act request" : "Public records request") + " concerning " + domain,
      "To " + (federal && agency ? "the records office at " + agency : "the appropriate public records office") + ",",
      "I request electronic copies of the following existing records in effect" + period +
        " for the signed-out public website at " + domain + ". Please limit the search to the web analytics and cookie systems used on the public pages.",
      "1. The approved vendor list and classification of required and optional tools.\n" +
        "2. The analytics event data dictionary and field filtering rules, including any handling of opt-out signals.\n" +
        "3. The applicable event retention schedule and configuration governing transfers to service providers." +
        (federal && agency ? "\n4. Any agency tag inventory distinguishing Digital Analytics Program tags from separate agency analytics, with the access roles for each property." : ""),
      "Please exclude individual visitor records, raw logs, credentials and personal identifiers. I am seeking existing documents only. Please let me know in advance if fees would apply.",
      "Thank you."
    ].join("\n\n");
  }
  return [
    (audience === "operator" ? "Question about privacy controls on " : "Independent review requested for ") + domain,
    date ? "I am reviewing a signed-out browser study of " + domain + " from " + date + " (UTC)." :
      "I am trying to understand the privacy controls on " + domain + ". I do not have a matching current Lab baseline.",
    observation, limit,
    audience === "operator" ? question :
      "Can you independently check the following question, including contrary evidence and missing controls?\n\n" + question,
    evidence,
    audience === "operator" ?
      "Please identify any scope, configuration or documentation I may have missed. I would like to correct any misunderstanding. Please do not send individual visitor records." :
      "Please keep any supporting files private. Record which observations you could verify, how you reproduced them and what remains unknown.",
    "Thank you."
  ].filter(Boolean).join("\n\n");
}
