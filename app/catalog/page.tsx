import { githubSourceUrlAtBuildCommit } from "@/lib/build-source-url";
import { calibrationIneligibilitySummary } from "@/lib/detector-calibration-reader";
import { committedDetectorCalibrationReadiness } from "@/lib/detector-calibration-source";
import { detectorValidationMetadata, detectorValidationRows } from "@/lib/detector-validation";
import {
  COVERAGE_BOUNDARY_ENTRIES,
  COVERAGE_BOUNDARY_REASON_COPY,
  coverageBoundaryMetadata
} from "@/lib/detector-coverage-boundary";
import { publicPageMetadata } from "@/lib/seo-metadata";
import { sitePagesBasePath } from "@/lib/site-url";
import { trackerCatalogMetadata, trackerCatalogRecords } from "@/lib/tracker-catalog";
import { COVERAGE_BOUNDARY_V3_DIFFERENCES } from "@/lib/v3/coverage-boundary-differences";
import { getCatalogDirectoryV3 } from "@/lib/v3/dev-mode";
import { CatalogExplorerV3 } from "@/app/_components/v3/CatalogExplorerV3";
import { CatalogSearch } from "./catalog-search";
import styles from "./catalog.module.css";
import { SiteChrome } from "../_components/site-chrome";
import "@/app/_design/fonts.css";
import "@/app/_design/tokens.css";
import "@/app/_design/base.css";
import "@/app/_design/components.css";

export const dynamic = "force-static";

export const metadata = publicPageMetadata({
  title: "Known-service catalog and detector validation",
  description:
    "Review the maintainer-assigned service-domain labels, source-pinned detector fixtures, and current detector-calibration evidence boundary used by Site Behavior Lab.",
  path: "/catalog/"
});

const SOURCE_REPOSITORY = "https://github.com/iAnonymous3000/site-behavior-lab";
const DECLARED_BUILD_COMMIT = process.env.NEXT_PUBLIC_SITE_BEHAVIOR_LAB_BUILD_COMMIT?.trim().toLowerCase();
const BUILD_COMMIT = DECLARED_BUILD_COMMIT && /^[0-9a-f]{40}$/.test(DECLARED_BUILD_COMMIT)
  ? DECLARED_BUILD_COMMIT
  : undefined;

export default function CatalogPage() {
  const records = trackerCatalogRecords().map(({ domain, entity, category, provenance }) => {
    const { reviewer, reviewedAt, entityReferences } = provenance;
    return { domain, entity, category, provenance: { reviewer, reviewedAt, entityReferences } };
  });
  const validationRows = detectorValidationRows();
  const catalogSource = githubSourceUrlAtBuildCommit(SOURCE_REPOSITORY, "lib/v3/entity-catalog.ts", BUILD_COMMIT);
  const catalogNotes = githubSourceUrlAtBuildCommit(SOURCE_REPOSITORY, "docs/v3-service-labels.md", BUILD_COMMIT);
  const realChromiumCases = validationRows.reduce((sum, row) => sum + row.realChromiumCases, 0);
  const calibration = committedDetectorCalibrationReadiness();
  const globalCatalog = getCatalogDirectoryV3();

  return (
    <SiteChrome activePath="/catalog/" shellClassName="da">
      <div className={styles.page}>
      <header className={styles.header}>
        <p className="eyebrow">Public evidence register</p>
        <h1>Known-service catalog and validation fixtures</h1>
        <p>
          Live scans use the v3 catalog below. The most specific matching host suffix supplies a service
          label. A label alone cannot establish what a request sent, why it ran or who controls the data.
          The v3 entries have no per-domain review record.
        </p>
      </header>

      <div className={styles.summary} role="group" aria-label="Catalog summary">
        <article><strong>{globalCatalog.stats.domains}</strong><span>v3 domain suffixes</span></article>
        <article><strong>{globalCatalog.stats.entities}</strong><span>v3 service labels</span></article>
        <article><strong>{globalCatalog.stats.parentOrgs}</strong><span>v3 organization labels</span></article>
        <article><strong>{detectorValidationMetadata.cases}</strong><span>source-pinned validation cases</span></article>
        <article><strong>{calibration.eligibleCalibrationStudies}</strong><span>eligible calibration studies</span></article>
      </div>

      <CatalogExplorerV3
        embedded
        entries={globalCatalog.entries}
        parentOrgs={globalCatalog.parentOrgs}
        totalDomains={globalCatalog.stats.domains}
      />
      <p className={styles.digest}>
        V3 catalog SHA-256 {globalCatalog.stats.digest}
        {catalogSource && <> · <a href={catalogSource}>Mapping source</a></>}
        {catalogNotes && <> · <a href={catalogNotes}>Changes and sources</a></>}
      </p>
      <p className={styles.note} id="catalog-corrections">
        Older reports retain the labels used at capture. In particular, the previous catalog grouped
        Rakuten with unrelated affiliate services and SpeedCurve with Akamai. Disregard those groupings.
        Shared asset hosts can serve many purposes. The current catalog treats them separately from
        advertising and analytics endpoints.
      </p>

      <section className={styles.section} aria-labelledby="catalog-heading">
        <h2 id="catalog-heading">Historical v1 and v2 catalog</h2>
        <p className={styles.sectionIntro}>
          These {records.length} domain mappings belong to the earlier report formats. Each includes
          a reviewer and review date. Each official link identifies the named entity or product only.
          It is not presented as a citation for every suffix or functional category.
        </p>
        <CatalogSearch records={records} />
        <p className={styles.digest}>
          Catalog {trackerCatalogMetadata.version} · provenance {trackerCatalogMetadata.provenanceVersion} · effective
          digest {trackerCatalogMetadata.digest} · provenance digest {trackerCatalogMetadata.provenanceDigest}
        </p>
      </section>

      <section className={styles.section} aria-labelledby="validation-heading">
        <h2 id="validation-heading">Detector validation fixture coverage</h2>
        <p className={styles.sectionIntro}>
          These tests cover the detectors behind the historical v1 and v2 reports. The v3 scanner
          has a <a href={`${sitePagesBasePath()}/methodology/#validation`}>separate evaluation</a>. Each detector below has
          a positive example, a negative example and a failure or boundary case. {realChromiumCases} selected
          cases run in Chromium. The others test detector logic directly.
        </p>
        <p className={`${styles.note} a-lim`}>
          This is an acceptance-fixture inventory, not a representative labeled web corpus. It does not support a
          precision, recall, accuracy, or “all trackers detected” claim. The limitations shown for each detector remain
          part of the result even when every fixture passes.
        </p>
        <p className={styles.note}>
          <strong>
            Calibration status:{" "}
            {calibration.status === "eligible-studies-recorded"
              ? "eligible labeled studies recorded for this exact release."
              : calibration.status === "committed-studies-ineligible"
                ? "committed studies exist, but none is eligible against this exact release."
                : "external labeled corpus required."}
          </strong>{" "}
          Of {calibration.calibrationStudies} committed calibration {calibration.calibrationStudies === 1 ? "study" : "studies"},{" "}
          {calibration.eligibleCalibrationStudies} qualify for publication with {calibration.labeledCalibrationCases} labeled{" "}
          {calibration.labeledCalibrationCases === 1 ? "case" : "cases"}.
          {calibration.ineligibleStudyLabeledCases > 0 && <>
            {" "}Studies without a publishable rate contain {calibration.ineligibleStudyLabeledCases} labeled{" "}
            {calibration.ineligibleStudyLabeledCases === 1 ? "case" : "cases"}.
          </>}{" "}
          {calibration.evidenceGate}
        </p>
        <p className={styles.note}>
          The published <a href={`${sitePagesBasePath()}${calibration.studySchemaPath}`}>{calibration.studySchema} JSON Schema</a> keeps acceptance
          fixtures outside the calibration denominator. {calibration.releaseIdentityGate}{" "}
          {calibration.labelProvenanceGate}
        </p>

        {/* The register a checker actually needs: which studies exist, what
            each measured, and the exact reason its re-analysis withholds a
            rate. The report page states only that no rate is published; the
            per-reason detail lives here, where someone verifying the claim
            can compare it against the analyzer's own vocabulary. */}
        {calibration.studies.length > 0 && (
          <div className={styles.studyRegister}>
            <h3>Committed calibration studies</h3>
            <ul>
              {calibration.studies.map((study) => (
                <li key={study.studyId}>
                  <p className={styles.studyIdentity}>
                    <code>{study.studyId}</code>
                    <span>{study.detector ?? "unidentified detector"}</span>
                    <span className={styles.studyStatus} data-status={study.status}>{study.status}</span>
                  </p>
                  <p className={styles.studyCases}>
                    {study.completeCases} complete {study.completeCases === 1 ? "case" : "cases"}
                    {study.censoredCases > 0 ? `, ${study.censoredCases} censored` : ""}
                  </p>
                  {!study.ratePublishable && study.ineligibilityReasons.length === 0 && (
                    <p className={styles.studyWhy}>
                      {study.status === "invalid" ? "The study record failed validation." :
                        study.status === "descriptive-only" ? "These results describe only the recorded cases." :
                          "The estimate does not meet the detector’s publication requirements."}
                    </p>
                  )}
                  {study.ineligibilityReasons.length > 0 && (
                    <>
                      <p className={styles.studyWhy}>
                        No rate is published because {calibrationIneligibilitySummary(study.ineligibilityReasons)}.
                      </p>
                      <details className={styles.studyReasons}>
                        <summary>Analyzer reasons ({study.ineligibilityReasons.length})</summary>
                        <ul>
                          {study.ineligibilityReasons.map((reason) => (
                            <li key={reason}><code>{reason}</code></li>
                          ))}
                        </ul>
                      </details>
                    </>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className={styles.validationGrid}>
          {validationRows.map((row) => (
            <article className={styles.validationCard} key={row.detector}>
              <h3>{row.label}</h3>
              <p className={styles.version}>{row.detector} · {row.version}</p>
              <p className={styles.caseCounts}>
                <span>{row.positiveCases} positive</span>
                <span>{row.negativeCases} negative</span>
                <span>{row.adversarialCases} adversarial/boundary</span>
                <span>{row.realChromiumCases} real Chromium</span>
              </p>
              <p className={styles.limitations}>{row.limitations}</p>
              <details>
                <summary>Inspect source-pinned cases</summary>
                <ul className={styles.fixtureList}>
                  {row.fixtures.map((fixture) => (
                    <li key={`${fixture.file}:${fixture.testName}`}>
                      <strong>{fixture.kind}</strong> · {fixture.environment === "real-chromium" ? "real Chromium" : "unit"}
                      <br />{fixture.verifies}
                      {githubSourceUrlAtBuildCommit(SOURCE_REPOSITORY, fixture.file, BUILD_COMMIT) ? (
                        <a href={githubSourceUrlAtBuildCommit(SOURCE_REPOSITORY, fixture.file, BUILD_COMMIT) ?? undefined}>
                          {fixture.testName}
                        </a>
                      ) : (
                        <span>{fixture.testName} (exact source link unavailable in this local build)</span>
                      )}
                    </li>
                  ))}
                </ul>
              </details>
            </article>
          ))}
        </div>
        <p className={styles.digest}>
          Matrix {detectorValidationMetadata.version} · registry {detectorValidationMetadata.registryVersion} · digest {detectorValidationMetadata.digest}
          {BUILD_COMMIT && <> · build <code>{BUILD_COMMIT}</code></>}
        </p>
      </section>

      <section className={styles.section} id="coverage-boundary">
        <h2>What the scanner does not measure</h2>
        <p className={styles.sectionIntro}>
          Coverage is only a meaningful claim if its edges are stated. These are the privacy-relevant
          things a report never rules out, so a quiet report is not read as an all-clear. The list is
          grouped by why each one is absent, because a surface we have not built is a different fact
          from one we decline to build and from one no page visit can see.
        </p>
        <p className={styles.note}>
          This list was written for the v1 and v2 scanner, which produced the historical reports under{" "}
          <code>/reports/</code>, and each of those reports summarizes it. New scans run the v3 scanner, which
          differs on {COVERAGE_BOUNDARY_V3_DIFFERENCES.length} of these entries. Those are listed first, each with
          what a v3 report records instead, and the entry each one corrects is marked below.
        </p>
        <p className={styles.note}>
          {coverageBoundaryMetadata.checkedClaims} of these {coverageBoundaryMetadata.entries} entries are
          enforced against the v1 and v2 scanner source by a test: if that surface is ever instrumented, the
          build fails until this page is corrected. A second test fails the build if an API that one of those entries
          names, and that has no v3 note, appears in the v3 scanner source under <code>lib/v3/</code>. The rest rely on review of the
          v1 and v2 scanner, and are marked accordingly.
        </p>

        <div className={styles.boundaryGroup}>
          <h3>Where a v3 report differs</h3>
          <p className={styles.limitations}>
            Each note cites lines of the v3 scanner that make it true, and a test fails the build if a cited
            line disappears.
          </p>
          <div className={styles.validationGrid}>
            {COVERAGE_BOUNDARY_V3_DIFFERENCES.map((difference) => {
              const entry = COVERAGE_BOUNDARY_ENTRIES.find((candidate) => candidate.id === difference.entryId);
              if (!entry) return null;
              return (
                <article className={styles.validationCard} id={`v3-${entry.id}`} key={entry.id}>
                  <h4>{entry.label}</h4>
                  <p className={styles.caseCounts}>
                    <span>v3 reports · cited lines checked by test</span>
                  </p>
                  <p className={styles.limitations}>{difference.note}</p>
                </article>
              );
            })}
          </div>
        </div>

        {(["not-instrumented", "declined", "unobservable"] as const).map((reason) => {
          const group = COVERAGE_BOUNDARY_ENTRIES.filter((entry) => entry.reason === reason);
          if (group.length === 0) return null;
          const copy = COVERAGE_BOUNDARY_REASON_COPY[reason];
          return (
            <div className={styles.boundaryGroup} key={reason}>
              <h3>{copy.label}</h3>
              <p className={styles.limitations}>{copy.meaning}</p>
              <div className={styles.validationGrid}>
                {group.map((entry) => {
                  const differsInV3 = COVERAGE_BOUNDARY_V3_DIFFERENCES.some(
                    (difference) => difference.entryId === entry.id
                  );
                  return (
                    <article className={styles.validationCard} id={entry.id} key={entry.id}>
                      <h4>{entry.label}</h4>
                      <p className={styles.caseCounts}>
                        <span>
                          {differsInV3 && "v1 and v2 reports only · "}
                          {entry.absentIdentifiers && entry.absentIdentifiers.length > 0
                            ? "enforced by test"
                            : "reviewed, not test-enforced"}
                        </span>
                      </p>
                      <p className={styles.limitations}>{entry.explanation}</p>
                      {differsInV3 && (
                        <p className={styles.limitations}>
                          This describes v1 and v2 reports. <a href={`#v3-${entry.id}`}>What a v3 report records</a>.
                        </p>
                      )}
                    </article>
                  );
                })}
              </div>
            </div>
          );
        })}

        <p className={styles.digest}>Boundary {coverageBoundaryMetadata.version}</p>
      </section>
      </div>
    </SiteChrome>
  );
}
