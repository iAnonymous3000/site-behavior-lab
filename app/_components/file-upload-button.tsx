"use client";

import { Upload } from "lucide-react";
import type { ReactNode } from "react";
import {
  pageGraphUploadSelection,
  type PageGraphUploadSelection
} from "@/lib/pagegraph-upload-selection";
import { assertClientFileReadable } from "@/lib/client-file-policy";
import {
  BROWSER_PUBLIC_REPORT_JSON_MAX_BYTES,
  BROWSER_V3_SCAN_RESPONSE_MAX_BYTES
} from "@/lib/report-resource-limits";

export { pageGraphUploadSelection } from "@/lib/pagegraph-upload-selection";
export type { PageGraphUploadSelection } from "@/lib/pagegraph-upload-selection";

// Keep v1/v2 report uploads at the same 8 MiB decompressed ceiling as fetched
// v1/v2 reports, and allow multi-arm v3 JSON files up to the browser v3 ceiling
// (32 MiB) where the reader validates schemaVersion === 3 after bounded strict parse.
export const MAX_UPLOAD_BYTES = BROWSER_PUBLIC_REPORT_JSON_MAX_BYTES;
export const MAX_V3_REPORT_UPLOAD_BYTES = BROWSER_V3_SCAN_RESPONSE_MAX_BYTES;

// Shared file-picker button. Resets the input after each pick so re-selecting
// the same file fires onChange again; an optional onError surfaces a rejected
// selection (callers that handle their own errors omit it).
export function FileUploadButton({
  accept,
  maxBytes = MAX_UPLOAD_BYTES,
  onSelect,
  onError,
  children
}: {
  accept: string;
  maxBytes?: number;
  onSelect: (file: File | null) => Promise<void>;
  onError?: (message: string) => void;
  children: ReactNode;
}) {
  return (
    <label className="secondary-button file-button">
      <Upload size={17} aria-hidden="true" />
      {children}
      <input
        type="file"
        accept={accept}
        onChange={(event) => {
          const input = event.currentTarget;
          const file = input.files?.[0] ?? null;
          const handled = Promise.resolve()
            .then(() => {
              if (file) {
                assertClientFileReadable(file, {
                  label: "That report file",
                  maxBytes
                });
              }
            })
            .then(() => onSelect(file));
          // Always catch: the size rejection is minted here (it never reaches
          // onSelect), so without this a caller that handles its own onSelect
          // errors would still leak an unhandled rejection.
          const surfaced = handled.catch((error) => {
            const message = error instanceof Error ? error.message : "Report JSON could not be opened.";
            if (onError) onError(message);
            else console.error(message);
          });
          void surfaced.finally(() => {
            input.value = "";
          });
        }}
      />
    </label>
  );
}

export function ReportUploadButton({
  onUploadReport,
  onError,
  children
}: {
  onUploadReport: (file: File | null) => Promise<void>;
  onError?: (message: string) => void;
  children: ReactNode;
}) {
  return (
    <FileUploadButton
      accept="application/json,.json"
      maxBytes={MAX_V3_REPORT_UPLOAD_BYTES}
      onSelect={onUploadReport}
      onError={onError}
    >
      {children}
    </FileUploadButton>
  );
}

/**
 * Revision-2 PageGraph picker. Both the GraphML and its exact digest-bound
 * `.meta.json` sidecar are mandatory; selecting an arbitrary GraphML alone
 * can no longer mint guessed capture conditions.
 */
export function PageGraphR2UploadButton({
  onUploadPair,
  onError,
  children
}: {
  onUploadPair: (selection: PageGraphUploadSelection) => Promise<void>;
  onError?: (message: string) => void;
  children: ReactNode;
}) {
  return (
    <label className="secondary-button file-button">
      <Upload size={17} aria-hidden="true" />
      {children}
      <input
        type="file"
        multiple
        accept=".graphml,.xml,.meta.json,application/xml,text/xml,application/json"
        onChange={(event) => {
          const input = event.currentTarget;
          const surfaced = Promise.resolve()
            .then(() => pageGraphUploadSelection(Array.from(input.files ?? [])))
            .then(onUploadPair)
            .catch((error) => {
              const message = error instanceof Error ? error.message : "PageGraph capture files could not be opened.";
              if (onError) onError(message);
              else console.error(message);
            });
          void surfaced.finally(() => {
            input.value = "";
          });
        }}
      />
    </label>
  );
}
