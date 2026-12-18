import { prisma } from "../lib/prisma.js";
import { FIELD_OF_STUDY_FIELD } from "../assess/awardDetails.js";
import { assessConfig } from "../assess/config.js";
import type { QualificationInfo } from "../assess/qualificationCheck.js";
import type { AssessmentResult, QualificationType } from "../assess/schemas.js";
import { manualReviewReason, routingForSelectedOccupation } from "../assess/workflowRouting.js";
import { historicalStatsForAnzsco } from "./historical.js";
import { academicRubricFor, riskComponentSplits } from "./componentSplit.js";
import { withSimilarCases } from "./similarCases.js";
import { buildPrecedentCheck, emptyPrecedentCheck } from "./precedent.js";
import {
  COMPETENCE_CONFLICT_PREFIX,
  judgeRiskWithLlm,
  withCompetence,
} from "./analyzeRisk.js";
import { computeRiskScores, withCurrentScoring } from "./scoreRisk.js";
import type { Competence, RiskAssessmentResult } from "./schemas.js";

const QUAL_PRIORITY = [
  "bachelor",
  "master",
  "diploma",
  "advanced_diploma",
  "phd",
] as const;

type StoredAssessment = AssessmentResult & {
  risk?: RiskAssessmentResult;
};

function findCandidate(
  assessment: AssessmentResult,
  anzscoCode: string,
  title?: string,
) {
  const code = anzscoCode.replace(/\s+/g, "");
  const matches = assessment.candidates?.filter(
    (c) => c.anzscoCode.replace(/\s+/g, "") === code,
  );
  const fromList = title
    ? matches?.find((c) => c.title === title) ??
      (matches?.length === 1 ? matches[0] : undefined)
    : matches?.[0];
  if (fromList) return fromList;
  if (
    assessment.anzscoCode &&
    assessment.anzscoCode.replace(/\s+/g, "") === code &&
    (!title || assessment.title === title)
  ) {
    return {
      anzscoCode: assessment.anzscoCode,
      title: assessment.title ?? "Occupation",
      foundationalPct: assessment.foundationalPct,
      corePct: assessment.corePct,
      foundationalMatched: assessment.foundationalMatched,
      coreMatched: assessment.coreMatched,
      determination: assessment.determination,
      tier1Outcome: assessment.tier1Outcome,
      tier2Outcome: assessment.tier2Outcome,
      tier3GateMet: assessment.tier3GateMet,
      bandDetermination: assessment.bandDetermination,
      assessmentFlow: assessment.assessmentFlow,
      missingSubjects: assessment.missingSubjects ?? { tier1: [], tier2: [] },
      workExperienceBoost: assessment.workExperienceBoost,
      workExperienceAnalysis: null,
      confidenceScore: assessment.confidenceScore ?? 0,
    };
  }
  return null;
}

async function persistRisk(
  caseId: string,
  updatedAt: Date,
  assessmentJson: StoredAssessment,
  risk: RiskAssessmentResult,
): Promise<void> {
  const next: StoredAssessment = { ...assessmentJson, risk };
  const saved = await prisma.assessment.updateMany({
    where: { caseId, updatedAt },
    data: { resultJson: next as object },
  });
  if (!saved.count) throw new Error("The assessment changed while risk was running. Reload the case.");
}

const QUAL_LEVELS: readonly QualificationType[] = [
  "bachelor",
  "master",
  "diploma",
  "advanced_diploma",
  "associate_degree",
  "unknown",
];

function qualificationLevel(raw: string): QualificationType {
  return (QUAL_LEVELS as readonly string[]).includes(raw) ? (raw as QualificationType) : "unknown";
}

/** Qualifications for the selected-occupation routing check (Master's field included). */
export function riskQualificationInfos(
  qualifications: readonly { degreeLevel: unknown; degreeTitle: string | null; institution: string | null }[],
  fieldSources: readonly { field: string; degreeLevel?: unknown; finalValue?: string | null }[],
): QualificationInfo[] {
  return qualifications.map((q) => {
    const raw = String(q.degreeLevel);
    const field = fieldSources.find(
      (s) => s.field === FIELD_OF_STUDY_FIELD && String(s.degreeLevel ?? "") === raw,
    );
    return {
      level: qualificationLevel(raw),
      rawLevel: raw,
      title: q.degreeTitle,
      institution: q.institution,
      fieldOfStudy: field?.finalValue?.trim() || null,
    };
  });
}

/**
 * Why risk cannot run for this assessment (null when it can).
 * `workflowRouting` must already be the routing for the occupation being scored,
 * not the recommended occupation's saved flag.
 */
export function riskGateBlockReason(
  assessment: Pick<AssessmentResult, "gate1" | "workflowRouting">,
): string | null {
  const reviewReason = manualReviewReason(assessment);
  if (reviewReason) return reviewReason;
  if (assessment.workflowRouting && !assessment.workflowRouting.allowRisk) {
    return (
      assessment.workflowRouting.message ||
      "Risk analysis is not available: this case needs manual intervention."
    );
  }
  const gate = assessment.gate1;
  return gate?.result === "not_eligible"
    ? "Risk analysis is not available: the assessment Gate 1 result is not eligible."
    : null;
}

/**
 * Compute Step 5 risk for a chosen ANZSCO: weighted overall academic alignment
 * score (fundamental / core / historical, see riskBands.config.ts) mapped to
 * the risk category. Work experience is a note only.
 */
export async function runRiskAssessment(
  caseId: string,
  opts: { anzscoCode: string; title?: string },
): Promise<RiskAssessmentResult> {
  const deadlineMs = Date.now() + Math.min(assessConfig.timeoutMs, 90_000);

  const caseRow = await prisma.case.findUnique({
    where: { id: caseId },
    include: { assessment: true, qualifications: true, fieldSources: true },
  });
  if (!caseRow?.assessment?.resultJson) {
    throw new Error("Run ANZSCO assessment before risk analysis.");
  }

  const assessment = caseRow.assessment.resultJson as unknown as StoredAssessment;
  const existingBlock = riskGateBlockReason(assessment);
  if (existingBlock) throw new Error(existingBlock);
  const candidate = findCandidate(assessment, opts.anzscoCode, opts.title);
  if (!candidate) {
    throw new Error(
      `ANZSCO ${opts.anzscoCode} was not found in the assessment candidates.`,
    );
  }
  const selectedRouting = routingForSelectedOccupation({
    anzscoCode: opts.anzscoCode,
    confidenceScore: candidate.confidenceScore ?? 0,
    gate: assessment.gate1,
    qualifications: riskQualificationInfos(caseRow.qualifications, caseRow.fieldSources),
  });
  const blocked = riskGateBlockReason({
    gate1: assessment.gate1,
    workflowRouting: selectedRouting,
  });
  if (blocked) throw new Error(blocked);

  const title = opts.title?.trim() || candidate.title;

  const quals = [...(caseRow.qualifications ?? [])].sort((a, b) => {
    const ia = QUAL_PRIORITY.indexOf(
      a.degreeLevel as (typeof QUAL_PRIORITY)[number],
    );
    const ib = QUAL_PRIORITY.indexOf(
      b.degreeLevel as (typeof QUAL_PRIORITY)[number],
    );
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });
  const primaryQual = quals[0] ?? null;
  const historical = withSimilarCases(historicalStatsForAnzsco(opts.anzscoCode), opts.anzscoCode, {
    degreeTitle: primaryQual?.degreeTitle ?? null,
    university: primaryQual?.institution ?? null,
    country: primaryQual?.country ?? null,
  });
  const precedent = buildPrecedentCheck({
    anzscoCode: candidate.anzscoCode,
    occupationTitle: title,
    degreeTitle: primaryQual?.degreeTitle ?? null,
    university: primaryQual?.institution ?? null,
    country: primaryQual?.country ?? null,
  });

  const workExperienceBoost = Boolean(
    candidate.workExperienceBoost ??
      candidate.workExperienceAnalysis?.related ??
      assessment.workExperienceBoost,
  );
  const missingCore = candidate.missingSubjects?.tier2 ?? [];
  const academic = (candidate.assessmentFlow ?? "academic") === "academic" && !("vocational" in candidate && candidate.vocational);
  const splits = academic
    ? riskComponentSplits({
        rubric: academicRubricFor(candidate.anzscoCode, candidate.title),
        matches: ("matches" in candidate ? candidate.matches : assessment.matches) ?? [],
        fundamental: { pct: candidate.foundationalPct, matched: candidate.foundationalMatched },
        core: { pct: candidate.corePct, matched: candidate.coreMatched },
      })
    : null;

  const scored = computeRiskScores({
    anzscoCode: candidate.anzscoCode,
    title,
    fundamentalPct: candidate.foundationalPct,
    corePct: candidate.corePct,
    historical,
    precedent,
    workExperienceBoost,
    missingCore,
    assessmentFlow: candidate.assessmentFlow,
    vocational: "vocational" in candidate ? candidate.vocational : null,
    splits,
  });

  const llm = await judgeRiskWithLlm(scored, { deadlineMs });
  const result: RiskAssessmentResult = withCompetence(scored, llm);

  await persistRisk(caseId, caseRow.assessment.updatedAt, assessment, result);

  if (title) {
    await prisma.case.update({
      where: { id: caseId },
      data: { targetOccupation: `${title} (${candidate.anzscoCode})` },
    });
  }

  return result;
}

export async function getStoredRisk(
  caseId: string,
): Promise<RiskAssessmentResult | null> {
  const row = await prisma.assessment.findUnique({ where: { caseId } });
  if (!row?.resultJson) return null;
  const json = row.resultJson as unknown as StoredAssessment;
  if (!json.risk || manualReviewReason(json)) return null;
  return withCurrentScoring({
    ...json.risk,
    precedent: json.risk.precedent ?? emptyPrecedentCheck(),
  });
}

export async function patchRiskCompetence(
  caseId: string,
  competence: Competence,
): Promise<RiskAssessmentResult> {
  const row = await prisma.assessment.findUnique({ where: { caseId } });
  if (!row?.resultJson) {
    throw new Error("No assessment found.");
  }
  const assessment = row.resultJson as unknown as StoredAssessment;
  const blocked = riskGateBlockReason(assessment);
  if (blocked) throw new Error(blocked);
  if (!assessment.risk) {
    throw new Error("No risk result yet. Run risk analysis first.");
  }
  const next: RiskAssessmentResult = {
    ...assessment.risk,
    precedent: assessment.risk.precedent ?? emptyPrecedentCheck(),
    competence,
    competenceSource: "manual",
    // The assessor has reviewed: drop the AI conflict note.
    competenceConflict: false,
    riskNotes: (assessment.risk.riskNotes ?? []).filter(
      (n) => !n.startsWith(COMPETENCE_CONFLICT_PREFIX),
    ),
  };
  await persistRisk(caseId, row.updatedAt, assessment, next);
  return withCurrentScoring(next);
}
