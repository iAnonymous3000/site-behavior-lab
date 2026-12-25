"use client";

import type { Ref } from "react";

export function ScanRecoveryBanner({
  bannerRef,
  error,
  notice,
  address,
  onReview,
  onDismiss
}: {
  bannerRef?: Ref<HTMLElement>;
  error: string | null;
  notice: string | null;
  address?: string;
  onReview?: () => void;
  onDismiss: () => void;
}) {
  if (!error && !notice) return null;

  // Only a failure earns an assertive interruption and the warning styling. Completed
  // actions the visitor asked for (such as cancelling a scan) announce politely.
  const failed = Boolean(error);
  const settled = Boolean(notice) && !failed;

  return (
    <section
      className={failed ? "error-banner" : "error-banner error-banner-progress"}
      ref={bannerRef}
      role={failed ? "alert" : "status"}
      tabIndex={-1}
    >
      <div className="error-banner-copy">
        {address && <p><bdi>{address}</bdi></p>}
        <span>{error ?? notice}</span>
        {(settled || failed) && (
          <div className="scan-recovery-controls">
            <div className="scan-recovery-actions">
              {onReview && (
                <button className="secondary-button" type="button" onClick={onReview}>Review again</button>
              )}
              <button className="ghost-button" type="button" onClick={onDismiss}>
                Dismiss
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
