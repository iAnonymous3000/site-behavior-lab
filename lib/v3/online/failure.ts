import { operatorFailureKind, PublicFacingError } from "../../public-errors";
import { LocationUnavailable } from "./check-exit";

/** Record the failed step without target URLs, exception text or intent. */
export function logInvestigationFailure(
  stage: "admission" | "stream" | "visit", error: unknown, signal: AbortSignal
) {
  if (signal.aborted || error instanceof PublicFacingError || error instanceof LocationUnavailable) return;
  console.error("[v3/investigate] unexpected failure", { stage, kind: operatorFailureKind(error) });
}
