import { partyKey } from "../domain-utils";

// Only for finding a published case and recognizing the initial landing.
// GOV.UK's public home is www.gov.uk. Neither name grants authority over
// other gov.uk sites, and the scanner always keeps their PSL boundaries.
export function sameWebsiteName(a: string, b: string) {
  if (a === b) return true;
  const bare = a.length < b.length ? a : b;
  const www = bare === a ? b : a;
  return !bare.startsWith("www.") && www === "www." + bare && (bare === "gov.uk" || partyKey(www) === partyKey(bare));
}
