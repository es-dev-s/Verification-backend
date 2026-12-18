import { config } from "../config.js";
import { loadBlob } from "../lib/blob.js";
import { reextractJobId } from "../lib/documentSlot.js";
import { prisma } from "../lib/prisma.js";
import { getExtractQueue, getOcrQueue } from "../lib/queues.js";

export const STUCK_EXTRACT_ERROR =
  "Extraction took too long and was stopped. Use Retry, or upload the file again if Retry says it expired.";

// BullMQ owns retries and stalled locks. Leave jobs in either queue untouched,
// even when they have waited longer than the document timeout.
async function abandonedDocuments(cutoff: Date) {
  const docs = await prisma.document.findMany({
    where: {
      status: { in: ["QUEUED", "EXTRACTING"] },
      updatedAt: { lt: cutoff },
    },
    select: { id: true, updatedAt: true },
  });
  if (!docs.length) return [];
  const jobs = await Promise.all(
    [getExtractQueue(), getOcrQueue()].map((queue) =>
      queue.getJobs(["waiting", "active", "delayed", "prioritized"]),
    ),
  );
  const pendingIds = new Set(jobs.flat().map((job) => job.data.documentId));
  return docs.filter((doc) => !pendingIds.has(doc.id));
}

export async function failStuckExtractions(): Promise<number> {
  const cutoff = new Date(Date.now() - config.stuckExtractMinutes * 60_000);
  const docs = await abandonedDocuments(cutoff);
  if (!docs.length) return 0;
  const result = await prisma.document.updateMany({
    where: {
      id: { in: docs.map((doc) => doc.id) },
      status: { in: ["EXTRACTING", "QUEUED"] },
      updatedAt: { lt: cutoff },
    },
    data: { status: "FAILED", error: STUCK_EXTRACT_ERROR },
  });
  return result.count;
}

/** On startup, recover only missing jobs. Give new uploads time to finish enqueueing. */
export async function requeueAbandonedExtractions(): Promise<number> {
  const docs = await abandonedDocuments(new Date(Date.now() - 60_000));
  let n = 0;
  for (const doc of docs) {
    if (!(await loadBlob(doc.id))) continue;
    // Another worker may have claimed or completed the file during the Redis read.
    const claimed = await prisma.document.updateMany({
      where: { id: doc.id, updatedAt: doc.updatedAt, status: { in: ["QUEUED", "EXTRACTING"] } },
      data: { status: "QUEUED", error: null },
    });
    if (!claimed.count) continue;
    await getExtractQueue().add(
      "extract",
      { documentId: doc.id },
      { jobId: reextractJobId(doc.id) },
    );
    n += 1;
  }
  return n;
}
