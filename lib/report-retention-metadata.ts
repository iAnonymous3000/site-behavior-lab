import { isCanonicalTimestamp } from "./canonical-timestamp";

export type ReportRetentionMetadata = {
  createdAt: string;
  expiresAt: string;
};

export function isReportRetentionMetadata(value: unknown): value is ReportRetentionMetadata {
  if (!value || typeof value !== "object") return false;
  const metadata = value as Partial<ReportRetentionMetadata>;
  return (
    Object.keys(value).length === 2 &&
    isCanonicalTimestamp(metadata.createdAt) &&
    isCanonicalTimestamp(metadata.expiresAt) &&
    Date.parse(metadata.expiresAt) > Date.parse(metadata.createdAt)
  );
}

export function retentionEqual(
  left: ReportRetentionMetadata | null,
  right: ReportRetentionMetadata
): left is ReportRetentionMetadata {
  return left?.createdAt === right.createdAt && left.expiresAt === right.expiresAt;
}
