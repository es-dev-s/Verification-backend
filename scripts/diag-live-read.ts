/**
 * End-to-end duration trace against the running API: new case → upload a
 * local transcript PDF (read only) → wait for text extraction → POST
 * /cases/:id/transcript-data (force) → print readMeta and the duration shown.
 * Usage: npx tsx scripts/diag-live-read.ts "<path to pdf>"
 */
import { readFileSync } from "node:fs";
import { basename } from "node:path";

const API = process.env.API_URL ?? "http://127.0.0.1:3005";
const CLIENT = "diag-duration-trace";
const file = process.argv[2];
if (!file) throw new Error("pass the PDF path");

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { "X-Client-Id": CLIENT, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${text.slice(0, 300)}`);
  return JSON.parse(text) as T;
}

const created = await call<{ id: string }>("POST", "/cases", {});
const caseId = created.id;
console.log(`[duration-trace] step=upload case=${caseId} file=${basename(file)}`);
await call("PATCH", `/cases/${caseId}`, { selectedDegreeLevels: ["bachelor"] });

const form = new FormData();
form.append("file", new Blob([readFileSync(file)], { type: "application/pdf" }), basename(file));
const up = await fetch(`${API}/cases/${caseId}/documents?type=TRANSCRIPT&degreeLevel=bachelor`, {
  method: "POST",
  headers: { "X-Client-Id": CLIENT },
  body: form,
});
if (!up.ok) throw new Error(`upload → ${up.status} ${await up.text()}`);

type Doc = { id: string; status: string; type: string; text?: string | null; error?: string | null };
let docs: Doc[] = [];
for (let i = 0; i < 90; i++) {
  const c = await call<{ documents: Doc[] }>("GET", `/cases/${caseId}`);
  docs = c.documents ?? [];
  if (docs.length && docs.every((d) => d.status === "DONE" || d.status === "FAILED")) break;
  await new Promise((r) => setTimeout(r, 2000));
}
console.log(`[duration-trace] step=text-extraction docs=${JSON.stringify(docs.map((d) => ({ id: d.id, status: d.status, chars: d.text?.length ?? null, error: d.error ?? null })))}`);

// Step 1 "Read" (LLM education): creates the bachelor qualification, as in the app.
const edu = await call<{ status: string; result?: { fields?: Record<string, { value?: unknown }> } }>(
  "POST",
  `/cases/${caseId}/read/education/bachelor`,
  {},
);
console.log(`[duration-trace] step=llm-education status=${edu.status} title=${JSON.stringify(edu.result?.fields?.degreeTitle?.value ?? null)}`);

const data = await call<{
  readMeta: Record<string, unknown> | null;
  qualifications: Array<{
    degreeLevel: string;
    transcript: { countedYears: number | null; terms: number | null; unit: string | null; method: string; confidence: string; conflict: unknown };
    effective: { countedYears: number | null };
    durationCheck: { status: string; ok: boolean; message: string };
  }>;
  subjectCount: number;
}>("POST", `/cases/${caseId}/transcript-data`, { force: true });

const q = data.qualifications[0];
console.log(`[duration-trace] step=api-response subjects=${data.subjectCount} years=${q?.transcript.countedYears ?? "none"} shown=${q?.effective.countedYears ?? "none"} status=${q?.durationCheck.status}`);
console.log("\n=== readMeta ===");
console.log(JSON.stringify(data.readMeta, null, 2));
console.log("\n=== Verify details duration ===");
console.log(JSON.stringify(q && { transcript: q.transcript, effective: q.effective, durationCheck: q.durationCheck }, null, 2));
