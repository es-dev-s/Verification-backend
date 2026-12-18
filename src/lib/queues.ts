import { Queue, type ConnectionOptions } from "bullmq";
import { config } from "../config.js";

export const EXTRACT_QUEUE = "extract";
export const EXTRACT_OCR_QUEUE = "extract-ocr";

export function ocrJobId(documentId: string): string {
  return `ocr-${documentId}`;
}

export function redisConnection(): ConnectionOptions {
  const url = new URL(config.redisUrl);
  return {
    host: url.hostname,
    port: Number(url.port || 6379),
    username: url.username || undefined,
    password: url.password ? decodeURIComponent(url.password) : undefined,
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
  };
}

let extractQueue: Queue | null = null;
let ocrQueue: Queue | null = null;

function queueOptions() {
  return {
    // Producers must return an error to the uploader during a Redis outage.
    // The long-lived BullMQ workers still reconnect indefinitely.
    connection: { ...redisConnection(), maxRetriesPerRequest: 2 },
    defaultJobOptions: {
      attempts: config.extractAttempts,
      backoff: { type: "exponential" as const, delay: 3000 },
      removeOnComplete: { count: 200 },
      removeOnFail: { count: 500 },
    },
  };
}

export function getExtractQueue(): Queue {
  if (!extractQueue) {
    extractQueue = new Queue(EXTRACT_QUEUE, queueOptions());
  }
  return extractQueue;
}

export function getOcrQueue(): Queue {
  if (!ocrQueue) {
    ocrQueue = new Queue(EXTRACT_OCR_QUEUE, queueOptions());
  }
  return ocrQueue;
}

export async function closeQueues(): Promise<void> {
  await extractQueue?.close();
  await ocrQueue?.close();
  extractQueue = null;
  ocrQueue = null;
}
