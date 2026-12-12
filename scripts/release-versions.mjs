// The research contract for 1.1 is separate. Only the original 1.0.0 line
// admits numbered release candidates. Every stable patch has its own target.
const v1Version = /1\.0\.(?:0(?:-rc\.[1-9]\d*)?|[1-9]\d*)/;
const legacyVersion = /0\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/;
export const RELEASE_VERSION_PATTERN = new RegExp("^(?:" + legacyVersion.source + "|" + v1Version.source + ")$");
const v1Pattern = new RegExp("^" + v1Version.source + "$");

export function v1ReleaseTarget(version) {
  if (typeof version !== "string" || !v1Pattern.test(version)) return null;
  return version.split("-")[0];
}
