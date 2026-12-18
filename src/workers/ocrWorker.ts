import { Worker } from "bullmq";
import { config } from "../config.js";
import { EXTRACT_OCR_QUEUE, redisConnection } from "../lib/queues.js";
import { processOcrExtractJob } from "./extract.js";

/** Consume the existing OCR queue in place, including jobs from before startup. */
export function startOcrWorker() {
  const worker = new Worker(
    EXTRACT_OCR_QUEUE,
    async (job) => {
      const documentId = String(job.data.documentId ?? job.id);
      await processOcrExtractJob(documentId, job.timestamp);
    },
    {
      connection: redisConnection(),
      concurrency: config.ocrConcurrency,
      lockDuration: 120_000,
      stalledInterval: 30_000,
      maxStalledCount: 2,
    },
  );
  worker.on("error", (err) => console.error("[extract-ocr]", err.message));
  worker.on("failed", (job, err) => console.error(`[extract-ocr] failed ${job?.id}:`, err.message));
  return worker;
}
