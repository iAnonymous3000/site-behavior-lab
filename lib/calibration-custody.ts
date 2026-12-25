/** Cross-check the historical v3 records against the three files already
 * verified by path and digest in the measurement binding. */
export function verifyCalibrationCustody(
  binding: Record<string, unknown>,
  study: Record<string, unknown>,
  custody: unknown,
  roster: unknown,
  candidateCommit: string,
  carrierCommit: string
): void {
  const file = (name: string) => {
    const path = binding[name + "Path"];
    const sha256 = binding[name + "Sha256"];
    if (typeof path !== "string" || typeof sha256 !== "string" || study[name + "Sha256"] !== sha256) {
      throw new Error(`Calibration study custody disagrees with the bound ${name}`);
    }
    return { path, sha256 };
  };
  const labelRosterAuthorization = file("labelRosterAuthorization");
  const rosterSelectionLedger = file("rosterSelectionLedger");
  const acquisitionAttemptLedger = file("acquisitionAttemptLedger");
  if (JSON.stringify(custody) !== JSON.stringify({
    labelRosterAuthorization, rosterSelectionLedger, acquisitionAttemptLedger
  })) {
    throw new Error("Calibration runtime receipt custody disagrees with the bound files");
  }
  if (JSON.stringify(roster) !== JSON.stringify({
    authorizationPath: labelRosterAuthorization.path,
    authorizationSha256: labelRosterAuthorization.sha256,
    selectionLedgerPath: rosterSelectionLedger.path,
    selectionLedgerSha256: rosterSelectionLedger.sha256,
    candidateCommit,
    carrierCommit
  })) {
    throw new Error("Calibration labels manifest roster disagrees with the bound files or commits");
  }
}
