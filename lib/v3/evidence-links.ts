const tabs = ["requests", "beacons", "cookies", "privacy-signals", "policy"] as const;
export type EvidenceTab = typeof tabs[number];
const sections = ["finding", "observations", "coverage", "aliases", "fingerprinting", "typing", "visits"] as const;
export type EvidenceSection = EvidenceTab | typeof sections[number];

// Report IDs identify immutable visits in recorded order. Arm labels and
// IDs can repeat. Only fixed section names and visit positions go in links.
export function evidenceHash(section: EvidenceSection, index: number) {
  const prefix = tabs.some(tab => tab === section) ? "v3-tab-" : "v3-";
  return "#" + prefix + section + (index ? "-visit-" + (index + 1) : "");
}

export function readEvidenceHash(hash: string, count: number) {
  if (!hash.startsWith("#v3-")) return null;
  const match = /-visit-([1-9]\d*)$/.exec(hash);
  const index = match ? Number(match[1]) - 1 : 0;
  if (index >= count || (match && index === 0)) return "unavailable";
  const section = [...tabs, ...sections].find(key => evidenceHash(key, index) === hash);
  if (!section || (section === "visits" && count < 2)) return "unavailable";
  return { section, index };
}

export function tabForSection(section: EvidenceSection): EvidenceTab | undefined {
  if (section === "aliases" || section === "fingerprinting" || section === "typing") return "privacy-signals";
  return tabs.find(tab => tab === section);
}

export function findingDestination(id: string | undefined): [EvidenceSection, string] {
  switch (id) {
    case "policy-unmentioned-entities": return ["policy", "Check names in the policy review"];
    case "beacon-identifiers":
    case "server-side-tagging": return ["beacons", "Inspect analytics beacons"];
    case "cname-cloaking": return ["aliases", "Check the tracking aliases"];
    case "fingerprinting-and-replay": return ["fingerprinting", "Inspect fingerprinting and replay signals"];
    case "typing-test-transmission": return ["typing", "Review the typing test"];
    case "third-party-footprint":
    case "minimal-footprint": return ["requests", "Inspect the request log"];
    default: return ["coverage", "Check what this visit measured"];
  }
}
