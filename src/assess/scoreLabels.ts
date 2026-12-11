import { assessConfig } from "./config.js";
import type { ScoreResult } from "./score.js";
import type { ConfidenceLevel, Determination } from "./schemas.js";

/**
 * Single threshold table for Confidence band + Determination from the FINAL
 * displayed score (after field-mismatch / other score adjustments).
 *
 *   ≥ 78 → High / Verified — no risk
 *   ≥ 52 → Medium / Conditional
 *   ≥ 35 → Low / Not verified
 *   else → (no band) / No match
 */
export const SCORE_LABEL_THRESHOLDS = {
  high: 78,
  medium: 52,
  low: 35,
} as const;

export type ConfidenceBand = ConfidenceLevel; // "high" | "medium" | "low"

/** Rank for monotonic checks (higher = better). */
export function confidenceBandRank(band: ConfidenceBand | null | undefined): number {
  if (band === "high") return 3;
  if (band === "medium") return 2;
  if (band === "low") return 1;
  return 0;
}

export function determinationRank(
  determination: Determination | null | undefined,
): number {
  switch (determination) {
    case "verified_no_risk":
      return 3;
    case "conditional":
      return 2;
    case "not_verified":
      return 1;
    case "no_match":
    default:
      return 0;
  }
}

/** Confidence band from final displayed score %. */
export function confidenceBand(scorePct: number): ConfidenceBand | null {
  if (!Number.isFinite(scorePct)) return null;
  if (scorePct >= SCORE_LABEL_THRESHOLDS.high) return "high";
  if (scorePct >= SCORE_LABEL_THRESHOLDS.medium) return "medium";
  if (scorePct >= SCORE_LABEL_THRESHOLDS.low) return "low";
  return null;
}

/**
 * Determination from final displayed score %.
 * Same cut-points as {@link confidenceBand}.
 */
export function determinationFor(scorePct: number): Determination {
  if (!Number.isFinite(scorePct)) return "no_match";
  if (scorePct >= SCORE_LABEL_THRESHOLDS.high) return "verified_no_risk";
  if (scorePct >= SCORE_LABEL_THRESHOLDS.medium) return "conditional";
  if (scorePct >= SCORE_LABEL_THRESHOLDS.low) return "not_verified";
  return "no_match";
}

/** Worse of two determinations (for downgrade-only overlays). */
export function worseDetermination(a: Determination, b: Determination): Determination {
  return determinationRank(a) <= determinationRank(b) ? a : b;
}

export type ScoreLabelResult = {
  confidence: ConfidenceLevel | null;
  determination: Determination;
  bandDetermination: Determination;
  recommended: boolean;
  /** Non-score downgrades only (never upgrades). */
  determinationDowngradeReasons: string[];
};

/**
 * Labels from the final card score, then optional downgrade-only overlays
 * (capstone gate, qualification cap). Never upgrades above the score band.
 */
export function labelsFromFinalScore(
  scorePct: number,
  opts?: {
    /** Capstone applies and was not met → may only downgrade verified → conditional. */
    capstoneMissing?: boolean;
    /** Qualification check capped verification → may only downgrade verified → conditional. */
    qualificationCapped?: boolean;
  },
): ScoreLabelResult {
  let determination = determinationFor(scorePct);
  const reasons: string[] = [];

  if (opts?.capstoneMissing && determination === "verified_no_risk") {
    determination = "conditional";
    reasons.push("Capstone (Tier 3) gate not met");
  }
  if (opts?.qualificationCapped && determination === "verified_no_risk") {
    determination = worseDetermination(determination, "conditional");
    if (!reasons.includes("Qualification check capped verification")) {
      reasons.push("Qualification check capped verification");
    }
  }
  // qualificationCapped when already conditional from score: still note if flag set?
  if (opts?.qualificationCapped && determination === "conditional" && !reasons.length) {
    // Score already conditional — no further downgrade; no note required.
  }

  const recommended = (assessConfig.recommendOn as readonly string[]).includes(
    determination,
  );
  const confidence = confidenceBand(scorePct);

  return {
    confidence: recommended ? confidence : null,
    determination: recommended ? determination : "no_match",
    bandDetermination: determination,
    recommended,
    determinationDowngradeReasons: reasons,
  };
}

/** Re-label a ScoreResult from its final confidenceScore (mutates nothing — returns copy). */
export function applyLabelsFromFinalScore(scored: ScoreResult): ScoreResult {
  const labels = labelsFromFinalScore(scored.confidenceScore, {
    capstoneMissing:
      scored.capstoneApplies !== false && scored.tier3GateMet === false,
    qualificationCapped: Boolean(scored.qualificationCapped),
  });
  const notes = [...(scored.qualificationNotes ?? [])];
  for (const reason of labels.determinationDowngradeReasons) {
    if (!notes.includes(reason)) notes.push(reason);
  }
  return {
    ...scored,
    confidence: labels.confidence,
    determination: labels.determination,
    bandDetermination: labels.bandDetermination,
    recommended: labels.recommended,
    qualificationNotes: notes,
    gateDowngraded:
      scored.gateDowngraded ||
      labels.determinationDowngradeReasons.some((r) => /capstone/i.test(r)),
  };
}
