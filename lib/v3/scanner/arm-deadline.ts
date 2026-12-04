/**
 * The default deadline for one v3 arm (one browser visit).
 *
 * The orchestrator (`./index.ts`) reads it and clamps it to what is left of
 * the whole-scan deadline. The arm runner (`./run-arm.ts`) still spells the
 * same value as its own literal fallback; it is meant to import this constant
 * too, so the two cannot drift apart.
 */
export const V3_ARM_DEADLINE_MS = 45_000;
