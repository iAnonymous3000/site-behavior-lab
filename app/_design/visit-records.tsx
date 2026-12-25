import { SCAN_CHECKS } from "@/lib/scan-checks";

/** The server renders the checks and their limits together after the form. */
export function VisitRecords() {
  return (
    <section className="method-card" aria-labelledby="method-card-title">
      <h2 id="method-card-title">What can one controlled visit show?</h2>
      <ul className="method-list">
        {SCAN_CHECKS.map((check) => (
          <li key={check.label}>
            <strong>{check.label}</strong>
            <span>{check.question}</span>
          </li>
        ))}
      </ul>
      <p className="method-note">
        Each report lists the test conditions and identifies partial or skipped checks.
        Other visits may differ.
      </p>
    </section>
  );
}
