import Fastify from "fastify";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import multipart from "@fastify/multipart";
import rateLimit from "@fastify/rate-limit";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";
import { config } from "./config.js";
import { publicErrorMessage } from "./lib/publicError.js";
import clientIdPlugin from "./plugins/clientId.js";
import { assessRoutes } from "./assess/routes.js";
import { riskRoutes } from "./risk/routes.js";
import { careerEpisodeRoutes } from "./routes/careerEpisodes.js";
import { caseReviewRoutes } from "./routes/caseReview.js";
import { caseRoutes } from "./routes/cases.js";
import { clientRoutes } from "./routes/clients.js";
import { documentRoutes } from "./routes/documents.js";
import { jobRoutes } from "./routes/jobs.js";
import { prisma } from "./lib/prisma.js";
import { closeQueues, getOcrQueue } from "./lib/queues.js";
import { closeRedis } from "./lib/redis.js";
import { startOcrWorker } from "./workers/ocrWorker.js";

async function main() {
  if (!config.databaseUrl) {
    throw new Error("DATABASE_URL is required");
  }

  const app = Fastify({
    logger: true,
    bodyLimit: config.maxUploadBytes + 1024 * 100,
  });

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  app.addContentTypeParser(
    "application/json",
    { parseAs: "string" },
    (req, body, done) => {
      try {
        const text = typeof body === "string" ? body : "";
        done(null, text ? JSON.parse(text) : {});
      } catch (err) {
        done(err as Error, undefined);
      }
    },
  );

  await app.register(cors, {
    origin: true,
    methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"],
    allowedHeaders: ["Content-Type", "X-Client-Id"],
  });
  await app.register(helmet, { contentSecurityPolicy: false });
  await app.register(rateLimit, {
    max: 200,
    timeWindow: "1 minute",
  });
  await app.register(multipart, {
    limits: { fileSize: config.maxUploadBytes, files: 1 },
  });
  await app.register(clientIdPlugin);

  app.setErrorHandler((err, req, reply) => {
    const error = err instanceof Error ? err : new Error(String(err));
    const statusCode = (err as { statusCode?: number }).statusCode;
    const status = typeof statusCode === "number" && statusCode >= 400 ? statusCode : 500;
    req.log.error({ err, method: req.method, url: req.url }, "request failed");
    reply.code(status).send({ error: publicErrorMessage(error, status) });
  });

  app.get("/health", async () => ({ ok: true }));

  await app.register(caseRoutes);
  await app.register(documentRoutes);
  await app.register(careerEpisodeRoutes);
  await app.register(caseReviewRoutes);
  await app.register(clientRoutes);
  await app.register(jobRoutes);
  await app.register(assessRoutes);
  await app.register(riskRoutes);

  await app.listen({ port: config.port, host: "0.0.0.0" });
  app.log.info(`API listening on :${config.port}`);

  // Local development may already have a separate worker on the shared queue.
  // Production keeps its dedicated worker process.
  let localOcr: ReturnType<typeof startOcrWorker> | undefined;
  if (process.env.npm_lifecycle_event === "dev" && process.env.NODE_ENV !== "production") {
    try {
      if (await getOcrQueue().getWorkersCount() === 0) {
        localOcr = startOcrWorker();
        app.log.info(`Started local OCR worker (concurrency=${config.ocrConcurrency})`);
      }
    } catch (err) {
      app.log.error({ err }, "Could not check the local OCR queue");
    }
  }

  const shutdown = async () => {
    await app.close();
    await localOcr?.close();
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
