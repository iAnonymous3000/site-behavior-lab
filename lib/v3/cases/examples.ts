import { armCountDisplayV3 } from "../count-format";
import { lookupEntityV3 } from "../entity-catalog";
import { outsideResponse, type VisitQuestion } from "../investigation-questions";
import type { FingerprintSignalKindV3, ScanArmV3, ScanReportV3 } from "../schema";

const features: Record<FingerprintSignalKindV3, string> = {
  "canvas": "Canvas", "canvas-font": "Font checks on canvas", webgl: "WebGL", audio: "Audio",
  webgpu: "WebGPU", "client-hints-high-entropy": "Detailed browser and device hints",
  "dom-font-enumeration": "Font checks in the page", "mutation-observer-replay": "Page change monitoring",
  webrtc: "WebRTC", "screen-hardware": "Screen or hardware information",
  "document-cookie-writes": "Cookie assignments by page scripts"
};

// Only closed labels and numbers from a verified, already public baseline.
// Keep arbitrary hostnames, paths, cookie names, API arguments and page text
// in the source file. A matched suffix never establishes the account or use.
export type Example = { pointer: string; fact: string };
function catalogLabel(domain: string, digest: ScanReportV3["provenance"]["engineVersions"]["entityCatalogDigest"]) {
  const entity = lookupEntityV3(domain, digest);
  if (domain === "dap.digitalgov.gov") return "dap.digitalgov.gov";
  if (entity?.matchedDomain === "googletagmanager.com") return "Shared Google tag host · googletagmanager.com";
  return entity ? entity.entity + " domain · " + entity.matchedDomain : null;
}

// Index every known outside label once. The first qualifying row supports
// the match even when the reader's five illustrative hosts are different.
export function catalogDestinations(arm: ScanArmV3, digest: ScanReportV3["provenance"]["engineVersions"]["entityCatalogDigest"]) {
  const found = new Map<string, number>();
  if (!armCountDisplayV3(arm, "network").label) arm.network.forEach((row, i) => {
    if (!outsideResponse(row)) return;
    const label = catalogLabel(row.domain, digest);
    if (label && !found.has(label)) found.set(label, i);
  });
  return [...found].map(([label, i]) => {
    const row = arm.network[i];
    const method = ["GET", "POST", "HEAD"].includes(row.method) ? row.method : "Other";
    const resource = ["script", "stylesheet", "image", "font", "fetch", "xhr", "document", "ping"].includes(row.resourceType)
      ? row.resourceType : "other";
    return { label, pointer: "/leadArm/network/" + i, method, resource, status: row.status,
      phase: row.phase === "passive-load" ? "initial load" : row.phase === "scroll-interaction" ? "scroll" : "other" };
  });
}

export function examples(report: ScanReportV3, question: VisitQuestion): Example[] {
  const arm = report.leadArm;
  if (question.topic === "destinations") {
    const digest = report.provenance.engineVersions.entityCatalogDigest;
    return question.exampleRequests.map(i => {
      const r = arm.network[i];
      if (!outsideResponse(r)) throw new Error("Expected an outside response");
      const label = catalogLabel(r.domain, digest) ?? "Outside host · see original";
      const phase = r.phase === "passive-load" ? "initial load" : r.phase === "scroll-interaction" ? "scroll phase" : "other phase";
      return { pointer: "/leadArm/network/" + i,
        fact: label + " · Request " + r.id + " · " + phase + " · HTTP " + r.status };
    });
  }
  if (question.topic === "api" && !armCountDisplayV3(arm, "fingerprinting").label) {
    return arm.fingerprinting.slice(0, 5).map((row, i) => ({
      pointer: "/leadArm/fingerprinting/" + i, fact: features[row.kind]
    }));
  }
  if (question.topic === "storage" && !armCountDisplayV3(arm, "cookies").label) {
    return arm.cookies.flatMap((row, i) => {
      if (row.session !== false || row.ttlDays === null || row.ttlDays < 0) return [];
      const label = row.name === "_ga" ? "_ga" : row.name.startsWith("_ga_") ? "_ga_… family" :
        row.name === "_gid" ? "_gid" : row.name === "_fbp" ? "_fbp" : null;
      if (!label) return [];
      return [{ pointer: "/leadArm/cookies/" + i,
        fact: label + " · " + (row.thirdParty ? "third-party" : "first-party") + " · " +
          (row.ttlDays === 0 ? "non-session, remaining time rounded to 0 days" : "about " + row.ttlDays + " days remaining in the browser") }];
    }).slice(0, 5);
  }
  return [];
}
