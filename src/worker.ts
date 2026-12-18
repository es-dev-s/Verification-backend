import { Worker } from "bullmq";
import { config } from "./config.js";
import {
  EXTRACT_QUEUE,
  redisConnection,
  closeQueues,
} from "./lib/queues.js";
import { prisma } from "./lib/prisma.js";
import { closeRedis } from "./lib/redis.js";
import { failStuckExtractions, requeueAbandonedExtractions } from "./workers/cleanup.js";
import { processFastExtractJob } from "./workers/extract.js";
import { startOcrWorker } from "./workers/ocrWorker.js";

async function main() {
  if (!config.databaseUrl) {
    throw new Error("DATABASE_URL is required");
  }

  const connection = redisConnection();

  try {
    const requeued = await requeueAbandonedExtractions();
    if (requeued > 0) {
      console.log(`[extract] requeued ${requeued} documents still Processing`);
    }
  } catch (err) {
    console.error("[extract] boot cleanup failed:", err);
  }

  const workerOptions = {
    connection,
    lockDuration: 120_000,
    stalledInterval: 30_000,
    maxStalledCount: 2,
  };
  const extractWorker = new Worker(
    EXTRACT_QUEUE,
    async (job) => {
      const documentId = String(
        (job.data as { documentId?: string }).documentId ?? job.id,
      );
      await processFastExtractJob(documentId);
    },
    { ...workerOptions, concurrency: config.extractConcurrency },
  );
  const ocrWorker = startOcrWorker();

  extractWorker.on("failed", (job, err) => {
    console.error(`[extract] failed ${job?.id}:`, err.message);
  });

  console.log(
    `Extract worker started (text concurrency=${config.extractConcurrency}, ocr concurrency=${config.ocrConcurrency}).`,
  );

  const cleanupTimer = setInterval(() => {
    failStuckExtractions()
      .then((n) => {
        if (n > 0) console.log(`[cleanup] marked ${n} stuck extractions failed`);
      })
      .catch((err) => console.error("[cleanup]", err));
  }, 60_000);

  const shutdown = async () => {
    clearInterval(cleanupTimer);
    await extractWorker.close();
    await ocrWorker.close();
    await closeQueues();
    await closeRedis();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
