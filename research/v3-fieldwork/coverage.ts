import { readFileSync } from "node:fs";
import path from "node:path";
import { auditV3Coverage } from "../../lib/v3/measurement-coverage";

if (require.main === module) {
  const read = (name: string) => readFileSync(path.join("public/v3", name));
  console.log(JSON.stringify(auditV3Coverage(read("manifest.json"), read), null, 2));
}
