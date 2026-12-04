# Direction A, "document of record"

The design layer chosen on 2026-11-13. A page opts in by rendering the `da`
class on its shell. Tests hold its mechanical rules: tokens, same-origin
loading and fonts (`lib/design-layer-rules.test.ts`, `lib/design-fonts.test.ts`),
and a report page's size budget (`scripts/smoke-static-site.mjs`). The font
files' provenance and licenses are in `THIRD_PARTY_INVENTORY.json`.

## What a report page may carry

A report page is one of about a thousand, so stay inside the size budget this
way:

- Render nothing per request as elements. A figure's marks are one run of text
  per row.
- Bound per-domain rows (the evidence table shows at most 30).
- Render no text twice. A limit's paragraphs are in the page once.
- A list key never holds the text it keys.
- Render nothing that neither screen nor paper shows.
- Put constant rules (font faces) in a stylesheet, not in the page.

## Rules that are the product

- A claim's limit is on the page beside it, without a click. `LimitLine` can
  hold more behind the limit sentence, but the sentence itself is always shown.
  The text behind it is in the element after the `details`, once; paper always
  shows it, by a rule of its own.
- No color means good or bad. Prussian marks what stayed on the site, Tracer
  marks contact with another site. Tracer is used for nothing else.
- Three textures, used the same way everywhere: a solid mark is a request row
  on record, an open-ended box is a lower bound, hatching is not measured.
- STIX names "TM Math" as a Reserved Font Name. A subset keeps the family name
  STIX Two Text.
