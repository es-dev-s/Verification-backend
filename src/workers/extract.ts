import { File } from "node:buffer";
import { Agent, FormData, fetch as undiciFetch } from "undici";
import { config } from "../config.js";
import { deleteBlob, loadBlob } from "../lib/blob.js";
import { formatToExt, formatToMime } from "../lib/formats.js";
import { prisma } from "../lib/prisma.js";
import { correctOcrEducationText } from "../parse/ocrCorrect.js";
import { ensureClientNameFromCv } from "../lib/clientName.js";
import type { DocumentFormat } from "@prisma/client";
import { LATERAL_FIELD, priorStudyDocumentIds } from "../assess/lateralEntry.js";
import { getOcrQueue, ocrJobId } from "../lib/queues.js";
import { extractWithRetry } from "./extractRetry.js";
import {
  decideExtractStep,
  isMissingFastExtractRoute,
  shouldStartFastExtract,
  shouldStartOcrExtract,
} from "./extractRoute.js";

export type ExtractorResult = {
  ok: boolean;
  needs_ocr?: boolean;
  raw_text?: string;
  method?: string;
  ocr_confidence?: number | null;
  warnings?: string[];
  error?: string;
};

const FAST_EXTRACT_TIMEOUT_MS = 60_000;

/** Native PDF / DOCX. A scan is moved to the OCR queue and this slot is released. */
export async function processFastExtractJob(documentId: string): Promise<void> {
  const doc = await prisma.document.findUnique({ where: { id: documentId } });
  if (!doc || !shouldStartFastExtract(doc.status)) return;
  const claimed = await prisma.document.updateMany({
    where: { id: documentId, status: { in: ["QUEUED", "FAILED"] } },
    data: { status: "EXTRACTING", error: null },
  });
  if (claimed.count === 0) return;

  let done = false;
  try {
    if (doc.format === "PNG" || doc.format === "JPG") {
      await enqueueOcr(documentId);
      return;
    }
    const bytes = await loadBlob(documentId);
    if (!bytes) {
      await markExtractFailed(documentId, "please re-upload");
      return;
    }
    let result = await extractWithRetry(
      () => callExtractor(bytes, doc.format, doc.originalName, "/extract-text-fast", FAST_EXTRACT_TIMEOUT_MS),
      {
        retries: 1,
        delayMs: 2000,
        scanned: false,
        retryTimeout: true,
        onRetry: (error) => {
          console.warn(`[extract] doc=${documentId} ${error} — retrying once`);
        },
      },
    );
    // Deployed extractors that predate /extract-text-fast return 404 — use the full route.
    if (!result.ok && isMissingFastExtractRoute(result.error)) {
      console.warn(
        `[extract] doc=${documentId} /extract-text-fast missing (${result.error}) — falling back to /extract-text`,
      );
      result = await extractWithRetry(
        () => callExtractor(bytes, doc.format, doc.originalName, "/extract-text", config.extractTimeoutMs),
        {
          retries: 1,
          delayMs: 2000,
          scanned: doc.format !== "DOCX",
          onRetry: (error) => {
            console.warn(`[extract] doc=${documentId} ${error} — retrying once`);
          },
        },
      );
    }
    const step = decideExtractStep(result);
    if (step === "ocr") {
      console.log(`[extract] doc=${documentId} needs OCR — queued`);
      await enqueueOcr(documentId);
      return;
    }
    if (step === "fail") {
      await markExtractFailed(documentId, result.error ?? "Extraction produced no text", result);
      return;
    }
    await saveExtractedText(doc, documentId, result);
    done = true;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await markExtractFailed(documentId, message);
    throw err;
  } finally {
    if (done) await deleteBlob(documentId).catch(() => undefined);
  }
}

/** BullMQ limits concurrent scans and deduplicates them by document ID. */
export async function processOcrExtractJob(documentId: string, queuedAt: number): Promise<void> {
  const doc = await prisma.document.findUnique({ where: { id: documentId } });
  if (!doc || !shouldStartOcrExtract(doc.status)) return;
  const startedAt = Date.now();
  const waitMs = Math.max(0, startedAt - queuedAt);

  await prisma.document.update({
    where: { id: documentId },
    data: { status: "EXTRACTING", error: null },
  });

  let bytes: Buffer | null = null;
  let done = false;
  try {
    bytes = await loadBlob(documentId);
    if (!bytes) {
      await prisma.document.update({
        where: { id: documentId },
        data: {
          status: "FAILED",
          error: "please re-upload",
        },
      });
      return;
    }

    const fileBytes = bytes;
    const result = await extractWithRetry(
      () => callExtractor(fileBytes, doc.format, doc.originalName, "/extract-text", config.extractTimeoutMs),
      {
        retries: 1,
        delayMs: 5000,
        scanned: doc.format !== "DOCX",
        onRetry: async (error) => {
          console.warn(`[extract] doc=${documentId} ${error} — retrying once`);
          // Fresh updatedAt so the stuck-extract cleanup leaves the retry alone.
          await prisma.document.update({
            where: { id: documentId },
            data: { status: "EXTRACTING", error: null },
          });
        },
      },
    );
    if (decideExtractStep(result) !== "text") {
      await markExtractFailed(documentId, result.error ?? "Extraction produced no text", result);
      return;
    }
    await saveExtractedText(doc, documentId, result);
    done = true;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await markExtractFailed(documentId, message);
    throw err;
  } finally {
    // Keep the bytes when the read failed so Retry can queue it again.
    if (done) await deleteBlob(documentId).catch(() => undefined);
    console.info(`[ocr] doc=${documentId} format=${doc.format} waitMs=${waitMs} processingMs=${Date.now() - startedAt} success=${done}`);
  }
}

/** Wait for the extractor's own response. The default 5-minute header timeout was aborting OCR and the retry then filled the only worker slots. */
function extractorDispatcher(): Agent {
  const ms = config.extractTimeoutMs;
  return new Agent({ headersTimeout: ms, bodyTimeout: ms, connectTimeout: 30_000 });
}

let dispatcher: Agent | null = null;

async function enqueueOcr(documentId: string): Promise<void> {
  const queue = getOcrQueue();
  const jobId = ocrJobId(documentId);
  const existing = await queue.getJob(jobId);
  if (existing) {
    const state = await existing.getState();
    if (state === "active" || state === "waiting" || state === "delayed") return;
    await existing.remove().catch(() => undefined);
  }
  await queue.add("ocr", { documentId }, { jobId });
}

async function markExtractFailed(
  documentId: string,
  error: string,
  result?: ExtractorResult,
): Promise<void> {
  await prisma.document.update({
    where: { id: documentId },
    data: {
      status: "FAILED",
      error,
      text: result?.raw_text ?? null,
      extractionMethod: result?.method ?? null,
      ocrConfidence:
        result?.ocr_confidence != null ? result.ocr_confidence : null,
    },
  });
}

async function saveExtractedText(
  doc: { caseId: string; type: string },
  documentId: string,
  result: ExtractorResult,
): Promise<string> {
  for (const w of result.warnings ?? []) {
    console.warn(`[extract] doc=${documentId} warning: ${w}`);
  }
  const { text: cleaned } = correctOcrEducationText(result.raw_text ?? "", documentId);
  await prisma.document.update({
    where: { id: documentId },
    data: {
      status: "DONE",
      text: cleaned,
      extractionMethod: result.method ?? "unknown",
      ocrConfidence: result.ocr_confidence != null ? result.ocr_confidence : null,
      error: null,
    },
  });
  if (!(await isPriorStudyDoc(doc.caseId, documentId))) {
    await markReadsStale(doc.caseId);
  }
  if (doc.type === "CV" || doc.type === "TRANSCRIPT" || doc.type === "CERTIFICATE") {
    await ensureClientNameFromCv(doc.caseId);
  }
  return cleaned;
}

/**
 * OCR a photo (PNG/JPG) and store the text so the education LLM reads words,
 * not an empty or non-OCR extract. No-op when the file bytes are already gone.
 */
export async function readImageWithOcr(doc: {
  id: string;
  caseId: string;
  type: string;
  format: DocumentFormat;
  originalName: string;
}): Promise<string | null> {
  const bytes = await loadBlob(doc.id);
  if (!bytes) {
    console.warn(`[extract] image doc=${doc.id} OCR skipped — file bytes are gone`);
    return null;
  }
  const result = await extractWithRetry(
    () => callExtractor(bytes, doc.format, doc.originalName, "/extract-text", config.extractTimeoutMs),
    {
      retries: 1,
      delayMs: 2000,
      scanned: true,
      onRetry: (error) => {
        console.warn(`[extract] image doc=${doc.id} ${error} — retrying OCR once`);
      },
    },
  );
  if (decideExtractStep(result) !== "text") {
    console.warn(
      `[extract] image doc=${doc.id} OCR produced no text (${result.error ?? result.method ?? "empty"})`,
    );
    return null;
  }
  return saveExtractedText(doc, doc.id, result);
}

async function callExtractor(
  bytes: Buffer,
  format: DocumentFormat,
  originalName: string,
  path: "/extract-text" | "/extract-text-fast",
  timeoutMs: number,
): Promise<ExtractorResult> {
  const filename = originalName.includes(".")
    ? originalName
    : `${originalName}${formatToExt(format)}`;
  const form = new FormData();
  form.append(
    "file",
    new File([new Uint8Array(bytes)], filename, { type: formatToMime(format) }),
  );

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    dispatcher ??= extractorDispatcher();
    const res = await undiciFetch(`${config.extractorUrl}${path}`, {
      method: "POST",
      body: form,
      signal: controller.signal,
      dispatcher,
    });
    const body = await res.text();
    let json: ExtractorResult & { error?: string };
    try {
      json = JSON.parse(body) as ExtractorResult & { error?: string };
    } catch {
      return { ok: false, error: `Extractor HTTP ${res.status}` };
    }
    if (!res.ok) {
      return {
        ok: false,
        error: json.error ?? `Extractor HTTP ${res.status}`,
      };
    }
    return json;
  } catch (err) {
    const cause =
      err instanceof Error && err.cause && typeof err.cause === "object"
        ? (err.cause as { code?: string; message?: string })
        : null;
    const message =
      err instanceof Error && err.name === "AbortError"
        ? "Extraction timed out"
        : err instanceof Error
          ? cause?.code || cause?.message
            ? `${err.message} (${cause.code ?? cause.message})`
            : err.message
          : String(err);
    return { ok: false, error: message };
  } finally {
    clearTimeout(timer);
  }
}

async function isPriorStudyDoc(caseId: string, documentId: string): Promise<boolean> {
  const lateral = await prisma.fieldSource.findMany({
    where: { caseId, field: LATERAL_FIELD },
  });
  return priorStudyDocumentIds(lateral).has(documentId);
}

export async function markReadsStale(caseId: string): Promise<void> {
  await prisma.readJob.updateMany({
    where: { caseId, stale: false },
    data: { stale: true },
  });
}
