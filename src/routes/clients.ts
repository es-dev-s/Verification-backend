import type { FastifyPluginAsync } from "fastify";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import {
  highestDegree,
  resolveClientName,
  resolveOccupation,
  snippet,
  verificationOf,
  type ClientFilter,
} from "../lib/clientSummary.js";
import { deleteBlob } from "../lib/blob.js";
import { CLIENT_NAME_FIELD } from "../lib/clientName.js";
import { FIELD_OF_STUDY_FIELD } from "../assess/awardDetails.js";
import { caseBusinessDegree } from "../assess/businessDegree.js";
import { durationUnknownOfResult } from "../assess/durationUncertain.js";
import { manualReviewReason } from "../assess/workflowRouting.js";
import { prisma } from "../lib/prisma.js";
import { getExtractQueue, getOcrQueue, ocrJobId } from "../lib/queues.js";
import { withCurrentScoring } from "../risk/scoreRisk.js";
import type { RiskAssessmentResult } from "../risk/schemas.js";
import type { Gate1Decision, WorkflowRouting } from "../assess/schemas.js";

/**
 * Clients list (one row per case for this browser's client id). Read-only:
 * derived from Case, Qualification, Document, Assessment and CaseReview.
 * Blank cases (no documents and no assessment) are left out — the engine
 * creates one on every fresh load.
 */

const MAX_CLIENTS = 300;

/**
 * Saved risk with the current overall score and category (same bands as Step 5;
 * read-only). Rows too incomplete to re-score are shown as saved.
 */
function currentRisk(risk: StoredRisk | null): StoredRisk | null {
  if (!risk || typeof (risk as { corePct?: unknown }).corePct !== "number") return risk;
  try {
    const r = withCurrentScoring(risk as unknown as RiskAssessmentResult);
    return { ...risk, riskLevel: r.riskLevel, overallPct: r.overallPct };
  } catch {
    return risk;
  }
}

const clientsQuery = z.object({
  // "verified" is kept as an alias for "approved" (older links).
  status: z
    .enum(["all", "approved", "rejected", "unverified", "verified"])
    .default("all")
    .transform((v): ClientFilter => (v === "verified" ? "approved" : v)),
});

type StoredRisk = {
  anzscoCode?: string | null;
  title?: string | null;
  riskLevel?: string | null;
  overallPct?: number | null;
};

type StoredAssessmentJson = {
  title?: string | null;
  risk?: StoredRisk | null;
  gate1?: Gate1Decision;
  workflowRouting?: WorkflowRouting;
} | null;

type ReviewRow = {
  caseId: string;
  status: string;
  comment: string | null;
  reviewedAt: Date;
};

async function loadReviews(
  caseIds: string[],
): Promise<{ available: boolean; byCase: Map<string, ReviewRow> }> {
  const byCase = new Map<string, ReviewRow>();
  if (!caseIds.length) return { available: true, byCase };
  try {
    const rows = await prisma.caseReview.findMany({
      where: { caseId: { in: caseIds } },
      select: { caseId: true, status: true, comment: true, reviewedAt: true },
    });
    for (const r of rows) byCase.set(r.caseId, r);
    return { available: true, byCase };
  } catch (err) {
    // CaseReview migration not applied yet → everyone is unverified.
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      (err.code === "P2021" || err.code === "P2022")
    ) {
      return { available: false, byCase };
    }
    throw err;
  }
}

export const clientRoutes: FastifyPluginAsync = async (app) => {
  app.get("/clients", async (req, reply) => {
    const parsed = clientsQuery.safeParse(req.query ?? {});
    if (!parsed.success) {
      return reply
        .code(400)
        .send({ error: "status must be all, approved, rejected or unverified" });
    }
    const filter: ClientFilter = parsed.data.status;

    const cases = await prisma.case.findMany({
      where: {
        clientId: req.clientId,
        OR: [{ documents: { some: {} } }, { assessment: { isNot: null } }],
      },
      orderBy: { createdAt: "desc" },
      take: MAX_CLIENTS,
      select: {
        id: true,
        createdAt: true,
        updatedAt: true,
        targetOccupation: true,
        selectedDegreeLevels: true,
        engineeringTitledDegree: true,
        qualifications: {
          select: { degreeLevel: true, degreeTitle: true, institution: true },
        },
        documents: {
          orderBy: { createdAt: "asc" },
          select: { type: true, originalName: true },
        },
        assessment: { select: { anzscoCode: true, resultJson: true } },
        // Stored client name (CV or transcript text; see lib/clientName.ts)
        // and the field of study per level (business-degree flag).
        fieldSources: {
          where: {
            OR: [
              { field: CLIENT_NAME_FIELD, degreeLevel: null },
              { field: FIELD_OF_STUDY_FIELD },
            ],
          },
          orderBy: { id: "asc" },
          select: { field: true, degreeLevel: true, finalValue: true },
        },
      },
    });

    const reviews = await loadReviews(cases.map((c) => c.id));

    const rows = cases.map((c) => {
      const json = (c.assessment?.resultJson ?? null) as StoredAssessmentJson;
      const advancedDiplomaCredit = json?.gate1?.advancedDiplomaCredit;
      const reviewReason = manualReviewReason(json);
      const risk = reviewReason ? null : currentRisk(json?.risk ?? null);
      const occupation = advancedDiplomaCredit ? resolveOccupation({}) : resolveOccupation({
        riskCode: risk?.anzscoCode,
        riskTitle: risk?.title,
        targetOccupation: c.targetOccupation,
        assessmentCode: c.assessment?.anzscoCode,
        assessmentTitle: json?.title,
      });
      const degree = highestDegree(c.qualifications, c.selectedDegreeLevels);
      const businessDegree = caseBusinessDegree({
        resultJson: c.assessment?.resultJson,
        qualifications: c.qualifications,
        fieldsOfStudy: new Map(
          c.fieldSources
            .filter((f) => f.field === FIELD_OF_STUDY_FIELD && f.degreeLevel)
            .map((f) => [String(f.degreeLevel), f.finalValue]),
        ),
        engineeringTitledDegree: c.engineeringTitledDegree,
      });
      const clientName = resolveClientName({
        caseId: c.id,
        storedName: c.fieldSources.find((f) => f.field === CLIENT_NAME_FIELD)?.finalValue,
        cvFileName: c.documents.find((d) => d.type === "CV")?.originalName,
        firstFileName: c.documents[0]?.originalName,
      });
      const review = reviews.byCase.get(c.id) ?? null;
      return {
        caseId: c.id,
        name: clientName.name,
        nameSource: clientName.source,
        anzscoCode: occupation.anzscoCode,
        occupation: occupation.title,
        degreeLevel: degree.degreeLevel,
        degreeLabel: degree.degreeLabel,
        degreeTitle: degree.degreeTitle,
        institution: degree.institution,
        riskLevel: risk?.riskLevel ?? null,
        overallPct:
          typeof risk?.overallPct === "number" && Number.isFinite(risk.overallPct)
            ? risk.overallPct
            : null,
        documentCount: c.documents.length,
        manualReview: Boolean(
          reviewReason || businessDegree || json?.gate1?.durationUncertain || durationUnknownOfResult(json),
        ),
        workflowRouting: json?.workflowRouting ?? null,
        businessDegree,
        durationUncertain: json?.gate1?.durationUncertain ?? null,
        durationUnknown: durationUnknownOfResult(json),
        verification: verificationOf(review?.status),
        reviewStatus: review?.status ?? null,
        reviewComment: snippet(review?.comment),
        reviewedAt: review?.reviewedAt ?? null,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
      };
    });

    const counts = {
      all: rows.length,
      approved: rows.filter((r) => r.verification === "approved").length,
      rejected: rows.filter((r) => r.verification === "rejected").length,
      unverified: rows.filter((r) => r.verification === "unverified").length,
    };
    return {
      status: filter,
      counts,
      reviewsAvailable: reviews.available,
      clients:
        filter === "all" ? rows : rows.filter((r) => r.verification === filter),
    };
  });

  /**
   * Delete a client (= one case) and everything attached to it. Every child
   * table (Document, ExtractedSubject, ReadJob, ExperienceRow, Qualification,
   * FieldSource, Assessment, CareerEpisode incl. file bytes, CaseReview) has
   * ON DELETE CASCADE to Case, so one owned delete removes it all atomically.
   */
  app.delete("/cases/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const owned = await prisma.case.findFirst({
      where: { id, clientId: req.clientId },
      select: { id: true, documents: { select: { id: true } } },
    });
    if (!owned) return reply.code(404).send({ error: "Case not found" });

    const deleted = await prisma.case.deleteMany({
      where: { id, clientId: req.clientId },
    });
    if (!deleted.count) return reply.code(404).send({ error: "Case not found" });

    // Best effort: drop pending upload bytes and queued extract jobs (jobId = document id).
    // Both expire on their own, so failures here are ignored.
    const docIds = owned.documents.map((d) => d.id);
    await Promise.all(
      docIds.flatMap((docId) => [
        deleteBlob(docId).catch(() => undefined),
        getExtractQueue()
          .remove(docId)
          .catch(() => undefined),
        getOcrQueue()
          .remove(ocrJobId(docId))
          .catch(() => undefined),
      ]),
    );

    return reply.code(204).send();
  });
};
