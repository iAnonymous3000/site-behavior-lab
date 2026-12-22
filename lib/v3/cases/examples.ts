import { armCountDisplayV3 } from "../count-format";
import { lookupEntityV3 } from "../entity-catalog";
import type { VisitQuestion } from "../investigation-questions";
import type { FingerprintSignalKindV3, ScanReportV3 } from "../schema";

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
export function examples(report: ScanReportV3, question: VisitQuestion): Example[] {
  const arm = report.leadArm;
  if (question.topic === "destinations") {
    const digest = report.provenance.engineVersions.entityCatalogDigest;
    return question.exampleRequests.map(i => {
      const r = arm.network[i];
      if (!r.thirdParty || r.shields.blocked || r.fromServiceWorker || r.method === "OPTIONS" ||
          !r.status || r.status < 200 || r.status >= 300) throw new Error("Expected an outside response");
      const entity = lookupEntityV3(r.domain, digest);
      const label = r.domain === "dap.digitalgov.gov" ? "dap.digitalgov.gov" :
        entity?.matchedDomain === "googletagmanager.com" ? "Shared Google tag host · googletagmanager.com" :
        entity ? entity.entity + " domain · " + entity.matchedDomain : "Outside host · see original";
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
