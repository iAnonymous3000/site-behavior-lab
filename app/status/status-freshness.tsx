import { freshnessState } from "@/lib/public-status";

export function StatusFreshness({ timestamp, maxAgeMs, now }: {
  timestamp: string | null;
  maxAgeMs: number;
  now: number | null;
}) {
  const state = now === null ? "unknown" : freshnessState(timestamp, maxAgeMs, now);
  const label = state === "current" ? "Current" : state === "stale" ? "Stale" : "Unknown";
  return <span className={`status-badge state-${state}`}>{label}</span>;
}
