import { ClientFileTooLargeError } from "../../client-file-policy";
import { SignatureUnavailable } from "../online/signature";

// Never echo a parser error, file name, URL or unverified field into the UI.
export class EvidenceFileError extends Error {
  constructor(readonly kind: "online" | "case" | "study" | "verify") {
    super("Could not verify the selected evidence file.");
  }
}

export function evidenceFileMessage(issue: unknown, fallback: string) {
  if (issue instanceof SignatureUnavailable) return issue.message;
  if (issue instanceof ClientFileTooLargeError) {
    return "This file is too large. The limit for this reader is " +
      (issue.maxBytes / 1024 ** 2).toLocaleString("en-US") + " MiB.";
  }
  if (!(issue instanceof EvidenceFileError)) return fallback;
  switch (issue.kind) {
    case "online": return "This looks like online evidence. Choose Open report to verify it.";
    case "case": return "This looks like a private case. Choose Open private case to verify it.";
    case "study": return "Choose Open report for a study. Compare visits within the study itself.";
    case "verify": return "Could not verify this online evidence file. Check the file format, evidence digest and any signature against your original.";
  }
}
