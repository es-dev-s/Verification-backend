import { prisma } from "../lib/prisma.js";
import { ensureClientNameFromCv } from "../lib/clientName.js";
import { assessConfig } from "./config.js";
import { etTierDetail, type EtTierDetail } from "./etTiers.js";
import {
  assessSpecialisations,
  SPECIALISATION_VERSION,
  specialisationApplies,
  type SpecialisationResult,
} from "./specialisation.js";
import {
  analyzeWorkExperienceForCandidates,
  type OccupationWorkJudgement,
} from "./experienceBoost.js";
import { experienceEligibleFrom, postQualificationSpan } from "./workExperience.js";
import { buildExplanationFallback, writeExplanation } from "./explain.js";
import {
  hashAssessmentInput,
  hashScoringInput,
  normalizeExtractedSubjects,
} from "./extractSubjects.js";
import {
  flattenRubricSubjects,
  listVocationalOccupations,
  loadAllAcademicRubrics,
  loadRubric,
  overseasVariantId,
  rubricFingerprint,
  scoringSubjects,
  type Rubric,
  type VocationalOccupation,
} from "./loadRubric.js";
import {
  matchOptionsForRubric,
  matchSubjects,
  matchSubjectsSync,
} from "./matchSubjects.js";
import {
  checkQualification,
  type QualificationInfo,
} from "./qualificationCheck.js";
import { routeQualifications, type RoutingDecision } from "./route.js";
import { evidenceConfigFingerprint } from "./evidenceConfig.js";
import {
  applyPreciseOwnMatchToEtCard,
  ENGINEERING_TECHNOLOGIST_CODE,
  familyAdjustmentForResult,
  matchedBackfill,
  matchedSlotsMissing,
  normalizeCode,
  type RankedCandidate,
} from "./familyAdjust.js";
import { evaluateGate1, gateIsOpen, openTracks, TRACK_LABELS, trackForAnzsco } from "./gate1.js";
import { businessKeyword } from "./businessDegree.js";
import {
  applyFieldMatchPenalty,
  applyFieldMismatchPenalty,
  etOfferedForQualifications,
  FIELD_MATCH_PENALTY_PP,
  keepAssociateOccupation,
  keepProfessionalEngineer,
  selectDegreeField,
  selectDiplomaField,
  type DegreeFieldSelection,
} from "./degreeField.js";
import { associateFallbackFor } from "./associateFallback.js";
import { isDiplomaLevel } from "./schemas.js";
import {
  manualSelectionFrom,
  NoSavedSubjectsError,
  occupationSelectionHistoryFrom,
  TelecomNeedsIct60220Error,
  type ManualSelection,
} from "./manualOccupation.js";
import { applyWorkflowRouting, previewContinueRouting } from "./workflowRouting.js";
import {
  QUALIFICATION_YEAR_MISSING_NOTE,
  completionYearOf,
  scoringQualification,
} from "./qualificationYear.js";
import { blendSparseHistory, historicalStatsForAnzsco } from "../risk/historical.js";
import { withSimilarCases } from "../risk/similarCases.js";
import { ownSubjectMatchPctForOccupation } from "../risk/scoreRisk.js";
import { applyLabelsFromFinalScore, labelsFromFinalScore } from "./scoreLabels.js";
import { applyTextPeriods, preferFinalYearGate, withTermIndex } from "./qualificationEvidence.js";
import {
  hasLateralState,
  lateralEntryConfirmed,
  lateralEntryDecided,
  lateralStateOf,
  priorStudyDocumentIds,
  priorStudyMatches,
  priorStudyRowsFor,
  sameFieldDiplomaLateral,
  type LateralEntryState,
} from "./lateralEntry.js";
import { recordLateralDecision } from "./lateralEntryStore.js";
import {
  applyDocumentLevels,
  documentLevelResolver,
  gateOverridesOf,
  lateralEntryForCase,
  qualificationInfosFor,
  readSavedSubjectHash,
  partialFromSaved,
  TRANSCRIPT_EXTRACTION_FIELD,
  resolveSubjects,
  syncResultCardQualifications,
  rowFromDb,
  subjectHashOf,
  usableTranscripts,
} from "./transcriptData.js";

// Moved to transcriptData.ts (Transcript data step); re-exported for callers and tests.
export { applyDocumentLevels, chooseSubjectsAfterExtraction } from "./transcriptData.js";
import type {
  AnzscoCandidate,
  AssociateFallback,
  AssessorSelected,
  DraftspersonPath,
  VocationalAssessmentDetail,
  AssessmentResult,
  ExtractedSubjectRow,
  ExtractionReport,
  FinalProjectEvidence,
  Gate1Decision,
  Gate1Result,
  Gate1TrackId,
  QualificationEvidence,
  MissingSubjectsByTier,
  QualificationType,
  SubjectMatch,
  TranscriptSourceInfo,
  WorkExperienceCandidateAnalysis,
} from "./schemas.js";
import {
  scoreAssessment,
  type QualificationCheckResult,
  type ScoreResult,
} from "./score.js";
import {
  hasIct60220,
  isTelecomAnzsco,
  scoreTelecomGroup,
  type TelecomSuggestionStatus,
} from "./telecomGroup.js";
import { hasUnitCodes, scoreVocational, type VocationalScore } from "./vocational.js";
import { qualificationOrigin, type OriginDecision } from "./origin.js";

export type AssessCaseOpts = {
  /** Force re-extract even if hash matches. */
  force?: boolean;
  /** Skip LLM (tests / offline). Requires pre-persisted subjects or injected rows. */
  useLlm?: boolean;
  /** Inject extracted subjects (skips LLM extract). */
  injectedSubjects?: ExtractedSubjectRow[];
  /**
   * Score only this occupation id or ANZSCO (tests / targeted re-run).
   * Default: score all academic occupations and return top candidates.
   */
  occupationId?: string;
  /**
   * Assessment-step run: score the saved subjects only, never extract with
   * the LLM (re-reading transcripts is the Transcript data step's job).
   * Throws NoSavedSubjectsError when the case has no saved subjects.
   */
  subjectsOnly?: boolean;
  /** Re-score even when the cached result matches (no re-extraction). */
  rescore?: boolean;
  /** Verify details: "Send to manual review" when programme duration is unknown. */
  durationManualReview?: boolean;
};

/** Which transcript rows were scored for an occupation. */
type PoolKind = "bachelor" | "master" | "combined" | "diploma";

export type ScoredOccupation = {
  rubric: Rubric;
  scored: ScoreResult;
  matches: SubjectMatch[];
  unmatched: ExtractedSubjectRow[];
  qualificationsUsed: QualificationType[];
  mastersFallbackUsed: boolean;
  poolKind: PoolKind;
  /** Step 1 qualification check for the winning pool (reused when re-scoring). */
  qualificationCheck: QualificationCheckResult;
  /** Rows of the winning pool (reused by the optional LLM refine). */
  poolRows: ExtractedSubjectRow[];
  workExperienceBoost: boolean;
  /** Academic-only score before work boost (for UI before→after %). */
  confidenceScoreBefore: number;
  workExperienceAnalysis: WorkExperienceCandidateAnalysis | null;
  /** Gate 1 track this occupation was scored under. */
  track?: Gate1TrackId;
  /** Priority of that track (1 = assess first); undefined for targeted runs. */
  trackPriority?: number;
  /** Degree-field occupation match; used only to break displayed-score ties. */
  degreeTitleMatch?: boolean;
  /** Unit-code detail (vocational occupations only). */
  vocational?: VocationalAssessmentDetail | null;
  /** Re-score a vocational occupation (work-experience boost on / off). */
  rescoreVocational?: (workExperienceBoost: boolean) => VocationalScore;
  /** Gate project picked for this occupation (final year preferred). */
  finalProject?: FinalProjectEvidence | null;
  /** Professional Engineer / Technologist tracks never score diploma-level rows. */
  excludeDiplomaRows?: boolean;
  /** Earlier-study rows (lateral entry Route 3) added as Foundational matches. */
  priorStudyRows?: ExtractedSubjectRow[];
  /**
   * Telecommunications group rank. Lower sorts first. Equal values stay
   * joint: nothing after this key (confidence, title) is allowed to split them.
   */
  telecomOrder?: number;
  /** Card label for the telecommunications group (Recommended / Eligible / Rejected / Review). */
  suggestionStatus?: TelecomSuggestionStatus;
  /** Keep the telecommunications score when a work-experience judgement is applied. */
  lockScore?: boolean;
  /** 312211 / 312311: draftsperson path scored (AU unit codes / overseas subjects / both). */
  draftspersonPath?: DraftspersonPath | null;
};

/** Inputs shared by every occupation scored for one case. */
export type ScoringContext = {
  workExperienceBoost: boolean;
  /** Case qualifications (level + title [+ transcript texts]) for routing and Step 1. */
  qualifications?: QualificationInfo[];
  /** Raw transcript texts (unit-code scan for vocational occupations). */
  transcriptTexts?: string[];
  /** Score only this occupation id or ANZSCO (tests / Check panel; bypasses the Gate 1 track filter). */
  occupationId?: string;
  /**
   * Score every PE / ET / Associate occupation (degree-field filters still apply).
   * Used when Gate 1 is manual_review and the assessor unlocks scoring — selection
   * must not change which occupations get a % or what that % is.
   */
  scoreAllTracks?: boolean;
  /** Step 2 checkbox: assessor confirmed an engineering-titled degree. */
  engineeringTitledDegree?: boolean | null;
  /** Lateral-entry check decided (Route 2 / 3): Gate 1 skips its bridging / credit flags. */
  lateralEntryDecided?: boolean;
  /** Lateral entry confirmed (Route 3): Gate 1 opens a 2 to under 3-year bachelor. */
  lateralEntryConfirmed?: boolean;
  /** Lateral entry Route 3: earlier-study rows (degree path only, Foundational only). */
  priorStudyRows?: ExtractedSubjectRow[];
  /** Continue with this ANZSCO after a check (highlight only; scores stay full-list). */
  userSelectedContinue?: boolean;
  /** Verify details: send an unreadable programme duration to manual review. */
  durationManualReview?: boolean;
};

/**
 * Full assessment pipeline: extract subjects once, score against every
 * academic ANZSCO rubric, return the best match + top-N candidates.
 */
export async function assessCase(
  caseId: string,
  opts?: AssessCaseOpts,
): Promise<AssessmentResult> {
  const deadlineMs = Date.now() + assessConfig.timeoutMs;
  const useLlm = opts?.useLlm !== false;

  const caseRow = await prisma.case.findUnique({
    where: { id: caseId },
    include: {
      // Deterministic order: results must not depend on DB row order.
      documents: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
      experienceRows: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }] },
      qualifications: { orderBy: [{ degreeLevel: "asc" }, { id: "asc" }] },
      assessment: true,
      extractedSubjects: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }] },
      // Award level, field of study and Transcript data overrides (gate inputs).
      fieldSources: true,
    },
  });
  if (!caseRow) throw new Error("Case not found");

  await syncResultCardQualifications(caseId, caseRow.documents, caseRow.qualifications);

  // Earlier-study transcripts (lateral entry) are never the bachelor's own subjects.
  const priorStudyDocumentSet = priorStudyDocumentIds(caseRow.fieldSources);
  const transcripts = usableTranscripts(caseRow.documents, priorStudyDocumentSet);
  const lateralState = lateralStateOf(caseRow.fieldSources);
  // Latest finished CV wins (a re-upload replaces the older one).
  const cvDoc = [...caseRow.documents]
    .reverse()
    .find((d) => d.type === "CV" && d.status === "DONE");
  const cvText = cvDoc?.text ?? null;
  // Clients page name only from CV/transcript text (no LLM, not part of any hash or the result).
  if (!opts?.injectedSubjects?.length) await ensureClientNameFromCv(caseId);
  // Year / semester filled from the transcript's headings where the read gave none.
  const persistedRows = applyTextPeriods(caseRow.extractedSubjects.map(rowFromDb), transcripts);
  // Qualification titles by DB level: refine a document's level (associate
  // degree has no DB enum value) and feed the Step 1 qualification check.
  const qualificationRows = caseRow.qualifications.map((q) => ({
    degreeLevel: String(q.degreeLevel),
    degreeTitle: q.degreeTitle ?? null,
    country: q.country ?? null,
    institution: q.institution ?? null,
    completionYear: q.completionYear ?? null,
  }));
  const docLevel = documentLevelResolver(qualificationRows);
  // Includes the assessor values from Upload & details / Transcript data /
  // Verify details (award level, field of study, counted duration, share).
  const qualificationInfos: QualificationInfo[] = qualificationInfosFor(
    qualificationRows,
    transcripts,
    caseRow.fieldSources,
  );
  const gateOverrides = gateOverridesOf(qualificationInfos);
  const now = new Date();
  const experienceFrom = experienceEligibleFrom(
    qualificationInfos,
    caseRow.documents.filter((d) => !priorStudyDocumentSet.has(d.id)),
    now,
  );
  const eligibleExperienceRows = caseRow.experienceRows.filter((row) => postQualificationSpan(row, experienceFrom, now));
  // Assessor-selected occupation (used only when Gate 1 = manual review).
  const manualSelection = manualSelectionFrom(caseRow.fieldSources);
  const transcriptTexts = transcripts.map((t) => t.text ?? "");

  if (
    !transcripts.length &&
    !opts?.injectedSubjects?.length &&
    !caseRow.extractedSubjects.length
  ) {
    return emptyNoMatch(
      "No transcript text available to assess. Upload and extract a transcript first.",
    );
  }

  // Two cache levels:
  //  - subjectHash: what subject extraction depends on (transcripts only), so
  //    editing experience / qualifications re-scores without re-extracting.
  //  - inputHash: everything the final score depends on.
  const subjectHash = subjectHashOf(transcripts);
  const legacyHash = hashAssessmentInput(
    transcripts.map((t) => ({ id: t.id, text: t.text ?? "" })),
    cvText,
  );
  const inputHash = hashScoringInput({
    subjectHash,
    cvText,
    experienceRows: caseRow.experienceRows.map(withoutTimestamps),
    postQualificationExperienceFrom: experienceFrom,
    advancedDiplomaCompetencyGate: 2,
    ...(caseRow.experienceRows.length ? { requirePostQualificationStart: true } : {}),
    ...(eligibleExperienceRows.length ? { engineeringExperienceGuard: 1 } : {}),
    qualifications: caseRow.qualifications.map(withoutTimestamps),
    selectedDegreeLevels: caseRow.selectedDegreeLevels,
    engineeringTitledDegree: caseRow.engineeringTitledDegree,
    // Only when set, so cases without assessor values keep their cache key.
    ...(gateOverrides ? { gateOverrides } : {}),
    // Selection is highlight-only (Issue 5): omit from the score cache key so
    // Continue / assessor pick never forces a rescore or changes %.

    // lateralGate: bumped when the Gate 1 lateral-entry rules change, so saved
    // lateral cases re-score once (other cases keep their cache key).
    ...(hasLateralState(lateralState) ? { lateralEntry: lateralHashOf(lateralState), lateralGate: 3 } : {}),
    // associateGate: bumped for the Diploma gate / 312999 fallback, so saved
    // diploma-level cases re-score once (other cases keep their cache key).
    ...(caseRow.qualifications.some((q) => isDiplomaLevel(q.degreeLevel)) ? { associateGate: 1 } : {}),
    rubric: rubricFingerprint(),
    config: scoringConfigFingerprint(),
    // ET plus degree-title field filter / −15 pp penalty / academic alignment (20 Nov 2026).
    etDegreeField: 2,
    workflowRouting: 2,
    ...(qualificationInfos.some((q) => q.level === "master") && qualificationInfos.some((q) => q.level === "bachelor")
      ? { bachelorMasterGate: 3 } : {}),
    // businessGate: business-degree manual review (29 Nov 2026), then business
    // degrees set aside next to an engineering degree; only cases with a
    // business title re-score once.
    ...(qualificationInfos.some((q) => businessKeyword(q.title, q.fieldOfStudy)) ? { businessGate: 2 } : {}),
  });

  const previous = (caseRow.assessment?.resultJson ?? null) as
    | (AssessmentResult & { extraction?: ExtractionReport })
    | null;
  const previousExtraction = previous?.extraction;

  // Cache hit
  if (
    !opts?.force &&
    !opts?.rescore &&
    !opts?.injectedSubjects &&
    !opts?.occupationId &&
    caseRow.assessment &&
    caseRow.assessment.inputHash === inputHash &&
    previous
  ) {
    const cached = previous;
    if (!cached.extractedSubjects?.length && persistedRows.length) {
      cached.extractedSubjects = persistedRows;
    }
    if (cached.gate1?.advancedDiplomaCredit) return cached;
    const cachedRows = persistedRows.length ? persistedRows : cached.extractedSubjects ?? [];
    const cachedLateral = lateralEntryForCase({
      infos: qualificationInfos,
      rows: cachedRows,
      fieldSources: caseRow.fieldSources,
      documents: caseRow.documents,
    });
    cached.lateralEntry = cachedLateral;
    // Saved results where ET took a top-N slot: fill the matched slot(s) from
    // a deterministic re-score of the saved subjects. The filled card gets the
    // saved work-experience judgement, else a check for that occupation only
    // (AI allowed). Nothing is saved on this read-only load.
    const backfilled = await backfillCachedCandidates(cached, {
      rows: cachedRows,
      lateralEntryDecided: lateralEntryDecided(cachedLateral),
      lateralEntryConfirmed: lateralEntryConfirmed(cachedLateral),
      priorStudyRows: priorStudyRowsFor(cachedLateral, lateralState),
      qualifications: qualificationInfos,
      transcriptTexts,
      engineeringTitledDegree: caseRow.engineeringTitledDegree,
      manualSelection,
      judge:
        useLlm && assessConfig.llmWorkExperience
          ? (occs) =>
              analyzeWorkExperienceForCandidates(
                eligibleExperienceRows,
                occs.map((s) => ({ anzscoCode: s.rubric.anzscoCode, title: s.rubric.title })),
                { useLlm: true, deadlineMs, engineeringField: engineeringExperienceField(cached.gate1, qualificationInfos) },
              )
          : null,
    });
    // Results saved before the family rules: derive them from the saved candidates.
    if ((backfilled || !cached.familyAdjustment) && cached.candidates?.length) {
      cached.familyAdjustment = familyAdjustmentForResult({
        ...cached,
        assessorSelected: undefined,
      });
    }
    // Old caches: re-apply precise ET card score, then sync onto the occupation before any sort.
    if (cached.familyAdjustment?.maybeSuitable) {
      enrichEtOwnSubjectMatchPct(cached, qualificationInfos);
      syncEtFinalScoreToOccupation(cached);
    }
    sortCandidatesByDisplayedScore(cached);
    // Deterministic, so derived on load for results saved before it existed.
    if (cached.specialisation === undefined || (cached.specialisation && cached.specialisation.version !== SPECIALISATION_VERSION)) {
      cached.specialisation = specialisationFor(cached, cachedRows, caseRow, cvText, experienceFrom, qualificationInfos);
    }
    if (cached.gate1?.result !== "not_eligible" || cached.assessorSelected) {
      applyWorkflowRouting(cached, {
        qualifications: qualificationInfos,
        userSelected: manualSelection?.source === "user",
      });
    }
    const history = occupationSelectionHistoryFrom(caseRow.fieldSources);
    if (history.length) cached.occupationSelectionHistory = history;
    return cached;
  }

  // Step 1 — subjects: injected (tests), else the Transcript data step's saved
  // subjects when they came from these transcripts, else extract and save
  // (shared with the Transcript data step, see transcriptData.ts).
  let extracted: ExtractedSubjectRow[];
  let extraction: ExtractionReport;
  // False when this run produced no usable fresh subjects; the result is then
  // stored without a valid cache key so the next run extracts again.
  let cacheable = true;
  if (opts?.injectedSubjects) {
    extracted = applyTextPeriods(
      applyDocumentLevels(
        opts.injectedSubjects,
        transcripts.map((t) => ({ id: t.id, level: docLevel(t) })),
      ),
      transcripts,
    ).map(withTermIndex);
    extraction = { subjectHash, source: "injected" };
  } else {
    const resolved = await resolveSubjects({
      caseId,
      transcripts,
      persistedRows,
      subjectHash,
      savedHash: await readSavedSubjectHash(caseId),
      previousExtraction,
      legacyHashMatches: caseRow.assessment?.inputHash === legacyHash,
      docLevel,
      force: opts?.force,
      savedOnly: opts?.subjectsOnly,
      useLlm,
      deadlineMs,
    });
    if (!resolved) {
      const gate = evaluateGate1({ qualifications: qualificationInfos, rows: [], durationManualReview: opts?.durationManualReview });
      if (gate.advancedDiplomaCredit || (opts?.durationManualReview && gate.result === "manual_review")) {
        const blocked = gateBlockedResult(gate, []);
        await saveAssessment(caseId, blocked, "");
        return blocked;
      }
      if (opts?.subjectsOnly) throw new NoSavedSubjectsError();
      return emptyNoMatch(
        "Could not extract subjects from the transcript (LLM unavailable and no cached subjects).",
      );
    }
    extracted = resolved.rows;
    extraction = resolved.extraction;
    cacheable = resolved.cacheable;
  }

  if (extraction.partial) {
    for (const qualification of qualificationInfos) qualification.incompleteUnitRead = true;
  }
  if (!extracted.length && !evaluateGate1({ qualifications: qualificationInfos, rows: [] }).advancedDiplomaCredit) {
    return emptyNoMatch("No subjects found in the transcript.");
  }

  // Lateral entry (before Gate 1): route, answers and the earlier study's subjects.
  const lateral = lateralEntryForCase({
    infos: qualificationInfos,
    rows: extracted,
    fieldSources: caseRow.fieldSources,
    documents: caseRow.documents,
  });
  const priorStudyRows = priorStudyRowsFor(lateral, lateralState);
  // Lateral-entry audit: save what this assessment's decision was based on.
  const lateralAudit = await recordLateralDecision(caseId, lateral, "assessment");
  if (lateral && lateralAudit) lateral.audit = { at: lateralAudit.at, trigger: lateralAudit.trigger };

  // Gate 1 decides which tracks are scored (before any scoring); each
  // occupation in an open track is then sync-matched (no work experience in ranking).
  const { scored: scoredAll, gate, assessorSelected, degreeField } = scoreWithManualSelection(
    extracted,
    {
      workExperienceBoost: false,
      qualifications: qualificationInfos,
      transcriptTexts,
      occupationId: opts?.occupationId,
      engineeringTitledDegree: caseRow.engineeringTitledDegree,
      lateralEntryDecided: lateralEntryDecided(lateral),
      lateralEntryConfirmed: lateralEntryConfirmed(lateral),
      priorStudyRows,
      userSelectedContinue: manualSelection?.source === "user",
      durationManualReview: opts?.durationManualReview,
    },
    manualSelection,
  );
  // Uncertain duration blocks all scoring (including assessor-picked ANZSCO)
  // until a duration is entered (Gate 1 then uses durationSource "manual").
  // DURATION_UNKNOWN is the same stop, chosen from Verify details.
  if (
    gate.advancedDiplomaCredit ||
    gate.durationUncertain ||
    gate.durationUnknown ||
    (!gateIsOpen(gate) && !opts?.occupationId && !assessorSelected)
  ) {
    const blocked = gateBlockedResult(gate, extracted, extraction);
    blocked.lateralEntry = lateral;
    await saveAssessment(caseId, blocked, cacheable ? inputHash : "");
    return blocked;
  }
  // Wider shortlist first; the final cut to maxCandidates happens only after
  // the work-experience boost so a related job can lift a lower candidate.
  const shortlistSize = Math.max(
    assessConfig.maxCandidates,
    assessConfig.boostShortlist,
  );
  let shortlist = cutWithTracks(scoredAll, shortlistSize);

  // Optional: refine the best occupation with LLM unclear subject matching
  const best = shortlist[0];
  // Unit-code occupations match on codes only: no LLM refine.
  if (best && !best.vocational && useLlm && assessConfig.llmUnclearMatches) {
    const scope = scoringScope(gate, extracted, qualificationInfos);
    const refined = await scoreOccupationWithLlm(scope.rows, best.rubric, {
      workExperienceBoost: false,
      deadlineMs,
      pool: best.poolRows,
      qualifications: scope.qualifications,
      excludeDiplomaRows: best.excludeDiplomaRows,
      priorStudyRows: best.priorStudyRows,
    });
    shortlist = [
      { ...refined, track: best.track, trackPriority: best.trackPriority },
      ...shortlist.slice(1),
    ];
    shortlist.sort(compareScoredOccupations);
  }

  // Groq judges confirmed DB jobs vs every shortlisted occupation (up to
  // boostShortlist); all judgements are saved so a cached load can reuse them.
  const judge: WorkJudge | null =
    useLlm && assessConfig.llmWorkExperience
      ? (occs) =>
          analyzeWorkExperienceForCandidates(
            eligibleExperienceRows,
            occs.map((s) => ({ anzscoCode: s.rubric.anzscoCode, title: s.rubric.title })),
            { useLlm: true, deadlineMs, engineeringField: engineeringExperienceField(gate, qualificationInfos) },
          )
      : null;
  const workJudgements: OccupationWorkJudgement[] = [];
  if (shortlist.length && judge) {
    const judgements = await judge(shortlist);
    workJudgements.push(...judgements);
    shortlist = applyBoostAndCut(shortlist, judgements, shortlist.length);
  }
  const top = cutWithTracks(shortlist, assessConfig.maxCandidates);

  if (!top[0]) {
    return emptyNoMatch("No academic ANZSCO rubrics available to assess.");
  }
  // ET moved to Maybe Suitable: keep primary + (N − 1) matched alternatives.
  // Selection never drives family primary / ET slots (Issue 5) — natural rank only.
  const fills = matchedBackfill(
    top.map(rankedView),
    [...shortlist, ...scoredAll],
    assessConfig.maxCandidates,
    rankedView,
    null,
  );
  // A backfilled card gets the same work-experience judgement and boost as the
  // shortlist (judged above; one from outside the shortlist is judged now).
  if (judge) {
    workJudgements.push(...(await judgeBackfill(fills, { saved: workJudgements, judge })));
  }
  // Re-rank after the boost; the family rules run on this order afterwards.
  const shown = [...top, ...fills].sort(compareScoredOccupations);
  const winner = shown[0]!;

  const unmatched = winner.unmatched.map((u) => ({
    name: u.name,
    code: u.code ?? null,
    qualification: u.qualification as QualificationType,
  }));
  const matches = dedupeMatchRows(winner.matches);
  const missingSubjects = computeMissingSubjects(matches, winner.rubric, winner.vocational);
  const transcriptSource = winner.vocational
    ? VOCATIONAL_SOURCE
    : buildTranscriptSource(winner.qualificationsUsed, winner.poolKind, extracted);
  const candidates = shown.map((s) => {
    const m = dedupeMatchRows(s.matches);
    return buildCandidate(
      s.rubric,
      s.scored,
      m,
      computeMissingSubjects(m, s.rubric, s.vocational),
      s.unmatched.map((u) => ({
        name: u.name,
        code: u.code ?? null,
        qualification: u.qualification as QualificationType,
      })),
      {
        workExperienceBoost: s.workExperienceBoost,
        workExperienceAnalysis: s.workExperienceAnalysis,
      },
      s,
    );
  });

  const result: AssessmentResult = {
    anzscoCode: winner.scored.anzscoCode,
    title: winner.scored.title,
    recommended: winner.scored.recommended,
    confidence: winner.scored.confidence,
    confidenceScore: winner.scored.confidenceScore,
    determination: winner.scored.determination,
    foundationalMatched: winner.scored.foundationalMatched,
    foundationalExpected: winner.scored.foundationalExpected,
    foundationalPct: winner.scored.foundationalPct,
    coreMatched: winner.scored.coreMatched,
    coreExpected: winner.scored.coreExpected,
    corePct: winner.scored.corePct,
    tier1Outcome:
      winner.vocational && !winner.vocational.foundationalTotal ? null : winner.scored.tier1Outcome,
    tier2Outcome: winner.scored.tier2Outcome,
    tier3GateMet: winner.scored.tier3GateMet,
    workExperienceBoost: winner.workExperienceBoost,
    qualificationsUsed: winner.qualificationsUsed,
    matches,
    unmatched,
    missingSubjects,
    transcriptSource,
    mastersFallbackUsed: winner.mastersFallbackUsed,
    candidates,
    extractedSubjects: extracted,
    qualificationNotes: winner.scored.qualificationNotes,
    gate1: gate,
    lateralEntry: lateral,
    assessmentFlow: winner.vocational ? "vocational_units" : "academic",
    bandDetermination: winner.scored.bandDetermination,
    explanation: "",
    extraction,
    qualificationEvidence: buildQualificationEvidence(winner, gate),
    finalProjectTitle: winner.finalProject?.title ?? null,
    ...(assessorSelected ? { assessorSelected } : {}),
    ...(workJudgements.length ? { workExperienceJudgements: workJudgements } : {}),
    degreeField,
  };
  withQualificationYear(result, qualificationInfos);
  // Family % uses the natural primary only — never the selected/Continue occupation.
  // Precise Risk own is applied at source so ET card/candidate share one final score.
  result.familyAdjustment = familyAdjustmentForResult(
    { ...result, assessorSelected: undefined },
    etOwnScore(shortlist, scoredAll),
    etTiersOf(shortlist, scoredAll),
    etPreciseOwnMatchPct(result, qualificationInfos),
  );
  const checkedSelection =
    assessorSelected &&
    !scoredAll.some(
      (item) =>
        normalizeCode(item.rubric.anzscoCode) === normalizeCode(assessorSelected.anzscoCode) &&
        item.rubric.title === assessorSelected.title,
    )
      ? checkOccupation(
          extracted,
          {
            qualifications: qualificationInfos,
            transcriptTexts,
            engineeringTitledDegree: caseRow.engineeringTitledDegree,
            lateralEntryDecided: lateralEntryDecided(lateral),
            lateralEntryConfirmed: lateralEntryConfirmed(lateral),
            priorStudyRows,
          },
          assessorSelected.occupationId,
        )?.candidate
      : undefined;
  includeSelectedCandidate(result.candidates!, scoredAll, assessorSelected, checkedSelection);
  syncEtFinalScoreToOccupation(result);
  sortCandidatesByDisplayedScore(result);
  if (!opts?.occupationId) {
    const fallback = associateFallbackOf(gate, [scoredAll, shortlist, shown], {
      qualifications: qualificationInfos,
      transcriptTexts,
    });
    if (fallback) result.associateFallback = fallback;
  }

  applyWorkflowRouting(result, {
    qualifications: qualificationInfos,
    userSelected: assessorSelected?.source === "user",
  });
  const history = occupationSelectionHistoryFrom(caseRow.fieldSources);
  if (history.length) result.occupationSelectionHistory = history;

  // When nothing is recommended, still surface best coverage numbers from the top card
  if (!result.recommended) {
    result.anzscoCode = null;
    result.title = null;
    result.determination = "no_match";
    result.confidence = null;
  }

  result.specialisation = specialisationFor(result, result.extractedSubjects, caseRow, cvText, experienceFrom, qualificationInfos);

  result.explanation = await writeExplanation(result, {
    useLlm: useLlm && assessConfig.llmExplanation,
    deadlineMs,
  });

  await saveAssessment(caseId, result, cacheable ? inputHash : "");

  if (result.recommended && result.title) {
    await prisma.case.update({
      where: { id: caseId },
      data: { targetOccupation: `${result.title} (${result.anzscoCode})` },
    });
  }

  return result;
}

/** Upsert the assessment row (same columns as before; Gate 1 lives in resultJson). */
/** Civil specialisation check (doc 12) on the case's own data; null when not civil. */
function specialisationFor(
  result: AssessmentResult,
  rows: ExtractedSubjectRow[],
  caseRow: {
    experienceRows: Array<{ title: string | null; start: string | null; end: string | null; domainFinal: boolean | null; domainSuggested: boolean | null }>;
  },
  cvText: string | null,
  experienceFrom: number | null,
  qualificationInfos: readonly QualificationInfo[] = [],
): SpecialisationResult | null {
  try {
    const qualifications = qualificationInfos.map((q) => ({
      degreeLevel: q.rawLevel ?? q.level,
      degreeTitle: q.title ?? null,
      institution: q.institution ?? null,
      fieldOfStudy: q.fieldOfStudy ?? null,
    }));
    const candidateCodes = [
      result.anzscoCode ?? "",
      ...(result.candidates ?? []).map((c) => c.anzscoCode),
    ].filter(Boolean);
    if (!specialisationApplies({ candidateCodes, qualifications })) return null;
    return assessSpecialisations({ rows, qualifications, experienceRows: caseRow.experienceRows, cvText, experienceEligibleFrom: experienceFrom });
  } catch (err) {
    console.warn("[assess] specialisation check skipped:", (err as Error).message);
    return null;
  }
}

async function saveAssessment(caseId: string, result: AssessmentResult, inputHash: string) {
  const columns = {
    inputHash,
    anzscoCode: result.anzscoCode,
    confidence: result.confidence,
    determination: result.determination,
    recommended: result.recommended,
    foundationalMatched: result.foundationalMatched,
    foundationalExpected: result.foundationalExpected,
    foundationalPct: result.foundationalPct,
    coreMatched: result.coreMatched,
    coreExpected: result.coreExpected,
    corePct: result.corePct,
    tier1Outcome: result.tier1Outcome,
    tier2Outcome: result.tier2Outcome,
    tier3GateMet: result.tier3GateMet,
    workExperienceBoost: result.workExperienceBoost,
    qualificationsUsed: result.qualificationsUsed,
    explanation: result.explanation,
    resultJson: result as object,
  };
  await prisma.assessment.upsert({
    where: { caseId },
    create: { caseId, ...columns },
    update: columns,
  });
}

/**
 * Candidate transcript pools for one occupation: Bachelor (+ rows with unknown
 * level), Master's alone, both combined, and diploma-level rows (Diploma /
 * Advanced Diploma / Associate Degree) as their own group. The best-scoring
 * pool is kept, so a strong Master's is never ignored just because the
 * Bachelor's looked "ok". Ties prefer Bachelor, then Master's, then combined,
 * then diploma.
 */
function candidatePools(
  extracted: ExtractedSubjectRow[],
  excludeDiplomaRows = false,
): Array<{ kind: PoolKind; rows: ExtractedSubjectRow[] }> {
  const bachelorish = extracted.filter(
    (s) => s.qualification !== "master" && !isDiplomaLevel(s.qualification),
  );
  const masterRows = extracted.filter((s) => s.qualification === "master");
  const diplomaRows = extracted.filter((s) => isDiplomaLevel(s.qualification));
  const pools: Array<{ kind: PoolKind; rows: ExtractedSubjectRow[] }> = [];
  if (bachelorish.length) pools.push({ kind: "bachelor", rows: bachelorish });
  if (masterRows.length) pools.push({ kind: "master", rows: masterRows });
  if (bachelorish.length && masterRows.length) {
    pools.push({ kind: "combined", rows: [...bachelorish, ...masterRows] });
  }
  if (diplomaRows.length && !excludeDiplomaRows) pools.push({ kind: "diploma", rows: diplomaRows });
  if (!pools.length) pools.push({ kind: "bachelor", rows: extracted });
  return pools;
}

function qualificationsOf(rows: ExtractedSubjectRow[]): QualificationType[] {
  return rows.length
    ? ([...new Set(rows.map((p) => p.qualification))] as QualificationType[])
    : ["unknown"];
}

/** Positive when b is better than a (same ordering as candidate ranking). */
function compareScores(a: ScoreResult, b: ScoreResult): number {
  if (a.recommended !== b.recommended) return a.recommended ? -1 : 1;
  if (a.confidenceScore !== b.confidenceScore) {
    return b.confidenceScore - a.confidenceScore;
  }
  if (a.coreMatched !== b.coreMatched) return b.coreMatched - a.coreMatched;
  if (a.foundationalMatched !== b.foundationalMatched) {
    return b.foundationalMatched - a.foundationalMatched;
  }
  if (
    a.capstoneApplies !== false &&
    b.capstoneApplies !== false &&
    a.tier3GateMet !== b.tier3GateMet
  ) {
    return a.tier3GateMet ? -1 : 1;
  }
  return 0;
}

function scoreOccupation(
  extracted: ExtractedSubjectRow[],
  rubric: Rubric,
  opts: {
    workExperienceBoost: boolean;
    /** Case qualifications (level + title) for the Step 1 check. */
    qualifications?: QualificationInfo[];
    /** Professional Engineer / Technologist tracks: skip the diploma-level pool. */
    excludeDiplomaRows?: boolean;
    /** Lateral entry Route 3: earlier-study rows (Foundational matches only). */
    priorStudyRows?: ExtractedSubjectRow[];
  },
): ScoredOccupation {
  const rubricSubjects = flattenRubricSubjects(rubric);
  const matchOptions = matchOptionsForRubric(rubric);

  let best: ScoredOccupation | null = null;
  for (const pool of candidatePools(extracted, opts.excludeDiplomaRows)) {
    const matchResult = matchSubjectsSync(pool.rows, rubricSubjects, matchOptions);
    const gate = preferFinalYearGate(matchResult.matches, pool.rows, gateNameOf(rubric));
    matchResult.matches = withPriorStudy(gate.matches, pool.kind, opts.priorStudyRows, rubric);
    const qualificationsUsed = qualificationsOf(pool.rows);
    const qualificationCheck = checkQualification(rubric, qualificationsUsed, opts.qualifications ?? []);
    const scored = scoreAssessment({
      matches: matchResult.matches,
      qualificationsUsed,
      workExperienceBoost: opts.workExperienceBoost,
      rubric,
      qualificationCheck,
      applyCapstone: capstoneApplies(rubric, trackForAnzsco(rubric.anzscoCode)),
      ...alignmentInputs(rubric.anzscoCode, opts.qualifications),
    });
    // Strictly better only, so earlier pools (Bachelor) win ties.
    if (!best || compareScores(best.scored, scored) > 0) {
      best = {
        rubric,
        scored,
        matches: matchResult.matches,
        unmatched: matchResult.unmatched,
        qualificationsUsed,
        mastersFallbackUsed: pool.kind === "master" || pool.kind === "combined",
        poolKind: pool.kind,
        qualificationCheck,
        poolRows: pool.rows,
        workExperienceBoost: opts.workExperienceBoost,
        confidenceScoreBefore: scored.confidenceScore,
        workExperienceAnalysis: null,
        vocational: null,
        finalProject: gate.finalProject,
        excludeDiplomaRows: opts.excludeDiplomaRows,
        ...(opts.priorStudyRows?.length ? { priorStudyRows: opts.priorStudyRows } : {}),
      };
    }
  }
  return best!;
}

/**
 * Lateral entry Route 3: add the earlier study's Foundational matches to a
 * bachelor (or bachelor + master) pool. Primary matches are never replaced.
 */
function withPriorStudy(
  matches: SubjectMatch[],
  kind: PoolKind,
  priorStudyRows: ExtractedSubjectRow[] | undefined,
  rubric: Rubric,
): SubjectMatch[] {
  if (!priorStudyRows?.length || (kind !== "bachelor" && kind !== "combined")) return matches;
  return [
    ...matches,
    ...priorStudyMatches(
      matches,
      priorStudyRows,
      flattenRubricSubjects(rubric),
      matchOptionsForRubric(rubric),
    ),
  ];
}

/** Cache-key part of the lateral-entry state (answers and earlier-study subjects, no timestamps). */
export function lateralHashOf(state: LateralEntryState) {
  return {
    answer: state.answer?.value ?? null,
    confirm: state.confirm?.value ?? null,
    priorSubjects: state.priorSubjects
      ? state.priorSubjects.rows.map((r) => `${r.name}|${r.code ?? ""}|${r.isRepeat ? 1 : 0}`)
      : null,
  };
}

/** Rubric Tier 3 gate subject name (same default as score.ts). */
function gateNameOf(rubric: Rubric): string {
  return (
    rubric.tiers.tier3.gate?.gateSubject ??
    "Major Project / Thesis / Final-Year Project/ Capstone Project"
  );
}

/** Step 3 evidence for the top occupation (engineering decision, final project). Duration is shown by Gate 1. */
export function buildQualificationEvidence(
  winner: ScoredOccupation,
  gate: Gate1Decision,
): QualificationEvidence {
  const engineering = gate.engineering ?? {
    decision: "unclear" as const,
    reason: "no qualification decided Gate 1",
    titleSignal: "none" as const,
    subjectShare: null,
    subjectsConsidered: 0,
    capped: false,
    note: null,
  };
  return {
    duration: [],
    engineering: { ...engineering, capped: false },
    finalProject: winner.finalProject ?? null,
    completionYear: null,
    completionYearMissing: true,
  };
}

const VOCATIONAL_SOURCE: TranscriptSourceInfo = {
  kind: "diploma",
  label: "Matched using: unit codes on the transcript",
};

function historicalPctFor(
  anzscoCode: string,
  quals: readonly QualificationInfo[] | undefined,
): number {
  const stats = historicalStatsForAnzsco(anzscoCode);
  const q = scoringQualification(quals ?? []);
  const withSim = withSimilarCases(stats, anzscoCode, {
    degreeTitle: q?.title ?? null,
    university: q?.institution ?? null,
    country: q?.country ?? null,
  });
  const pct = withSim.scorePct ?? withSim.positivePct;
  // One positive case must not weigh the same as a full history.
  return blendSparseHistory(pct, stats.totalCases);
}

function historicalForRisk(
  anzscoCode: string,
  quals: readonly QualificationInfo[] | undefined,
) {
  const stats = historicalStatsForAnzsco(anzscoCode);
  const q = scoringQualification(quals ?? []);
  return withSimilarCases(stats, anzscoCode, {
    degreeTitle: q?.title ?? null,
    university: q?.institution ?? null,
    country: q?.country ?? null,
  });
}

function round1Score(n: number): number {
  return Math.round(n * 10) / 10;
}

/** Risk-formula own subject match for ET (precise), or null when ET was not scored. */
function etPreciseOwnMatchPct(
  result: Pick<AssessmentResult, "candidates">,
  quals: readonly QualificationInfo[] | undefined,
): number | null {
  const cand = (result.candidates ?? []).find(
    (c) => normalizeCode(c.anzscoCode) === ENGINEERING_TECHNOLOGIST_CODE,
  );
  if (!cand) return null;
  return ownSubjectMatchPctForOccupation({
    anzscoCode: cand.anzscoCode,
    title: cand.title,
    foundationalPct: cand.foundationalPct,
    foundationalMatched: cand.foundationalMatched,
    corePct: cand.corePct,
    coreMatched: cand.coreMatched,
    matches: cand.matches,
    historical: historicalForRisk(cand.anzscoCode, quals),
    assessmentFlow: cand.assessmentFlow,
  });
}

/**
 * Cache fallback: re-apply max(precise own, formula) on Maybe Suitable when an
 * older saved result never ran the precise-own path at family-adjust time.
 */
function enrichEtOwnSubjectMatchPct(
  result: AssessmentResult,
  quals: readonly QualificationInfo[] | undefined,
): void {
  const fam = result.familyAdjustment;
  const ms = fam?.maybeSuitable;
  if (!fam || !ms) return;
  const own = etPreciseOwnMatchPct(result, quals);
  if (own == null) return;
  applyPreciseOwnMatchToEtCard(ms, own, fam.primaryConfidence);
}

/**
 * Write the ET card final score onto the ET occupation (confidence, labels,
 * work before/after) so ranking, Step 3, Risk and Final review share one value.
 */
function syncEtFinalScoreToOccupation(result: AssessmentResult): void {
  const ms = result.familyAdjustment?.maybeSuitable;
  if (!ms) return;
  const finalScore = ms.adjustedConfidence;
  if (!Number.isFinite(finalScore)) return;
  const code = normalizeCode(ms.anzscoCode);
  const cand = (result.candidates ?? []).find(
    (c) => normalizeCode(c.anzscoCode) === code,
  );
  if (cand) {
    const prev = cand.confidenceScore;
    cand.confidenceScore = finalScore;
    const labels = labelsFromFinalScore(finalScore, {
      capstoneMissing: cand.capstoneApplies !== false && cand.tier3GateMet === false,
      qualificationCapped: Boolean(cand.qualificationCapped),
    });
    cand.confidence = labels.confidence;
    cand.determination = labels.determination;
    cand.bandDetermination = labels.bandDetermination;
    cand.recommended = labels.recommended;
    const work = cand.workExperienceAnalysis;
    if (work) {
      const before = work.confidenceScoreBefore;
      const after = work.confidenceScoreAfter;
      if (Number.isFinite(before) && Number.isFinite(after) && Math.abs(after - before) >= 0.05) {
        const delta = after - before;
        work.confidenceScoreAfter = finalScore;
        work.confidenceScoreBefore = round1Score(finalScore - delta);
      } else {
        work.confidenceScoreBefore = finalScore;
        work.confidenceScoreAfter = finalScore;
      }
    }
    // Keep the API candidate order consistent with the final card scores.
    if (Number.isFinite(prev) && Math.abs(prev - finalScore) >= 0.05) {
      sortCandidatesByDisplayedScore(result);
    }
  }
  if (normalizeCode(result.anzscoCode) === code) {
    result.confidenceScore = finalScore;
    const labels = labelsFromFinalScore(finalScore, {
      capstoneMissing: result.tier3GateMet === false,
    });
    result.confidence = labels.confidence;
    result.determination = labels.determination;
    result.bandDetermination = labels.bandDetermination;
    result.recommended = labels.recommended;
  }
}

function engineeringExperienceField(
  gate: Gate1Decision | null | undefined,
  qualifications: readonly QualificationInfo[],
): string | null {
  for (const q of qualifications) {
    if (q.fieldOfStudyId === "others") continue;
    const accepted = gate?.qualifications.some(
      (entry) => entry.level === q.level && entry.title === (q.title?.trim() || null) &&
        entry.engineering === "yes" && !entry.notUsedForAssessment,
    );
    if (!accepted) continue;
    const field = selectDegreeField([q]);
    if (field.fieldId && field.label) return field.label;
  }
  return null;
}

function degreeFieldCodes(field: DegreeFieldSelection | null | undefined): Set<string> {
  const codes = field?.matchedAnzscoCodes?.length
    ? field.matchedAnzscoCodes
    : field?.matchedAnzsco
      ? [field.matchedAnzsco]
      : [];
  return new Set(codes.map(normalizeCode).filter(Boolean));
}

function degreeFieldMatchesCode(
  field: DegreeFieldSelection | null | undefined,
  anzscoCode: string,
): boolean {
  return degreeFieldCodes(field).has(normalizeCode(anzscoCode));
}

function sortCandidatesByDisplayedScore(result: AssessmentResult): void {
  const candidates = result.candidates;
  if (!candidates?.length) return;
  const family = result.familyAdjustment;
  const priorities = new Map(
    (result.gate1?.tracks ?? []).map((track) => [track.track, track.priority ?? 99]),
  );
  const displayScore = (candidate: AnzscoCandidate): number => {
    const code = normalizeCode(candidate.anzscoCode);
    if (family?.maybeSuitable && normalizeCode(family.maybeSuitable.anzscoCode) === code) {
      return family.maybeSuitable.adjustedConfidence;
    }
    const row = family?.occupations.find(
      (occupation) =>
        normalizeCode(occupation.anzscoCode) === code &&
        occupation.title.trim().toLowerCase() === candidate.title.trim().toLowerCase(),
    );
    return row?.adjustedConfidence ?? candidate.confidenceScore;
  };
  const ownScore = (candidate: AnzscoCandidate): number => {
    const code = normalizeCode(candidate.anzscoCode);
    if (family?.maybeSuitable && normalizeCode(family.maybeSuitable.anzscoCode) === code) {
      return family.maybeSuitable.ownSubjectMatchPct ??
        family.maybeSuitable.originalConfidence ??
        candidate.confidenceScore;
    }
    const row = family?.occupations.find(
      (occupation) =>
        normalizeCode(occupation.anzscoCode) === code &&
        occupation.title.trim().toLowerCase() === candidate.title.trim().toLowerCase(),
    );
    return row?.originalConfidence ?? candidate.confidenceScore;
  };
  candidates.sort((a, b) => {
    const scoreA = Math.round(displayScore(a) * 10) / 10;
    const scoreB = Math.round(displayScore(b) * 10) / 10;
    if (scoreA !== scoreB) return scoreB - scoreA;
    const matchA = degreeFieldMatchesCode(result.degreeField, a.anzscoCode);
    const matchB = degreeFieldMatchesCode(result.degreeField, b.anzscoCode);
    if (matchA !== matchB) return matchA ? -1 : 1;
    if (a.suggestionStatus && b.suggestionStatus) return 0;
    const priority = (a.track ? priorities.get(a.track) ?? 99 : 99) -
      (b.track ? priorities.get(b.track) ?? 99 : 99);
    if (priority !== 0) return priority;
    const ownA = ownScore(a);
    const ownB = ownScore(b);
    if (ownA !== ownB) return ownB - ownA;
    const title = a.title.localeCompare(b.title, "en", { sensitivity: "base" });
    if (title !== 0) return title;
    return normalizeCode(a.anzscoCode).localeCompare(normalizeCode(b.anzscoCode));
  });
}

function alignmentInputs(anzscoCode: string, quals: readonly QualificationInfo[] | undefined) {
  return {
    historicalPct: historicalPctFor(anzscoCode, quals),
    completionYear: completionYearOf(quals ?? []).year,
  };
}

function withQualificationYear(
  result: AssessmentResult,
  quals: readonly QualificationInfo[] | undefined,
): AssessmentResult {
  const info = completionYearOf(quals ?? []);
  result.qualificationYear = info.year;
  result.qualificationYearMissing = info.missing;
  if (info.missing) {
    const notes = result.qualificationNotes ?? [];
    if (!notes.includes(QUALIFICATION_YEAR_MISSING_NOTE)) {
      result.qualificationNotes = [...notes, QUALIFICATION_YEAR_MISSING_NOTE];
    }
  }
  if (result.qualificationEvidence) {
    result.qualificationEvidence = {
      ...result.qualificationEvidence,
      completionYear: info.year,
      completionYearMissing: info.missing,
    };
  }
  return result;
}

/** Score one vocational (unit-code) occupation as a ScoredOccupation. */
function scoreVocationalOccupation(
  extracted: ExtractedSubjectRow[],
  occupation: VocationalOccupation,
  routing: RoutingDecision,
  ctx: ScoringContext,
): ScoredOccupation {
  const accepted = routing.qualifications.filter(
    (q) => q.route === "vocational" && q.vocationalOccupationIds.includes(occupation.id),
  );
  const codes = occupation.qualificationCodes.join(" / ");
  const qualificationNote = accepted.length
    ? `Qualification accepted for ${occupation.anzsco}: ${accepted
        .map((q) => q.title ?? q.qualificationCodes.join(", "))
        .join("; ")} (${accepted[0]!.reason}).`
    : `Qualification not confirmed as ${codes || "the required qualification"} or an equivalent ${occupation.title} qualification: assessor to confirm (Step 1).`;
  const rows = extracted;
  const rescore = (boost: boolean) =>
    scoreVocational({
      occupation,
      rows,
      transcriptTexts: ctx.transcriptTexts,
      workExperienceBoost: boost,
      qualificationMet: accepted.length > 0,
      qualificationNote,
      qualificationCheck: { capAtConditional: false, notes: [] },
    });
  const v = rescore(ctx.workExperienceBoost);
  const used = v.matches.map((m) => m.qualification);
  const qualificationsUsed = (used.length ? [...new Set(used)] : ["unknown"]) as QualificationType[];
  return {
    rubric: v.rubric,
    scored: v.scored,
    matches: v.matches,
    unmatched: v.unmatched,
    qualificationsUsed,
    mastersFallbackUsed: false,
    poolKind: "diploma",
    qualificationCheck: { capAtConditional: false, notes: v.scored.qualificationNotes },
    poolRows: rows,
    workExperienceBoost: ctx.workExperienceBoost,
    confidenceScoreBefore: v.scored.confidenceScore,
    workExperienceAnalysis: null,
    vocational: v.detail,
    rescoreVocational: rescore,
  };
}

/**
 * Tier 3 gate on/off. The Engineering Associate track ignores the gate,
 * except for a rubric whose gate is marked `required` (312411 Electronic
 * Engineering Draftsperson: Projects & Industrial Training).
 */
export function capstoneApplies(rubric: Rubric, track: Gate1TrackId | null | undefined): boolean {
  return track !== "engineering_associate" || rubric.tiers.tier3.gate?.required === true;
}

/**
 * One vocational occupation, routed by qualification origin when it has an
 * overseas-curriculum rubric (312211 / 312311):
 * - australian: unit codes only (scored when `auEligible`, as before);
 * - overseas: the overseas subject-heading rubric only;
 * - unknown: both, the better kept (compareScoredOccupations) and flagged.
 * Occupations without an overseas rubric are scored as before. Null = not scored.
 */
export function scoreDraftsperson(
  extracted: ExtractedSubjectRow[],
  occ: VocationalOccupation,
  routing: RoutingDecision,
  ctx: ScoringContext,
  auEligible: boolean,
  origin?: OriginDecision,
): ScoredOccupation | null {
  const auReady = occ.scoringEnabled && occ.coreUnits.units.some((u) => u.code);
  const osId = overseasVariantId(occ.anzsco);
  const scoreAu = () => scoreVocationalOccupation(extracted, occ, routing, ctx);
  if (!osId) return auReady && auEligible ? scoreAu() : null;

  const decided =
    origin ??
    qualificationOrigin({ qualifications: ctx.qualifications, rows: extracted, texts: ctx.transcriptTexts });
  const scoreOs = () =>
    scoreOccupation(extracted, loadRubric(osId), {
      workExperienceBoost: ctx.workExperienceBoost,
      qualifications: ctx.qualifications,
    });
  const base = { origin: decided.origin, reason: decided.reason };

  if (decided.origin === "australian") {
    if (!auReady || !auEligible) return null;
    return { ...scoreAu(), draftspersonPath: { ...base, path: "au_unit_codes" } };
  }
  if (decided.origin === "overseas" || !auReady) {
    return { ...scoreOs(), draftspersonPath: { ...base, path: "overseas_subjects" } };
  }
  const au = scoreAu();
  const os = scoreOs();
  const osWins = compareScoredOccupations(os, au) < 0;
  const kept = osWins ? os : au;
  const other = osWins ? au : os;
  const keptLabel = osWins ? "overseas subject headings" : "Australian unit codes";
  return {
    ...kept,
    draftspersonPath: {
      ...base,
      path: "both_best",
      note: `Qualification origin unknown: scored on both Australian unit codes and overseas subject headings; kept ${keptLabel} (${kept.scored.confidenceScore}% vs ${other.scored.confidenceScore}%). Assessor to confirm where the qualification was awarded.`,
      alsoScored: {
        path: osWins ? "au_unit_codes" : "overseas_subjects",
        determination: other.scored.determination,
        confidenceScore: other.scored.confidenceScore,
      },
    },
  };
}

/** Diploma rows added for Tier 1, skipping a name the earlier-study list already has. */
function mergePriorStudyRows(
  existing: readonly ExtractedSubjectRow[] | undefined,
  extra: readonly ExtractedSubjectRow[],
): ExtractedSubjectRow[] {
  const seen = new Set((existing ?? []).map((r) => r.name.trim().toLowerCase()));
  const out = [...(existing ?? [])];
  for (const row of extra) {
    const key = row.name.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(row);
  }
  return out;
}

/**
 * Gate 1 + scoring: decide eligibility first, then rank only the occupations
 * in the open tracks (academic and vocational), best-first. A blocked gate
 * (not eligible / manual review) scores nothing. A targeted run (occupationId,
 * tests / dev only) still computes the gate but always scores its occupation.
 */
export function scoreRoutedOccupations(
  extracted: ExtractedSubjectRow[],
  ctx: ScoringContext,
): { scored: ScoredOccupation[]; gate: Gate1Decision; degreeField: DegreeFieldSelection } {
  extracted = normalizeExtractedSubjects(extracted);
  const diplomaLateral = sameFieldDiplomaLateral({
    qualifications: ctx.qualifications ?? [],
    rows: extracted,
  });
  const qualifications = diplomaLateral?.qualifications ?? ctx.qualifications ?? [];
  const priorStudyRows = diplomaLateral
    ? mergePriorStudyRows(ctx.priorStudyRows, diplomaLateral.priorStudyRows)
    : ctx.priorStudyRows;
  const lateralEntryDecided = Boolean(ctx.lateralEntryDecided || diplomaLateral);
  const lateralEntryConfirmed = Boolean(ctx.lateralEntryConfirmed || diplomaLateral);
  const vocational = listVocationalOccupations();
  const academicAll = loadAllAcademicRubrics();
  const gate = evaluateGate1({
    qualifications,
    rows: extracted,
    engineeringTitledDegree: ctx.engineeringTitledDegree,
    vocational,
    rubricCodes: academicAll.map((r) => r.anzscoCode),
    lateralEntryDecided,
    lateralEntryConfirmed,
    durationManualReview: ctx.durationManualReview,
  });
  const scope = scoringScope(gate, extracted, qualifications);
  extracted = scope.rows;
  if (ctx.qualifications) {
    ctx = { ...ctx, qualifications: scoringScope(gate, [], ctx.qualifications).qualifications };
  }
  const routing = routeQualifications(scope.qualifications, vocational);
  const out: ScoredOccupation[] = [];
  const quals = scope.qualifications;
  const degreeField = selectDegreeField(quals);
  if (gate.advancedDiplomaCredit) return { scored: out, gate, degreeField };
  const diplomaField = selectDiplomaField(quals);
  const etOffered = etOfferedForQualifications(quals);

  const target = ctx.occupationId?.trim();
  if (target) {
    // A telecom group code without ICT60220 stops here (no rubric fallback).
    if (isTelecomAnzsco(target) && !hasIct60220(ctx.qualifications, ctx.transcriptTexts)) {
      throw new TelecomNeedsIct60220Error();
    }
    if (isTelecomAnzsco(target) && hasIct60220(ctx.qualifications, ctx.transcriptTexts)) {
      const wanted = target === "telecommunications-network-planner" ? "313213" : target.replace(/\s+/g, "");
      const card = scoreTelecomGroup(extracted, ctx.transcriptTexts ?? []).find(
        (c) => c.rubric.anzscoCode === wanted,
      );
      if (card) {
        out.push({ ...telecomOccupation(card, ctx), track: "engineering_associate" });
      }
      return { scored: out, gate, degreeField };
    }
    const vocTarget = vocational.find((o) => o.id === target || o.anzsco === target);
    if (vocTarget) {
      const draft = scoreDraftsperson(extracted, vocTarget, routing, ctx, true);
      if (draft) out.push({ ...draft, track: "engineering_associate" });
    } else {
      const rubric = loadRubric(target);
      const track = trackForAnzsco(rubric.anzscoCode) ?? undefined;
      out.push({
        ...scoreOccupation(extracted, rubric, {
          workExperienceBoost: ctx.workExperienceBoost,
          qualifications: quals,
          // Earlier-study subjects count on the degree path only.
          priorStudyRows: track !== "engineering_associate" ? priorStudyRows : undefined,
        }),
        track,
      });
    }
    return { scored: out, gate, degreeField };
  }

  const scoreAll = Boolean(ctx.scoreAllTracks);
  if (!gateIsOpen(gate) && !scoreAll) return { scored: [], gate, degreeField };

  const priority = new Map(openTracks(gate).map((t) => [t.track, t.priority]));
  // Manual-review unlock: treat every track as open with stable priorities.
  if (scoreAll && !priority.size) {
    priority.set("professional_engineer", 1);
    priority.set("engineering_technologist", 2);
    priority.set("engineering_associate", 3);
  }
  for (const rubric of academicAll) {
    const track = trackForAnzsco(rubric.anzscoCode);
    if (!track || !priority.has(track)) continue;
    if (track === "engineering_technologist" && !etOffered) continue;
    if (
      track === "professional_engineer" &&
      !keepProfessionalEngineer(rubric.anzscoCode, rubric.title, degreeField)
    ) {
      continue;
    }
    if (
      track === "engineering_associate" &&
      !keepAssociateOccupation(rubric.anzscoCode, rubric.title, diplomaField)
    ) {
      continue;
    }
    const excludeDiplomaRows = track !== "engineering_associate";
    out.push({
      ...scoreOccupation(extracted, rubric, {
        workExperienceBoost: ctx.workExperienceBoost,
        qualifications: quals,
        excludeDiplomaRows,
        priorStudyRows: track !== "engineering_associate" ? priorStudyRows : undefined,
      }),
      track,
      trackPriority: priority.get(track),
    });
  }
  if (priority.has("engineering_associate")) {
    if (hasIct60220(ctx.qualifications, ctx.transcriptTexts)) {
      for (const card of scoreTelecomGroup(extracted, ctx.transcriptTexts ?? [])) {
        // ICT60220 names these three occupations by qualification code.
        out.push({
          ...telecomOccupation(card, ctx),
          track: "engineering_associate",
          trackPriority: priority.get("engineering_associate"),
        });
      }
    }
    const transcriptHasUnitCodes = hasUnitCodes(extracted, ctx.transcriptTexts);
    const origin = qualificationOrigin({
      qualifications: ctx.qualifications,
      rows: extracted,
      texts: ctx.transcriptTexts,
    });
    for (const occ of vocational) {
      const pointed = routing.vocationalOccupationIds.includes(occ.id);
      if (!pointed && !keepAssociateOccupation(occ.anzsco, occ.title, diplomaField)) continue;
      const draft = scoreDraftsperson(extracted, occ, routing, ctx, pointed || transcriptHasUnitCodes, origin);
      if (!draft) continue;
      out.push({
        ...draft,
        track: "engineering_associate",
        trackPriority: priority.get("engineering_associate"),
      });
    }
  }
  const penalized = target ? out : applyDegreeFieldPenalties(out, degreeField);
  const preferredCodes = degreeFieldCodes(degreeField);
  for (const scored of penalized) {
    scored.degreeTitleMatch = preferredCodes.has(normalizeCode(scored.rubric.anzscoCode));
  }
  penalized.sort(compareScoredOccupations);
  return { scored: penalized, gate, degreeField };
}

/**
 * Rows and qualifications scoring may use: a qualification Gate 1 set aside
 * (business degree or not engineering, with an engineering qualification on
 * file) and its subjects are left out.
 */
export function scoringScope<Q extends Pick<QualificationInfo, "level">>(
  gate: Pick<Gate1Decision, "qualifications">,
  rows: ExtractedSubjectRow[],
  qualifications: readonly Q[],
): { rows: ExtractedSubjectRow[]; qualifications: Q[] } {
  const levels = new Set<string>(
    gate.qualifications.filter((q) => q.notUsedForAssessment && q.level !== "unknown").map((q) => q.level),
  );
  if (!levels.size) return { rows, qualifications: [...qualifications] };
  return {
    rows: rows.filter((r) => !levels.has(r.qualification)),
    qualifications: qualifications.filter((q) => !levels.has(q.level)),
  };
}

function normalizeAnzscoDigits(code: string | null | undefined): string {
  return String(code ?? "").replace(/\D+/g, "");
}

/** Best unpenalised PE score among codes that match the confirmed study field. */
function matchingOccupationScore(
  list: ScoredOccupation[],
  field: DegreeFieldSelection,
): number | null {
  const codes = (field.matchedAnzscoCodes?.length
    ? field.matchedAnzscoCodes
    : field.matchedAnzsco
      ? [field.matchedAnzsco]
      : []
  ).map(normalizeAnzscoDigits).filter(Boolean);
  if (!codes.length) return null;
  const wanted = new Set(codes);
  let best: number | null = null;
  for (const s of list) {
    if (s.track !== "professional_engineer") continue;
    if (!wanted.has(normalizeAnzscoDigits(s.rubric.anzscoCode))) continue;
    const score = s.scored.confidenceScore;
    if (best == null || score > best) best = score;
  }
  return best;
}

/**
 * PE field penalties after normal scoring. Related-sibling mismatch only
 * changes that occupation's card score (for display + PE ranking). ET and
 * the eventual overall winner use unpenalised matching scores.
 */
function applyDegreeFieldPenalties(
  list: ScoredOccupation[],
  field: DegreeFieldSelection,
): ScoredOccupation[] {
  const matchingScore = matchingOccupationScore(list, field);
  return list.map((s) => withDegreeFieldPenalty(s, field, matchingScore));
}

function withDegreeFieldPenalty(
  s: ScoredOccupation,
  field: DegreeFieldSelection,
  matchingScore: number | null,
): ScoredOccupation {
  // Associate / Technologist tracks are not hit by PE field penalties.
  if (s.track !== "professional_engineer") return s;
  // Related siblings: card-only mismatch penalty (never written to qualification notes).
  const mismatched = applyFieldMismatchPenalty(
    s.scored,
    s.rubric.anzscoCode,
    field,
    s.rubric.title,
    matchingScore,
  );
  if (mismatched !== s.scored) {
    return {
      ...s,
      // Re-label from final (penalised) score so bands stay monotonic (Bug D).
      scored: applyLabelsFromFinalScore(mismatched),
      // Work-boost baseline stays on the unpenalised subject-match score.
      confidenceScoreBefore: s.scored.confidenceScore,
    };
  }
  // Legacy §5: remaining PE that stayed but are not the mapped ANZSCO lose 15 pp.
  const next = applyFieldMatchPenalty(s.scored, s.rubric.anzscoCode, field);
  if (next === s.scored) return s;
  const note = field.matchedTitle
    ? `Field of study (${field.label}) matches ${field.matchedTitle}: −${FIELD_MATCH_PENALTY_PP} pp (Engineering Technologist exempt).`
    : `Field of study penalty −${FIELD_MATCH_PENALTY_PP} pp.`;
  return {
    ...s,
    scored: applyLabelsFromFinalScore({
      ...next,
      qualificationNotes: [...(next.qualificationNotes ?? []), note],
    }),
    // Keep the pre-boost baseline in step with the penalised score.
    confidenceScoreBefore: next.confidenceScore,
  };
}

/**
 * Routed scoring plus an optional selected occupation for UI highlight only.
 * Percentages always come from the full transcript+inputs score set — selection
 * never collapses the list or re-scores a single ANZSCO for the case result.
 * (checkOccupation still scores one occupation for the Check panel.)
 */
export function scoreWithManualSelection(
  extracted: ExtractedSubjectRow[],
  ctx: ScoringContext,
  manual: ManualSelection | null | undefined,
): {
  scored: ScoredOccupation[];
  gate: Gate1Decision;
  assessorSelected: AssessorSelected | null;
  degreeField: DegreeFieldSelection;
} {
  const routed = scoreRoutedOccupations(extracted, ctx);
  const userContinue = Boolean(ctx.userSelectedContinue || manual?.source === "user");
  if (!manual || ctx.occupationId?.trim() || routed.gate.advancedDiplomaCredit) {
    return { ...routed, assessorSelected: null };
  }
  // Open gate: assessor picker is ignored (historical); Continue only highlights.
  if (routed.gate.result !== "manual_review" && !userContinue) {
    return { ...routed, assessorSelected: null };
  }
  // Business / non-engineering degree: never score an ANZSCO (including ET).
  if (routed.gate.businessDegree) {
    return { ...routed, assessorSelected: null };
  }
  // Field of study "Others": never score until the assessor uses a listed field.
  if (routed.gate.fieldNotListed) {
    return { ...routed, assessorSelected: null };
  }
  // Duration uncertain: assessor must enter the programme length before any scoring.
  if (routed.gate.durationUncertain) {
    return { ...routed, assessorSelected: null };
  }
  const selected: AssessorSelected = {
    anzscoCode: manual.anzscoCode,
    title: manual.title,
    occupationId: manual.occupationId,
    source: userContinue ? "user" : "assessor",
  };
  // Gate open (Continue): keep the full ranked list; selection is highlight only.
  if (routed.scored.length) {
    return {
      scored: routed.scored,
      gate: routed.gate,
      degreeField: routed.degreeField,
      assessorSelected: selected,
    };
  }
  // Gate 1 manual review unlock: score every occupation (all tracks), not only
  // the chosen one, so % stay identical regardless of which card was picked.
  const unlocked = scoreRoutedOccupations(extracted, {
    ...ctx,
    scoreAllTracks: true,
  });
  if (!unlocked.scored.length) return { ...routed, assessorSelected: null };
  return {
    scored: unlocked.scored,
    gate: routed.gate,
    degreeField: unlocked.degreeField,
    assessorSelected: selected,
  };
}

/** Assessor "check an ANZSCO" result: one occupation scored on the saved subjects, never saved. */
export type OccupationCheck = {
  occupationId: string;
  candidate: AnzscoCandidate;
  track: Gate1TrackId | null;
  trackLabel: string | null;
  /** False when Gate 1 did not open this occupation's track for the case. */
  trackOpen: boolean;
  gateResult: Gate1Result;
  /** What Continue with this ANZSCO would do (closed track, Master's, 50% floor). */
  continueRouting?: ReturnType<typeof previewContinueRouting>;
};

/**
 * Score one occupation for the assessor's check (pure, deterministic, no AI).
 * Gate 1 blocks Australian Advanced Diploma RPL or CT checks. Otherwise the
 * result says whether Gate 1 opened the track.
 * An occupation in an open track is scored exactly like its ranked card;
 * otherwise like the manual-review targeted run. Null when the occupation
 * has no usable rubric.
 */
export function checkOccupation(
  extracted: ExtractedSubjectRow[],
  ctx: Omit<ScoringContext, "occupationId" | "workExperienceBoost">,
  occupationId: string,
): OccupationCheck | null {
  const rows = extracted.map(withTermIndex);
  const full: ScoringContext = { ...ctx, workExperienceBoost: false };
  let routed: { scored: ScoredOccupation[]; gate: Gate1Decision };
  try {
    routed = scoreRoutedOccupations(rows, { ...full, occupationId });
  } catch (err) {
    if (err instanceof TelecomNeedsIct60220Error) throw err;
    return null;
  }
  let s = routed.scored[0];
  if (!s) return null;
  const track = s.track ?? null;
  const trackOpen = track !== null && openTracks(routed.gate).some((t) => t.track === track);
  if (!s.vocational && trackOpen && track !== "engineering_associate") {
    const scope = scoringScope(routed.gate, rows, ctx.qualifications ?? []);
    s = {
      ...scoreOccupation(scope.rows, s.rubric, {
        workExperienceBoost: false,
        qualifications: scope.qualifications,
        excludeDiplomaRows: true,
        priorStudyRows: ctx.priorStudyRows,
      }),
      track,
    };
  }
  const matches = dedupeMatchRows(s.matches);
  const candidate = buildCandidate(
    s.rubric,
    s.scored,
    matches,
    computeMissingSubjects(matches, s.rubric, s.vocational),
    s.unmatched.map((u) => ({
      name: u.name,
      code: u.code ?? null,
      qualification: u.qualification as QualificationType,
    })),
    { workExperienceBoost: false, workExperienceAnalysis: null },
    s,
  );
  return {
    occupationId,
    candidate,
    track,
    trackLabel: track ? TRACK_LABELS[track] : null,
    trackOpen,
    gateResult: routed.gate.result,
    continueRouting: previewContinueRouting({
      anzscoCode: candidate.anzscoCode,
      confidenceScore: candidate.confidenceScore ?? 0,
      trackOpen,
      gateResult: routed.gate.result,
      qualifications: ctx.qualifications,
    }),
  };
}

/** Read the case rows the occupation check needs (read-only). */
function loadCaseForCheck(caseId: string) {
  return prisma.case.findUnique({
    where: { id: caseId },
    include: {
      documents: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
      qualifications: { orderBy: [{ degreeLevel: "asc" }, { id: "asc" }] },
      extractedSubjects: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }] },
      fieldSources: true,
    },
  });
}

export type CheckCaseLoader = typeof loadCaseForCheck;

/**
 * Assessor check of one ANZSCO for a case: the saved subjects (no AI
 * re-extraction), the same Gate 1 / lateral-entry inputs as the assessment,
 * scored for that occupation only. Reads the case and nothing else: the
 * saved assessment, the manual-review selection and the case are untouched.
 */
export async function checkOccupationForCase(
  caseId: string,
  occupationId: string,
  load: CheckCaseLoader = loadCaseForCheck,
): Promise<OccupationCheck | null> {
  const caseRow = await load(caseId);
  if (!caseRow) throw new Error("Case not found");
  const transcripts = usableTranscripts(
    caseRow.documents,
    priorStudyDocumentIds(caseRow.fieldSources),
  );
  const lateralState = lateralStateOf(caseRow.fieldSources);
  const qualificationRows = caseRow.qualifications.map((q) => ({
    degreeLevel: String(q.degreeLevel),
    degreeTitle: q.degreeTitle ?? null,
    country: q.country ?? null,
    institution: q.institution ?? null,
    completionYear: q.completionYear ?? null,
  }));
  const docLevel = documentLevelResolver(qualificationRows);
  const saved = caseRow.extractedSubjects.map(rowFromDb);
  if (!saved.length) throw new NoSavedSubjectsError();
  // Same tagging as a saved-subjects assessment run (document level, printed period).
  const rows = applyTextPeriods(
    applyDocumentLevels(
      saved,
      transcripts.map((t) => ({ id: t.id, level: docLevel(t) })),
    ),
    transcripts,
  ).map(withTermIndex);
  const qualificationInfos = qualificationInfosFor(
    qualificationRows,
    transcripts,
    caseRow.fieldSources,
  );
  const extractionRecord = caseRow.fieldSources.find((field) => field.field === TRANSCRIPT_EXTRACTION_FIELD);
  if (partialFromSaved(extractionRecord?.extractedValue ?? null, extractionRecord?.finalValue ?? null)) {
    for (const qualification of qualificationInfos) qualification.incompleteUnitRead = true;
  }
  const lateral = lateralEntryForCase({
    infos: qualificationInfos,
    rows,
    fieldSources: caseRow.fieldSources,
    documents: caseRow.documents,
  });
  return checkOccupation(
    rows,
    {
      qualifications: qualificationInfos,
      transcriptTexts: transcripts.map((t) => t.text ?? ""),
      engineeringTitledDegree: caseRow.engineeringTitledDegree,
      lateralEntryDecided: lateralEntryDecided(lateral),
      lateralEntryConfirmed: lateralEntryConfirmed(lateral),
      priorStudyRows: priorStudyRowsFor(lateral, lateralState),
    },
    occupationId,
  );
}

/**
 * Cut a ranked list to n, keeping at least one occupation from every track
 * that was scored (the best of a missing track replaces the lowest entry of a
 * track that has more than one), then re-rank.
 */
export function cutWithTracks(list: ScoredOccupation[], n: number): ScoredOccupation[] {
  const top = list.slice(0, n);
  const tracks = [...new Set(list.map((s) => s.track).filter((t): t is Gate1TrackId => !!t))];
  for (const t of tracks) {
    if (top.some((s) => s.track === t)) continue;
    const best = list.find((s) => s.track === t);
    if (!best) continue;
    for (let i = top.length - 1; i >= 0; i--) {
      const tr = top[i]!.track;
      if (top.filter((s) => s.track === tr).length > 1) {
        top[i] = best;
        break;
      }
    }
  }
  return top.sort(compareScoredOccupations);
}

/**
 * Score rubrics best-first. Without an explicit rubric list this is the
 * routed run (Step 1 routing, academic + vocational occupations); with a list
 * only those academic rubrics are scored (no routing), as before.
 */
export function scoreAllOccupations(
  extracted: ExtractedSubjectRow[],
  rubrics?: Rubric[],
  opts: { workExperienceBoost: boolean; qualifications?: QualificationInfo[] } = {
    workExperienceBoost: false,
  },
): ScoredOccupation[] {
  if (!rubrics) return scoreRoutedOccupations(extracted, opts).scored;
  // Explicit rubric list: scored as given (no Gate 1 filter).
  const all = rubrics.map((rubric) => scoreOccupation(extracted, rubric, opts));
  all.sort(compareScoredOccupations);
  return all;
}

/**
 * Apply work-experience judgements to the whole shortlist, re-rank, then cut.
 * Cutting after the boost lets a related job lift a lower academic candidate.
 */
export type WorkJudge = (occs: ScoredOccupation[]) => Promise<OccupationWorkJudgement[]>;

/**
 * Give backfilled cards the same work-experience judgement (+4 boost when
 * related) as the judged shortlist: reuse a saved judgement for the
 * occupation, else ask `judge` for the occupations still missing one (only
 * those). Mutates `fills`; returns only the new judgements (callers decide
 * whether to save them).
 */
export async function judgeBackfill(
  fills: ScoredOccupation[],
  opts: { saved?: OccupationWorkJudgement[] | null; judge?: WorkJudge | null },
): Promise<OccupationWorkJudgement[]> {
  if (!fills.length) return [];
  const key = (code: string) => code.replace(/\s+/g, "").toLowerCase();
  const savedByCode = new Map((opts.saved ?? []).map((j) => [key(j.anzscoCode), j]));
  // Already judged in this run (shared object from the shortlist).
  const pending = fills.filter((f) => !f.workExperienceAnalysis);
  const missing = pending.filter((f) => !savedByCode.has(key(f.rubric.anzscoCode)));
  let fresh: OccupationWorkJudgement[] = [];
  if (missing.length && opts.judge) {
    try {
      fresh = await opts.judge(missing);
    } catch {
      fresh = [];
    }
  }
  const all = [...savedByCode.values(), ...fresh];
  const judged = new Set(all.map((j) => key(j.anzscoCode)));
  // No judgement available (no AI, no saved one): leave the card as it was.
  const apply = pending.filter((f) => judged.has(key(f.rubric.anzscoCode)));
  if (apply.length) applyWorkExperienceJudgements(apply, all);
  return fresh;
}

export function applyBoostAndCut(
  shortlist: ScoredOccupation[],
  judgements: OccupationWorkJudgement[],
  maxCandidates: number = assessConfig.maxCandidates,
): ScoredOccupation[] {
  const list = [...shortlist];
  applyWorkExperienceJudgements(list, judgements);
  list.sort(compareScoredOccupations);
  return cutWithTracks(list, maxCandidates);
}

/** Apply Groq judgements: re-score with boost and attach UI analysis. */
function applyWorkExperienceJudgements(
  top: ScoredOccupation[],
  judgements: OccupationWorkJudgement[],
): void {
  const byCode = new Map(
    judgements.map((j) => [j.anzscoCode.replace(/\s+/g, "").toLowerCase(), j]),
  );

  for (const occ of top) {
    const before = occ.confidenceScoreBefore || occ.scored.confidenceScore;
    const judgement = byCode.get(
      occ.rubric.anzscoCode.replace(/\s+/g, "").toLowerCase(),
    );
    const related = Boolean(judgement?.related);

    if (occ.lockScore) {
      occ.workExperienceBoost = false;
      occ.confidenceScoreBefore = before;
      occ.workExperienceAnalysis = {
        related,
        matchedJobs: related ? judgement?.matchedJobs ?? [] : [],
        analysis: related ? judgement?.analysis ?? "" : "",
        confidenceScoreBefore: before,
        confidenceScoreAfter: before,
      };
      continue;
    }

    if (occ.rescoreVocational) {
      occ.workExperienceBoost = related;
      const v = occ.rescoreVocational(related);
      occ.scored = applyLabelsFromFinalScore(v.scored);
      occ.vocational = v.detail;
    } else if (related) {
      occ.workExperienceBoost = true;
      // +4 related-work boost, then the same 96% cap as Academic Alignment.
      const cap = assessConfig.academicAlignment.scoreCap;
      occ.scored = applyLabelsFromFinalScore({
        ...occ.scored,
        confidenceScore: Math.round(Math.min(cap, before + 4) * 10) / 10,
      });
    } else {
      occ.workExperienceBoost = false;
      occ.scored = applyLabelsFromFinalScore(occ.scored);
    }

    const after = occ.scored.confidenceScore;
    occ.confidenceScoreBefore = before;
    occ.workExperienceAnalysis = {
      related,
      matchedJobs: related ? judgement?.matchedJobs ?? [] : [],
      analysis: related ? judgement?.analysis ?? "" : "",
      confidenceScoreBefore: before,
      confidenceScoreAfter: after,
    };
  }
}

/** Fields the family rules rank by. */
function rankedView(s: ScoredOccupation): RankedCandidate {
  return {
    anzscoCode: s.rubric.anzscoCode,
    recommended: s.scored.recommended,
    confidenceScore: s.scored.confidenceScore,
  };
}

/**
 * Saved results that stored only the top-N, where ET took one of those slots
 * and moved to Maybe Suitable: append the next-best matched occupation(s)
 * from a deterministic re-score of the saved subjects (nothing saved). Each
 * fill gets the same work-experience judgement and boost as a fresh run: the
 * saved judgement when there is one, else `judge` for that occupation only.
 * Candidates are then re-ranked. Returns true when candidates were added.
 */
export async function backfillCachedCandidates(
  cached: AssessmentResult,
  input: {
    rows: ExtractedSubjectRow[];
    qualifications?: QualificationInfo[];
    transcriptTexts?: string[];
    engineeringTitledDegree?: boolean | null;
    manualSelection?: ManualSelection | null;
    judge?: WorkJudge | null;
    lateralEntryDecided?: boolean;
    lateralEntryConfirmed?: boolean;
    priorStudyRows?: ExtractedSubjectRow[];
  },
): Promise<boolean> {
  const saved = cached.candidates ?? [];
  const n = assessConfig.maxCandidates;
  if (!saved.length || !input.rows.length) return false;
  // Natural primary only — selection must not change ET slot backfill (Issue 5).
  if (matchedSlotsMissing(saved, n, null) <= 0) return false;
  try {
    const { scored } = scoreWithManualSelection(
      input.rows.map(withTermIndex),
      {
        workExperienceBoost: false,
        qualifications: input.qualifications,
        transcriptTexts: input.transcriptTexts,
        engineeringTitledDegree: input.engineeringTitledDegree,
        lateralEntryDecided: input.lateralEntryDecided,
        lateralEntryConfirmed: input.lateralEntryConfirmed,
        priorStudyRows: input.priorStudyRows,
      },
      input.manualSelection,
    );
    const ranked = cutWithTracks(
      scored,
      Math.max(n, assessConfig.boostShortlist),
    );
    const fills = matchedBackfill(saved, [...ranked, ...scored], n, rankedView, null);
    if (!fills.length) return false;
    await judgeBackfill(fills, {
      saved: cached.workExperienceJudgements ?? savedCandidateJudgements(saved),
      judge: input.judge,
    });
    const priority = new Map(
      scored.map((s) => [normalizeCode(s.rubric.anzscoCode), s.trackPriority ?? 99]),
    );
    cached.candidates = rankCandidates(
      [...saved, ...fills.map(candidateFromScored)],
      (code) => priority.get(normalizeCode(code)) ?? 99,
      cached.degreeField,
    );
    return true;
  } catch {
    return false;
  }
}

/** Work judgements carried on saved cards (results saved before workExperienceJudgements). */
function savedCandidateJudgements(cands: AnzscoCandidate[]): OccupationWorkJudgement[] {
  return cands
    .filter((c) => c.workExperienceAnalysis)
    .map((c) => ({
      anzscoCode: c.anzscoCode,
      related: Boolean(c.workExperienceAnalysis!.related),
      matchedJobs: c.workExperienceAnalysis!.matchedJobs ?? [],
      analysis: c.workExperienceAnalysis!.analysis ?? "",
    }));
}

/** Re-rank backfilled candidates by score; degree-field and track rules break ties. */
export function rankCandidates(
  cands: AnzscoCandidate[],
  priorityOf: (anzscoCode: string) => number = () => 99,
  degreeField?: DegreeFieldSelection | null,
): AnzscoCandidate[] {
  return [...cands].sort((a, b) => {
    const scoreA = Math.round(a.confidenceScore * 10) / 10;
    const scoreB = Math.round(b.confidenceScore * 10) / 10;
    if (scoreA !== scoreB) return scoreB - scoreA;
    const matchA = degreeFieldMatchesCode(degreeField, a.anzscoCode);
    const matchB = degreeFieldMatchesCode(degreeField, b.anzscoCode);
    if (matchA !== matchB) return matchA ? -1 : 1;
    if (a.suggestionStatus && b.suggestionStatus) return 0;
    const p = priorityOf(a.anzscoCode) - priorityOf(b.anzscoCode);
    if (p !== 0) return p;
    if (a.confidenceScore !== b.confidenceScore) return b.confidenceScore - a.confidenceScore;
    if (a.coreMatched !== b.coreMatched) return b.coreMatched - a.coreMatched;
    return b.foundationalMatched - a.foundationalMatched;
  });
}

/** Step 4 card for a scored occupation (carries its work judgement when it has one). */
function candidateFromScored(s: ScoredOccupation): AnzscoCandidate {
  const m = dedupeMatchRows(s.matches);
  return buildCandidate(
    s.rubric,
    s.scored,
    m,
    computeMissingSubjects(m, s.rubric, s.vocational),
    s.unmatched.map((u) => ({
      name: u.name,
      code: u.code ?? null,
      qualification: u.qualification as QualificationType,
    })),
    {
      workExperienceBoost: s.workExperienceBoost,
      workExperienceAnalysis: s.workExperienceAnalysis,
    },
    s,
  );
}

function includeSelectedCandidate(
  candidates: AnzscoCandidate[],
  scored: readonly ScoredOccupation[],
  selected: AssessorSelected | null | undefined,
  checkedCandidate?: AnzscoCandidate,
): void {
  if (!selected) return;
  const scoredSelection = scored.find(
    (item) =>
      normalizeCode(item.rubric.anzscoCode) === normalizeCode(selected.anzscoCode) &&
      item.rubric.title === selected.title,
  );
  const candidate = scoredSelection
    ? candidateFromScored(scoredSelection)
    : checkedCandidate;
  if (!candidate) return;
  if (
    candidates.some(
      (item) =>
        normalizeCode(item.anzscoCode) === normalizeCode(candidate.anzscoCode) &&
        item.title === candidate.title,
    )
  ) {
    return;
  }
  candidates.push(candidate);
}

/** Engineering Technologist's own scoring (first list that has it). */
function etScored(...lists: ScoredOccupation[][]): ScoredOccupation | null {
  for (const list of lists) {
    const hit = list.find(
      (s) => normalizeCode(s.rubric.anzscoCode) === ENGINEERING_TECHNOLOGIST_CODE,
    );
    if (hit) return hit;
  }
  return null;
}

/** Engineering Technologist's own matching % when it was scored (first list that has it). */
function etOwnScore(...lists: ScoredOccupation[][]): number | null {
  return etScored(...lists)?.scored.confidenceScore ?? null;
}

/** ET's Tier 1 / 2 / 3 detail for the Maybe Suitable card (academic ET only). */
function etTiersOf(...lists: ScoredOccupation[][]): EtTierDetail | null {
  const et = etScored(...lists);
  if (!et || et.vocational || et.rubric.format !== "academic") return null;
  try {
    return etTierDetail({ rubric: et.rubric, scored: et.scored, matches: et.matches });
  } catch {
    return null;
  }
}

/** Rank by displayed score; degree-field and Gate 1 priorities break displayed-score ties. */
function compareScoredOccupations(a: ScoredOccupation, b: ScoredOccupation): number {
  const scoreA = Math.round(a.scored.confidenceScore * 10) / 10;
  const scoreB = Math.round(b.scored.confidenceScore * 10) / 10;
  if (scoreA !== scoreB) return scoreB - scoreA;
  const degreeMatchA = Boolean(a.degreeTitleMatch);
  const degreeMatchB = Boolean(b.degreeTitleMatch);
  if (degreeMatchA !== degreeMatchB) return degreeMatchA ? -1 : 1;
  if (a.telecomOrder != null && b.telecomOrder != null) {
    return a.telecomOrder - b.telecomOrder;
  }
  const pa = a.trackPriority ?? 99;
  const pb = b.trackPriority ?? 99;
  if (pa !== pb) return pa - pb;
  if (a.scored.confidenceScore !== b.scored.confidenceScore) {
    return b.scored.confidenceScore - a.scored.confidenceScore;
  }
  // Equal scores: more absolute core / foundation evidence wins.
  if (a.scored.coreMatched !== b.scored.coreMatched) {
    return b.scored.coreMatched - a.scored.coreMatched;
  }
  if (a.scored.foundationalMatched !== b.scored.foundationalMatched) {
    return b.scored.foundationalMatched - a.scored.foundationalMatched;
  }
  const detRank = (d: string) =>
    d === "verified_no_risk" ? 0 : d === "conditional" ? 1 : 2;
  const det = detRank(a.scored.determination) - detRank(b.scored.determination);
  if (det !== 0) return det;

  const coverA = a.scored.corePct * 2 + a.scored.foundationalPct;
  const coverB = b.scored.corePct * 2 + b.scored.foundationalPct;
  if (coverB !== coverA) return coverB - coverA;

  if (
    a.track !== "engineering_associate" &&
    b.track !== "engineering_associate" &&
    a.scored.tier3GateMet !== b.scored.tier3GateMet
  ) {
    return a.scored.tier3GateMet ? -1 : 1;
  }
  const byTitle = a.rubric.title.localeCompare(b.rubric.title);
  if (byTitle !== 0) return byTitle;
  return normalizeCode(a.rubric.anzscoCode).localeCompare(normalizeCode(b.rubric.anzscoCode));
}

/**
 * Gate 1 not eligible / manual review: no candidates, no scores, the gate
 * reason is the explanation (no LLM).
 */
export function gateBlockedResult(
  gate: Gate1Decision,
  extracted: ExtractedSubjectRow[],
  extraction?: ExtractionReport,
): AssessmentResult {
  return {
    anzscoCode: null,
    title: null,
    recommended: false,
    confidence: null,
    confidenceScore: 0,
    determination: "no_match",
    foundationalMatched: 0,
    foundationalExpected: 0,
    foundationalPct: 0,
    coreMatched: 0,
    coreExpected: 0,
    corePct: 0,
    tier1Outcome: null,
    tier2Outcome: null,
    tier3GateMet: false,
    workExperienceBoost: false,
    qualificationsUsed: [],
    matches: [],
    unmatched: [],
    missingSubjects: { tier1: [], tier2: [] },
    transcriptSource: {
      kind: "unknown",
      label:
        gate.result === "not_eligible"
          ? "Not scored: Gate 1 result is not eligible"
          : "Not scored: Gate 1 needs manual review",
    },
    mastersFallbackUsed: false,
    candidates: [],
    extractedSubjects: extracted,
    qualificationNotes: [],
    gate1: gate,
    explanation: gate.reason,
    ...(extraction ? { extraction } : {}),
  };
}

export function emptyNoMatch(explanation: string): AssessmentResult {
  const missingSubjects: MissingSubjectsByTier = { tier1: [], tier2: [] };
  return {
    anzscoCode: null,
    title: null,
    recommended: false,
    confidence: null,
    confidenceScore: 0,
    determination: "no_match",
    foundationalMatched: 0,
    foundationalExpected: 0,
    foundationalPct: 0,
    coreMatched: 0,
    coreExpected: 0,
    corePct: 0,
    tier1Outcome: null,
    tier2Outcome: null,
    tier3GateMet: false,
    workExperienceBoost: false,
    qualificationsUsed: [],
    matches: [],
    unmatched: [],
    missingSubjects,
    transcriptSource: {
      kind: "unknown",
      label: "Matched using: no transcript available",
    },
    mastersFallbackUsed: false,
    candidates: [],
    extractedSubjects: [],
    explanation,
  };
}

function dedupeMatchRows(matches: SubjectMatch[]): SubjectMatch[] {
  const seen = new Set<string>();
  const out: SubjectMatch[] = [];
  for (const m of matches) {
    const key = `${m.transcriptName}|${m.rubricSubject ?? ""}|${m.method}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(m);
  }
  return out;
}

/**
 * 312999 fallback (no rubric): Engineering Associate track open and no
 * specific Associate ANZSCO at 70% or more. Uses the best score per code
 * across the given lists; missing = core units (vocational) or rubric subjects.
 */
function associateFallbackOf(
  gate: Gate1Decision,
  lists: ReadonlyArray<readonly ScoredOccupation[]>,
  ctx?: { qualifications?: QualificationInfo[]; transcriptTexts?: string[] },
): AssociateFallback | null {
  const associateOpen =
    gateIsOpen(gate) && gate.tracks.some((t) => t.track === "engineering_associate" && t.open);
  if (!associateOpen) return null;
  const entries = lists.flat().map((s) => {
    let missing: string[];
    if (s.vocational) {
      missing = [...(s.vocational.missingFoundational ?? []), ...s.vocational.missingCore].map((u) =>
        `${u.code} ${u.title}`.trim(),
      );
    } else {
      const m = computeMissingSubjects(dedupeMatchRows(s.matches), s.rubric, s.vocational);
      missing = [...m.tier1, ...m.tier2];
    }
    return {
      anzscoCode: s.rubric.anzscoCode,
      title: s.rubric.title,
      confidenceScore: s.scored.confidenceScore ?? null,
      determination: s.scored.determination ?? null,
      missing,
    };
  });
  return associateFallbackFor({
    associateOpen,
    ict60220: hasIct60220(ctx?.qualifications, ctx?.transcriptTexts ?? []),
    entries,
  });
}

function computeMissingSubjects(
  matches: SubjectMatch[],
  rubric: Rubric,
  vocational?: VocationalAssessmentDetail | null,
): MissingSubjectsByTier {
  const covered = new Set(
    matches
      .filter((m) => m.rubricSubject && m.method !== "none")
      .map((m) => m.rubricSubject!),
  );
  return {
    tier1: scoringSubjects(rubric, "tier1")
      .map((s) => s.name)
      .filter((name) => !covered.has(name)),
    // A pool of core units (312311) is a list to pick from, not a list of gaps.
    tier2:
      vocational?.coreMode === "pool"
        ? []
        : scoringSubjects(rubric, "tier2")
            .map((s) => s.name)
            .filter((name) => !covered.has(name)),
  };
}

function buildTranscriptSource(
  qualificationsUsed: QualificationType[],
  poolKind: PoolKind,
  extracted: ExtractedSubjectRow[],
): TranscriptSourceInfo {
  if (poolKind === "diploma") {
    return {
      kind: "diploma",
      label: `Matched using: ${diplomaLabel(qualificationsUsed)} transcript`,
    };
  }
  const hadBachelor = extracted.some((r) => r.qualification === "bachelor");
  if (poolKind === "master" && hadBachelor) {
    return {
      kind: "master",
      label:
        "Matched using: Master's transcript (scored higher than the Bachelor's on its own)",
    };
  }
  if (poolKind === "combined") {
    return {
      kind: "master_fallback",
      label:
        "Matched using: Bachelor's and Master's subjects combined (scored higher than the Bachelor's on its own)",
    };
  }
  const hasBachelor = qualificationsUsed.includes("bachelor");
  const hasMaster = qualificationsUsed.includes("master");
  if (hasBachelor && !hasMaster) {
    return {
      kind: "bachelor",
      label: "Matched using: Bachelor's transcript",
    };
  }
  if (hasMaster && !hasBachelor) {
    return {
      kind: "master",
      label: "Matched using: Master's transcript",
    };
  }
  if (hasBachelor && hasMaster) {
    return {
      kind: "mixed",
      label: "Matched using: Bachelor's and Master's transcript subjects",
    };
  }
  return {
    kind: "unknown",
    label: "Matched using: transcript subjects (degree level not specified)",
  };
}

function diplomaLabel(levels: QualificationType[]): string {
  const names: Record<string, string> = {
    diploma: "Diploma",
    advanced_diploma: "Advanced Diploma",
    associate_degree: "Associate Degree",
  };
  const found = levels.filter((l) => names[l]).map((l) => names[l]!);
  return found.length ? found.join(" / ") : "Diploma-level";
}

function buildSubjectCatalog(rubric: Rubric): AnzscoCandidate["subjectCatalog"] {
  const out: AnzscoCandidate["subjectCatalog"] = [];
  for (const tier of ["tier1", "tier2"] as const) {
    for (const s of rubric.tiers[tier].subjects) {
      if (
        s.category === "catchAll" ||
        s.category === "contextual" ||
        s.name === "Others"
      ) {
        continue;
      }
      out.push({
        name: s.name,
        tier,
        category: s.category,
        variants: s.variants ?? [],
      });
    }
  }
  return out;
}

function buildCandidate(
  rubric: Rubric,
  scored: {
    foundationalMatched: number;
    foundationalExpected: number;
    foundationalPct: number;
    coreMatched: number;
    coreExpected: number;
    corePct: number;
    tier3GateMet: boolean;
    confidence: ScoreResult["confidence"];
    confidenceScore: number;
    determination: ScoreResult["determination"];
    recommended: boolean;
    qualificationNotes?: string[];
    qualificationCapped?: boolean;
    tier1Outcome?: ScoreResult["tier1Outcome"];
    tier2Outcome?: ScoreResult["tier2Outcome"];
    bandDetermination?: ScoreResult["bandDetermination"];
    gateDowngraded?: boolean;
    routeCapped?: boolean;
    capstoneApplies?: boolean;
    fieldMismatchPenalty?: number;
    fieldMismatchReason?: string;
  },
  matches: SubjectMatch[],
  missingSubjects: MissingSubjectsByTier,
  unmatched: AnzscoCandidate["unmatched"],
  work?: {
    workExperienceBoost?: boolean;
    workExperienceAnalysis?: WorkExperienceCandidateAnalysis | null;
  },
  occ?: {
    vocational?: VocationalAssessmentDetail | null;
    finalProject?: FinalProjectEvidence | null;
    track?: Gate1TrackId;
    suggestionStatus?: TelecomSuggestionStatus;
    draftspersonPath?: DraftspersonPath | null;
  },
): AnzscoCandidate {
  const vocational = occ?.vocational ?? null;
  return {
    anzscoCode: rubric.anzscoCode,
    title: rubric.title,
    foundationalMatched: scored.foundationalMatched,
    foundationalExpected: scored.foundationalExpected,
    foundationalPct: scored.foundationalPct,
    coreMatched: scored.coreMatched,
    coreExpected: scored.coreExpected,
    corePct: scored.corePct,
    tier3GateMet: scored.tier3GateMet,
    confidence: scored.confidence,
    confidenceScore: scored.confidenceScore,
    determination: scored.determination,
    recommended: scored.recommended,
    workExperienceBoost: work?.workExperienceBoost ?? false,
    workExperienceAnalysis: work?.workExperienceAnalysis ?? null,
    matches,
    missingSubjects,
    unmatched,
    subjectCatalog: buildSubjectCatalog(rubric),
    qualificationNotes: [
      ...(scored.qualificationNotes ?? []),
      ...(occ?.draftspersonPath?.note ? [occ.draftspersonPath.note] : []),
    ],
    qualificationCapped: scored.qualificationCapped ?? false,
    assessmentFlow: vocational ? "vocational_units" : "academic",
    tier1Outcome: vocational && !vocational.foundationalTotal ? null : scored.tier1Outcome ?? null,
    tier2Outcome: scored.tier2Outcome ?? null,
    bandDetermination: scored.bandDetermination,
    gateDowngraded: scored.gateDowngraded ?? false,
    routeCapped: scored.routeCapped ?? false,
    vocational,
    finalProjectTitle: occ?.finalProject?.title ?? null,
    ...(occ?.track ? { track: occ.track } : {}),
    ...(occ?.suggestionStatus ? { suggestionStatus: occ.suggestionStatus } : {}),
    ...(occ?.draftspersonPath ? { draftspersonPath: occ.draftspersonPath } : {}),
    ...(scored.capstoneApplies != null ? { capstoneApplies: scored.capstoneApplies } : {}),
    ...(scored.fieldMismatchPenalty != null
      ? {
          fieldMismatchPenalty: scored.fieldMismatchPenalty,
          fieldMismatchReason: scored.fieldMismatchReason ?? null,
        }
      : {}),
  };
}

function telecomOccupation(
  card: ReturnType<typeof scoreTelecomGroup>[number],
  ctx: ScoringContext,
): ScoredOccupation {
  return {
    rubric: card.rubric,
    scored: card.scored,
    matches: card.matches,
    unmatched: card.unmatched,
    qualificationsUsed: ["advanced_diploma"],
    mastersFallbackUsed: false,
    poolKind: "diploma",
    qualificationCheck: { capAtConditional: false, notes: card.scored.qualificationNotes },
    poolRows: [],
    workExperienceBoost: ctx.workExperienceBoost,
    confidenceScoreBefore: card.scored.confidenceScore,
    workExperienceAnalysis: null,
    telecomOrder: card.order,
    suggestionStatus: card.status,
    lockScore: true,
  };
}

/** Pure scoring path for unit tests (no DB / LLM). Scores all academic occupations by default. */
export function assessExtractedSubjects(
  extracted: ExtractedSubjectRow[],
  opts?: {
    workExperienceBoost?: boolean;
    occupationId?: string;
    /** Case qualifications (level + title) for routing and the Step 1 check. */
    qualifications?: QualificationInfo[];
    /** Raw transcript texts (unit-code scan for vocational occupations). */
    transcriptTexts?: string[];
    /** Step 2 checkbox: assessor confirmed an engineering-titled degree. */
    engineeringTitledDegree?: boolean | null;
    /** Assessor-selected occupation (used only when Gate 1 = manual review). */
    manualSelection?: ManualSelection | null;
    /** Lateral-entry check decided (Route 2 / 3). */
    lateralEntryDecided?: boolean;
    /** Lateral entry confirmed (Route 3). */
    lateralEntryConfirmed?: boolean;
    /** Lateral entry Route 3: earlier-study rows. */
    priorStudyRows?: ExtractedSubjectRow[];
    /** Continue with this ANZSCO after a check (lock even when Gate 1 is open). */
    userSelectedContinue?: boolean;
    /** Verify details: send an unreadable programme duration to manual review. */
    durationManualReview?: boolean;
  },
): AssessmentResult {
  // Work-experience boost (opts, tests) is applied in scoring, before the cut.
  const normalised = normalizeExtractedSubjects(extracted);
  const { scored: scoredAll, gate, assessorSelected, degreeField } = scoreWithManualSelection(
    normalised.map(withTermIndex),
    {
      workExperienceBoost: opts?.workExperienceBoost ?? false,
      qualifications: opts?.qualifications,
      transcriptTexts: opts?.transcriptTexts,
      occupationId: opts?.occupationId,
      engineeringTitledDegree: opts?.engineeringTitledDegree,
      lateralEntryDecided: opts?.lateralEntryDecided,
      lateralEntryConfirmed: opts?.lateralEntryConfirmed,
      priorStudyRows: opts?.priorStudyRows,
      userSelectedContinue: opts?.userSelectedContinue || opts?.manualSelection?.source === "user",
      durationManualReview: opts?.durationManualReview,
    },
    opts?.manualSelection,
  );
  if (
    gate.advancedDiplomaCredit ||
    gate.durationUncertain ||
    gate.durationUnknown ||
    (!gateIsOpen(gate) && !opts?.occupationId && !assessorSelected)
  ) {
    return gateBlockedResult(gate, extracted);
  }
  const top = cutWithTracks(scoredAll, assessConfig.maxCandidates);
  const winner = top[0];
  if (!winner) {
    return emptyNoMatch("No academic ANZSCO rubrics available to assess.");
  }
  // ET moved to Maybe Suitable: keep primary + (N − 1) matched alternatives.
  const shown = [
    ...top,
    ...matchedBackfill(
      top.map(rankedView),
      scoredAll,
      assessConfig.maxCandidates,
      rankedView,
      null,
    ),
  ];

  const deduped = dedupeMatchRows(winner.matches);
  const unmatchedRows = winner.unmatched.map((u) => ({
    name: u.name,
    code: u.code ?? null,
    qualification: u.qualification as QualificationType,
  }));
  const missingSubjects = computeMissingSubjects(deduped, winner.rubric, winner.vocational);
  const transcriptSource = winner.vocational
    ? VOCATIONAL_SOURCE
    : buildTranscriptSource(winner.qualificationsUsed, winner.poolKind, extracted);
  // Test / injected path: the boost (when asked) is already in the scores;
  // no work judgement is made here.
  const candidates = shown.map(candidateFromScored);

  const result: AssessmentResult = {
    anzscoCode: winner.scored.anzscoCode,
    title: winner.scored.title,
    recommended: winner.scored.recommended,
    confidence: winner.scored.confidence,
    confidenceScore: winner.scored.confidenceScore,
    determination: winner.scored.determination,
    foundationalMatched: winner.scored.foundationalMatched,
    foundationalExpected: winner.scored.foundationalExpected,
    foundationalPct: winner.scored.foundationalPct,
    coreMatched: winner.scored.coreMatched,
    coreExpected: winner.scored.coreExpected,
    corePct: winner.scored.corePct,
    tier1Outcome:
      winner.vocational && !winner.vocational.foundationalTotal ? null : winner.scored.tier1Outcome,
    tier2Outcome: winner.scored.tier2Outcome,
    tier3GateMet: winner.scored.tier3GateMet,
    workExperienceBoost: opts?.workExperienceBoost ?? false,
    qualificationsUsed: winner.qualificationsUsed,
    matches: deduped,
    unmatched: unmatchedRows,
    missingSubjects,
    transcriptSource,
    mastersFallbackUsed: winner.mastersFallbackUsed,
    candidates,
    extractedSubjects: normalised,
    qualificationNotes: winner.scored.qualificationNotes,
    gate1: gate,
    assessmentFlow: winner.vocational ? "vocational_units" : "academic",
    bandDetermination: winner.scored.bandDetermination,
    explanation: "",
    qualificationEvidence: buildQualificationEvidence(winner, gate),
    finalProjectTitle: winner.finalProject?.title ?? null,
    ...(assessorSelected ? { assessorSelected } : {}),
    degreeField,
  };
  withQualificationYear(result, opts?.qualifications);
  result.familyAdjustment = familyAdjustmentForResult(
    { ...result, assessorSelected: undefined },
    etOwnScore(scoredAll),
    etTiersOf(scoredAll),
    etPreciseOwnMatchPct(result, opts?.qualifications),
  );
  const checkedSelection =
    assessorSelected &&
    !scoredAll.some(
      (item) =>
        normalizeCode(item.rubric.anzscoCode) === normalizeCode(assessorSelected.anzscoCode) &&
        item.rubric.title === assessorSelected.title,
    )
      ? checkOccupation(
          normalised,
          {
            qualifications: opts?.qualifications,
            transcriptTexts: opts?.transcriptTexts,
            engineeringTitledDegree: opts?.engineeringTitledDegree,
            lateralEntryDecided: opts?.lateralEntryDecided,
            lateralEntryConfirmed: opts?.lateralEntryConfirmed,
            priorStudyRows: opts?.priorStudyRows,
          },
          assessorSelected.occupationId,
        )?.candidate
      : undefined;
  includeSelectedCandidate(result.candidates!, scoredAll, assessorSelected, checkedSelection);
  syncEtFinalScoreToOccupation(result);
  sortCandidatesByDisplayedScore(result);
  if (!opts?.occupationId) {
    const fallback = associateFallbackOf(gate, [scoredAll, shown], opts);
    if (fallback) result.associateFallback = fallback;
  }

  applyWorkflowRouting(result, {
    qualifications: opts?.qualifications,
    userSelected: assessorSelected?.source === "user",
  });

  if (!result.recommended) {
    result.anzscoCode = null;
    result.title = null;
    result.determination = "no_match";
    result.confidence = null;
  }

  result.explanation = buildExplanationFallback(result);
  return result;
}

/** Async refine helper kept for optional LLM match on a single occupation. */
export async function scoreOccupationWithLlm(
  extracted: ExtractedSubjectRow[],
  rubric: Rubric,
  opts: {
    workExperienceBoost: boolean;
    deadlineMs?: number;
    /** Rows to score (default: the best pool chosen by the sync scorer). */
    pool?: ExtractedSubjectRow[];
    qualifications?: QualificationInfo[];
    excludeDiplomaRows?: boolean;
    priorStudyRows?: ExtractedSubjectRow[];
  },
): Promise<ScoredOccupation> {
  const sync = scoreOccupation(extracted, rubric, {
    workExperienceBoost: opts.workExperienceBoost,
    qualifications: opts.qualifications,
    excludeDiplomaRows: opts.excludeDiplomaRows,
    priorStudyRows: opts.priorStudyRows,
  });
  const pool = opts.pool ?? sync.poolRows;
  const qualificationsUsed = qualificationsOf(pool);
  const matchResult = await matchSubjects(pool, flattenRubricSubjects(rubric), {
    useLlm: true,
    deadlineMs: opts.deadlineMs,
    occupationTitle: rubric.title,
    anzscoCode: rubric.anzscoCode,
    ...matchOptionsForRubric(rubric),
  });
  const gate = preferFinalYearGate(matchResult.matches, pool, gateNameOf(rubric));
  gate.matches = withPriorStudy(gate.matches, sync.poolKind, opts.priorStudyRows, rubric);
  const qualificationCheck = checkQualification(rubric, qualificationsUsed, opts.qualifications ?? []);
  const scored = scoreAssessment({
    matches: gate.matches,
    qualificationsUsed,
    workExperienceBoost: opts.workExperienceBoost,
    rubric,
    qualificationCheck,
    applyCapstone: capstoneApplies(rubric, trackForAnzsco(rubric.anzscoCode)),
    ...alignmentInputs(rubric.anzscoCode, opts.qualifications),
  });
  return {
    ...sync,
    scored,
    finalProject: gate.finalProject,
    matches: gate.matches,
    unmatched: matchResult.unmatched,
    qualificationsUsed,
    qualificationCheck,
    poolRows: pool,
    confidenceScoreBefore: scored.confidenceScore,
  };
}

// ---------------------------------------------------------------------------
// Helpers: deterministic ordering, cache keys
// ---------------------------------------------------------------------------

function withoutTimestamps<T extends Record<string, unknown>>(row: T) {
  const { createdAt: _c, updatedAt: _u, ...rest } = row as Record<string, unknown>;
  void _c;
  void _u;
  return rest;
}

/** Config values that change scoring/ranking (timeouts excluded). */
export function scoringConfigFingerprint() {
  return {
    fuzzyThreshold: assessConfig.fuzzyThreshold,
    llmUnclearMatches: assessConfig.llmUnclearMatches,
    llmWorkExperience: assessConfig.llmWorkExperience,
    flagPlusMediumRisk: assessConfig.flagPlusMediumRisk,
    missingTier3Action: assessConfig.missingTier3Action,
    maxCandidates: assessConfig.maxCandidates,
    boostShortlist: assessConfig.boostShortlist,
    coverage: assessConfig.coverage,
    minConfidence: assessConfig.minConfidence,
    academicAlignment: assessConfig.academicAlignment,
    fieldMatchPenaltyPp: assessConfig.fieldMatchPenaltyPp,
    evidence: evidenceConfigFingerprint(),
    engine: "assess-v5-gate1",
  };
}

