// A disclaimer can govern the whole document, even when headings, menus
// or another paragraph separate it from a supported sentence. These flags
// trigger review. None establishes who spoke or which policy is in force.
export function documentQualifier(text: string) {
  if (/\b(?:(?:sample|example|template|draft|mock|illustrative|hypothetical|fictional) (?:privacy )?(?:statement|text|policy|notice|wording|clause)|(?:prior|previous|archived|obsolete|former|retired|superseded) (?:privacy )?(?:version|policy|notice|rule|statement)|(?:was|is|has been) (?:retired|superseded|fictional|hypothetical)|no longer (?:applies|current|in (?:effect|force))|(?:another|a different) (?:organi[sz]ation|publisher|company|website|product)(?:['’]s)?)\b/i.test(text)) return "example";
  if (/\b(?:does not|do not|doesn['’]t|don['’]t|never) (?:describe|represent|reflect|govern|cover|apply to) (?:this|these|our|the (?:current|public))\b/i.test(text) ||
      /\b(?:outside (?:the )?scope|out of scope|not (?:covered|governed|included) (?:by|in)|(?:excludes?|excluding) (?:our |the )?(?:home ?page|public pages?)|(?:only (?:covers?|applies to)|covers? only) (?:our |the )?(?:app|mobile|portal)|(?:app|application|portal) only)\b/i.test(text)) return "exception";
  if (/\b(?:signed[ -]in|logged[ -]in|authenticated|registered) (?:users?|visitors?|customers?|members?|sessions?|accounts?)\b|\b(?:after (?:login|log[ -]in|sign[ -]in)|members? only)\b/i.test(text)) return "region";
  return null;
}

export function nearbyQualifier(text: string) {
  const scope = documentQualifier(text);
  if (scope && scope !== "region") return scope;
  if (/\b(?:for example|formerly|for illustration|as an example|hypothetical|fictional|not our (?:policy|practice)|used to (?:read|say))\b/i.test(text)) return "example";
  if (/\b(?:residents? of|for (?:users|visitors|residents) (?:in|of|from)|(?:california|european|eu|eea|uk|us|u\.s\.|[a-z]+ state) (?:residents|visitors|users)|(?:certain|some) (?:states|regions|countries))\b/i.test(text)) return "region";
  if (/\b(?:except(?:ion|ions)?|unless|exclud(?:es?|ing)|subject to|limited to|(?:only|solely) (?:for|in|on|when)|appl(?:y|ies) (?:only |just )?to|does not apply|provided that|do not apply|may not apply|depending on|in certain (?:cases|regions|states)|effective (?:from|until|date)|until (?:19|20)\d\d)\b/i.test(text)) return "exception";
  return scope;
}
