import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

// Only for tests that replace the host signature verifier. The DSSE payload
// follows the CI producer's serialization and is bound to real fixture bytes.
export function v1CiBundleFixture(
  root: string, candidate: string, artifact: string,
  invocationId = "https://github.com/iAnonymous3000/site-behavior-lab/actions/runs/12345/attempts/2"
): string {
  const repository = "https://github.com/iAnonymous3000/site-behavior-lab";
  const sha256 = createHash("sha256").update(readFileSync(path.join(root, artifact))).digest("hex");
  const statement = {
    _type: "https://in-toto.io/Statement/v1",
    subject: [{ name: path.posix.basename(artifact), digest: { sha256 } }],
    predicateType: "https://slsa.dev/provenance/v1",
    predicate: {
      buildDefinition: {
        externalParameters: { workflow: { ref: "refs/heads/main", repository, path: ".github/workflows/ci.yml" } },
        resolvedDependencies: [{ uri: `git+${repository}@refs/heads/main`, digest: { gitCommit: candidate } }]
      },
      runDetails: { metadata: { invocationId } }
    }
  };
  return JSON.stringify({
    mediaType: "application/vnd.dev.sigstore.bundle.v0.3+json",
    verificationMaterial: {},
    dsseEnvelope: {
      payload: Buffer.from(JSON.stringify(statement)).toString("base64"),
      payloadType: "application/vnd.in-toto+json",
      signatures: [{ sig: "Zml4dHVyZQ==" }]
    }
  }) + "\n";
}
