import { armCountDisplayV3 } from "./count-format";
import { normalizeFirstPartyRegV3 } from "./entity-evidence";
import type { ScanArmV3 } from "./schema";
import { contactedRequestV3, hasUnconfirmedDeliveryV3 } from "./visit-evidence";

/** Partition the *request* count, not the distinct domains. A row can
 * contain several redirects. Its final destination gets one row only if
 * counted as third party. Never expose hostnames in a findings file. */
export function requestBreakdown(arm: ScanArmV3, site: string | null) {
  if (!arm.summary.thirdPartyRequests || armCountDisplayV3(arm, "network").label) return null;
  const first = normalizeFirstPartyRegV3(site, arm.network);
  const groups = new Map<string, {
    index: number; rows: number; visualResources: number; scripts: number; unconfirmed: number
  }>();
  let redirectOnly = 0;
  let recorded = 0;
  arm.network.forEach((row, index) => {
    const contact = contactedRequestV3(row, first);
    if (!contact?.thirdParty) return;
    recorded++;
    if (!contact.finalThirdPartyContact) {
      redirectOnly++;
      return;
    }
    const domain = row.registrableDomain.toLowerCase();
    const group = groups.get(domain) ?? { index, rows: 0, visualResources: 0, scripts: 0, unconfirmed: 0 };
    group.rows++;
    if (["image", "font", "stylesheet", "media"].includes(row.resourceType)) group.visualResources++;
    if (row.resourceType === "script") group.scripts++;
    if (hasUnconfirmedDeliveryV3(row)) group.unconfirmed++;
    groups.set(domain, group);
  });
  if (recorded !== arm.summary.thirdPartyRequests) return null;
  const largest = [...groups.values()].sort((a,b) => b.rows - a.rows || a.index - b.index).slice(0, 5);
  const otherFinal = recorded - redirectOnly - largest.reduce((sum, g) => sum + g.rows, 0);
  return { recorded, largest, redirectOnly, otherFinal };
}
