/**
 * The default deadline for one v3 arm (one browser visit), written once.
 *
 * The orchestrator (`./index.ts`) clamps it to what is left of the whole-scan
 * deadline, and the arm runner (`./run-arm.ts`) falls back to it when called
 * without one. Both read this constant, so the two can never disagree.
 */
export const V3_ARM_DEADLINE_MS = 45_000;
