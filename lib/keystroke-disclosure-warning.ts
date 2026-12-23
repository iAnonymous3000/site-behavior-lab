// The probe can dispatch input even when it cannot confirm that any field
// retained the full value. Never include a field name, value or destination.
const ATTEMPT =
  "This scan sent synthetic keystrokes but could not confirm a field kept the full value.";
export const TYPING_ATTEMPT_RECORDED = ATTEMPT +
  " Observed requests during typing are included in the request log.";
export const TYPING_ATTEMPT_OMITTED = ATTEMPT +
  " Requests from this incomplete probe were omitted from the recorded request log and counts.";
