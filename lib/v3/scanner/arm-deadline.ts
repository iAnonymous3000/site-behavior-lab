/**
 * The default deadline for one v3 arm (one browser visit), written once.
 *
 * The orchestrator and standalone arm runner share this default. If the
 * whole scan expires first or at the same time, its abort signal owns the
 * deadline and the arm runner keeps the same bound for lookups.
 */
export const V3_ARM_DEADLINE_MS = 45_000;
