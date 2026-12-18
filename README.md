# Verification Engine API

Fastify + Prisma + BullMQ workers for document upload, extract, and parse.

## Run locally

```bash
# If no extraction worker is already running, start it in its own terminal first.
npm run worker

# API (starts an OCR worker automatically if the OCR queue has none)
npm run dev
```

Requires `DATABASE_URL`, `REDIS_URL`, Gemini keys (`GEMINI_API_KEY` + optional `_2`…), and a running titlextractor at `EXTRACTOR_URL` (default `http://localhost:5000`).

When a shared worker already handles native PDFs and DOCX, run only `npm run dev` locally. Its OCR worker runs until the dev API stops. The worker and API must use the same Redis instance and database. Starting the worker preserves queued uploads. Production still uses `npm run start:worker` separately.

- **Extract** stays async (BullMQ worker → titlextractor).
- **Read** is synchronous in the API (one Gemini call per section; results cached by source hash).

## Scripts

- `npm run prisma:migrate` — create/apply migrations
- `npm run prisma:deploy` — deploy migrations
- `npm run build` / `npm start` — production API
- `npm run start:worker` — extract worker only (Read is sync in the API)
