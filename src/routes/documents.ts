import type { FastifyPluginAsync } from "fastify";
import { DegreeLevel, DocumentType } from "@prisma/client";
import { config } from "../config.js";
import { deleteBlob, loadBlob, sha256, storeBlob } from "../lib/blob.js";
import { detectFormatFromBytes } from "../lib/formats.js";
import { prisma } from "../lib/prisma.js";
import { getExtractQueue, getOcrQueue, ocrJobId } from "../lib/queues.js";
import { checkRateLimit } from "../lib/rateLimit.js";
import {
  documentInSlot,
  needsReextract,
  readySibling,
  reextractJobId,
} from "../lib/documentSlot.js";
import { isUniqueViolation } from "../lib/publicError.js";
import { markReadsStale } from "../workers/extract.js";
import { PRIOR_STUDY_ROLE } from "../assess/lateralEntry.js";
import {
  addPriorStudyDocument,
  isPriorStudyDocument,
  removePriorStudyDocument,
  watchPriorStudyDocument,
} from "../assess/lateralEntryStore.js";

const DEGREE_LEVELS = new Set<string>(Object.values(DegreeLevel));

// A document row is visible before Redis stores its bytes and accepts the job.
// Never leave it looking queued if that handoff fails.
async function queueUpload(documentId: string, submit: () => Promise<void>) {
  try {
    await submit();
  } catch (err) {
    await prisma.document.updateMany({
      where: { id: documentId, status: "QUEUED" },
      data: { status: "FAILED", error: "Could not start extraction. Use Retry." },
    });
    throw Object.assign(new Error("Could not start extraction. Check the file status and use Retry.", { cause: err }), {
      statusCode: 503,
    });
  }
}

function fieldValue(
  fields: Record<string, { value?: string } | Array<{ value?: string }> | undefined>,
  ...keys: string[]
): string {
  for (const key of keys) {
    const t = fields[key];
    if (!t) continue;
    if (Array.isArray(t)) return String(t[0]?.value ?? "");
    return String(t.value ?? "");
  }
  return "";
}

function parseDegreeLevel(raw: string): DegreeLevel | null {
  const normalized = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (!normalized) return null;
  // Accept UI labels: "Advanced Diploma" → advanced_diploma
  if (DEGREE_LEVELS.has(normalized)) return normalized as DegreeLevel;
  return null;
}

export const documentRoutes: FastifyPluginAsync = async (app) => {
  app.post("/cases/:id/documents", async (req, reply) => {
    const { id: caseId } = req.params as { id: string };
    const caseRow = await prisma.case.findFirst({
      where: { id: caseId, clientId: req.clientId },
    });
    if (!caseRow) return reply.code(404).send({ error: "Case not found" });

    const rl = await checkRateLimit(
      `upload:${req.clientId}`,
      config.uploadsPerMinute,
    );
    if (!rl.ok) {
      return reply.code(429).send({ error: "Upload rate limit exceeded" });
    }

    const inFlight = await prisma.document.count({
      where: {
        caseId,
        status: { in: ["QUEUED", "EXTRACTING"] },
      },
    });
    if (inFlight >= config.maxInFlightJobsPerCase) {
      return reply
        .code(429)
        .send({ error: "Too many jobs in flight for this case" });
    }

    const query = req.query as { type?: string; degreeLevel?: string; role?: string };
    // Earlier study's transcript (lateral entry): kept apart from the
    // bachelor's own transcripts and never changes the saved reads.
    const priorStudy = String(query.role ?? "") === PRIOR_STUDY_ROLE;
    const queryType = String(query.type ?? "").toUpperCase();
    const queryDegreeLevel = String(query.degreeLevel ?? "");

    const file = await req.file();
    if (!file) {
      return reply.code(400).send({ error: "No file uploaded" });
    }

    const fields = file.fields as Record<
      string,
      { value?: string } | Array<{ value?: string }> | undefined
    >;
    const typeRaw = (
      queryType || fieldValue(fields, "type", "documentType", "docType")
    ).toUpperCase();
    if (!["CV", "TRANSCRIPT", "CERTIFICATE"].includes(typeRaw)) {
      return reply
        .code(400)
        .send({ error: "type must be CV, Transcript, or Certificate" });
    }
    const type = typeRaw as DocumentType;

    const degreeLevelRaw =
      queryDegreeLevel || fieldValue(fields, "degreeLevel", "degree_level");
    let degreeLevel: DegreeLevel | null = parseDegreeLevel(degreeLevelRaw);

    if (type === "CV") {
      if (degreeLevelRaw.trim()) {
        return reply.code(400).send({
          error: "degreeLevel must be omitted for CV uploads",
        });
      }
      degreeLevel = null;
    } else {
      // TRANSCRIPT / CERTIFICATE require a selected degree level
      if (!degreeLevel) {
        return reply.code(400).send({
          error:
            "degreeLevel is required for Transcript and Certificate (diploma | advanced_diploma | bachelor | master | phd)",
        });
      }
      const selected = caseRow.selectedDegreeLevels ?? [];
      if (!selected.includes(degreeLevel)) {
        return reply.code(400).send({
          error: `degreeLevel "${degreeLevel}" is not in this case's selectedDegreeLevels`,
          selectedDegreeLevels: selected,
        });
      }
    }
    if (priorStudy && (type !== "TRANSCRIPT" || degreeLevel !== "bachelor")) {
      return reply.code(400).send({
        error: "Earlier-study uploads must be a transcript for the bachelor",
      });
    }

    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of file.file) {
      total += chunk.length;
      if (total > config.maxUploadBytes) {
        return reply
          .code(400)
          .send({ error: "File exceeds the 10 MB size limit" });
      }
      chunks.push(Buffer.from(chunk));
    }
    const bytes = Buffer.concat(chunks);
    if (!bytes.length) {
      return reply.code(400).send({ error: "Empty file" });
    }

    const format = detectFormatFromBytes(bytes);
    if (!format) {
      return reply.code(400).send({
        error:
          "Unrecognized file content. Accepted formats: PDF, PNG, JPG, DOCX (validated by magic bytes, not extension)",
      });
    }

    const hash = sha256(bytes);

    // CV stays singular — replace prior CV(s). Transcript/certificate keep
    // multiple ordered files per degree level (multi-page photos).
    if (type === "CV") {
      const previous = await prisma.document.findMany({
        where: { caseId, type: "CV" },
        select: { id: true },
      });
      if (previous.length) {
        const ids = previous.map((d) => d.id);
        await prisma.document.deleteMany({ where: { id: { in: ids } } });
        await Promise.all(ids.map((id) => deleteBlob(id).catch(() => undefined)));
      }
    }

    // Same bytes in this slot are the existing document. The same bytes in
    // another slot (Certificate, then Transcript) are stored again for that slot.
    const sameHash = await prisma.document.findMany({
      where: { caseId, sha256: hash },
    });
    const slot = { type, degreeLevel, sha256: hash };
    if (type !== "CV") {
      const sameSlot = documentInSlot(sameHash, slot);
      if (sameSlot && needsReextract(sameSlot)) {
        const requeued = await prisma.document.update({
          where: { id: sameSlot.id },
          data: { status: "QUEUED", error: null, text: null, extractionMethod: null, ocrConfidence: null },
        });
        await queueUpload(sameSlot.id, async () => {
          await storeBlob(sameSlot.id, bytes);
          await getExtractQueue().add(
            "extract",
            { documentId: sameSlot.id },
            { jobId: reextractJobId(sameSlot.id) },
          );
        });
        if (priorStudy) watchPriorStudyDocument(caseId, sameSlot.id);
        return reply.code(200).send({ documentId: requeued.id, document: requeued, duplicate: true });
      }
      if (sameSlot) {
        return reply.code(200).send({ documentId: sameSlot.id, document: sameSlot, duplicate: true });
      }
    }
    const ready = type === "CV" ? null : readySibling(sameHash, slot);

    let doc;
    try {
      doc = await prisma.document.create({
        data: {
          caseId,
          type,
          degreeLevel,
          originalName: file.filename || `upload.${format.toLowerCase()}`,
          format,
          sha256: hash,
          status: ready ? "DONE" : "QUEUED",
          text: ready?.text ?? null,
          extractionMethod: ready?.extractionMethod ?? null,
          ocrConfidence: ready?.ocrConfidence ?? null,
        },
      });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const raced = await prisma.document.findFirst({
        where: { caseId, type, degreeLevel, sha256: hash },
      });
      if (!raced) throw err;
      return reply.code(200).send({ documentId: raced.id, document: raced, duplicate: true });
    }

    await queueUpload(doc.id, async () => {
      if (priorStudy) await addPriorStudyDocument(caseId, doc.id);
      await storeBlob(doc.id, bytes);
      if (!priorStudy) await markReadsStale(caseId);
      if (ready) return;
      if (format === "PNG" || format === "JPG") {
        await getOcrQueue().add("ocr", { documentId: doc.id }, { jobId: ocrJobId(doc.id) });
      } else {
        await getExtractQueue().add("extract", { documentId: doc.id }, { jobId: doc.id });
      }
      // Read the earlier study's subjects as soon as the file is processed.
      if (priorStudy) watchPriorStudyDocument(caseId, doc.id);
    });

    return reply.code(201).send({ documentId: doc.id, document: doc });
  });

  app.post("/cases/:id/documents/:docId/retry", async (req, reply) => {
    const { id: caseId, docId } = req.params as { id: string; docId: string };
    const caseRow = await prisma.case.findFirst({
      where: { id: caseId, clientId: req.clientId },
    });
    if (!caseRow) return reply.code(404).send({ error: "Case not found" });

    const doc = await prisma.document.findFirst({
      where: { id: docId, caseId },
    });
    if (!doc) return reply.code(404).send({ error: "Document not found" });
    if (doc.status === "DONE" && doc.text?.trim()) {
      return { document: doc };
    }

    const bytes = await loadBlob(docId);
    if (!bytes) {
      return reply.code(409).send({
        error: "This file expired. Upload it again.",
      });
    }

    const updated = await prisma.document.update({
      where: { id: docId },
      data: { status: "QUEUED", error: null },
    });
    await queueUpload(docId, async () => {
      await getExtractQueue().add(
        "extract",
        { documentId: docId },
        { jobId: reextractJobId(docId) },
      );
    });
    return { document: updated };
  });

  app.delete("/cases/:id/documents/:docId", async (req, reply) => {
    const { id: caseId, docId } = req.params as {
      id: string;
      docId: string;
    };
    const caseRow = await prisma.case.findFirst({
      where: { id: caseId, clientId: req.clientId },
    });
    if (!caseRow) return reply.code(404).send({ error: "Case not found" });

    const doc = await prisma.document.findFirst({
      where: { id: docId, caseId },
    });
    if (!doc) return reply.code(404).send({ error: "Document not found" });

    const priorStudyDoc = await isPriorStudyDocument(caseId, docId);
    await prisma.document.delete({ where: { id: docId } });
    if (priorStudyDoc) await removePriorStudyDocument(caseId, docId);
    else await markReadsStale(caseId);
    return { ok: true };
  });
};
