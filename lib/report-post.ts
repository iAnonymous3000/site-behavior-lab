export const SHARE_TAGLINE = "See what a site does, not what it says. Open-source and reproducible:";

/** Only an actual report link can complete the invitation at the end. */
export function reportPostText(text: string, link: string): string {
  return !link && text.endsWith(SHARE_TAGLINE) ? text.slice(0, -SHARE_TAGLINE.length).trimEnd() : text;
}
