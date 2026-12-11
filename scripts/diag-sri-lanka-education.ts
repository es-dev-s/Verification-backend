/**
 * Diagnose Sri Lanka education read: text window, Groq request, raw response,
 * and why title ends up empty / heuristic fallback.
 */
import "../src/config.js"; // loads .env

// Strip accidental quotes from env (PowerShell / .env quoting).
for (const key of ["DATABASE_URL", "GROQ_API_KEY", "GROQ_API_KEY_1"]) {
  const v = process.env[key];
  if (v && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) {
    process.env[key] = v.slice(1, -1);
  }
}

import { SRI_LANKAN_LEVEL_SEMESTER } from "../src/assess/fixtures/durationLayouts.js";
import { deriveAwardDetails, fieldOfStudyFromTitle } from "../src/assess/awardDetails.js";
import { degreeReaderWindow } from "../src/parse/degreeReaderText.js";
import {
  EDUCATION_GROQ_RETRY_DELAYS_MS,
  educationRequestTimeoutMs,
} from "../src/parse/educationGroq.js";
import { heuristicsEducationFromText } from "../src/parse/heuristics.js";
import { resolveLevelSources } from "../src/parse/levelSources.js";
import { educationMultiSystemPrompt } from "../src/parse/prompts.js";
import { sanitizeDegreeTitle } from "../src/parse/sanitizeExtracted.js";
import { educationMultiExtractSchema } from "../src/parse/schemas.js";
import {
  formatGroqErrorForLog,
  generateJsonGroq,
  GroqUnavailableError,
  loadGroqKeys,
} from "../src/lib/groqClient.js";

const TITLE_CANDIDATES = [
  "Bachelor of the Science of Engineering",
  "Honours Degree of Bachelor of the Science of Engineering in Civil Engineering",
  "Bachelor of the Science of Engineering (Civil and Environmental Engineering)",
];

async function main() {
  // Prefer DB text if a Sri Lanka / Moratuwa doc exists; else the Level+Semester fixture.
  let text = SRI_LANKAN_LEVEL_SEMESTER;
  let textSource = "fixture:SRI_LANKAN_LEVEL_SEMESTER";
  try {
    const { PrismaClient } = await import("@prisma/client");
    const p = new PrismaClient();
    const doc = await p.document.findFirst({
      where: {
        OR: [
          { originalName: { contains: "SriLanka", mode: "insensitive" } },
          { originalName: { contains: "Sri Lanka", mode: "insensitive" } },
          { originalName: { contains: "Level_Semester", mode: "insensitive" } },
          { text: { contains: "Bachelor of the Science of Engineering" } },
          { text: { contains: "MORATUWA" } },
        ],
        text: { not: null },
      },
      orderBy: { updatedAt: "desc" },
      select: { id: true, originalName: true, text: true, extractionMethod: true, format: true, sha256: true },
    });
    if (doc?.text?.trim()) {
      text = doc.text;
      textSource = `db:${doc.originalName} id=${doc.id} method=${doc.extractionMethod} format=${doc.format} sha=${doc.sha256}`;
    }
    await p.$disconnect();
  } catch (e) {
    console.log("(1b) DB lookup skipped:", e instanceof Error ? e.message : e);
  }

  const window = degreeReaderWindow(text);
  console.log("\n=== (1) EXTRACTED TEXT ===");
  console.log("source:", textSource);
  console.log("fullTextLength:", text.length);
  console.log("degreeReaderWindowLength:", window.length);
  console.log("first500:\n" + text.slice(0, 500));

  console.log("\n=== SANITIZE / HEURISTIC LOCAL ===");
  for (const t of TITLE_CANDIDATES) {
    console.log("sanitize:", JSON.stringify(t), "→", JSON.stringify(sanitizeDegreeTitle(t)));
  }
  const heur = heuristicsEducationFromText(text);
  console.log("heuristicsEducationFromText:", JSON.stringify(heur, null, 2));
  console.log(
    "fieldFromTitle(heur.degreeTitle):",
    fieldOfStudyFromTitle(heur.degreeTitle),
  );
  console.log(
    "deriveAwardDetails:",
    JSON.stringify(
      deriveAwardDetails({ degreeLevel: "bachelor", title: heur.degreeTitle, texts: [text] }),
      null,
      2,
    ),
  );

  const docs = [
    {
      format: "PDF",
      text,
      extractionMethod: "pdf-parse",
      sha256: "diag-sri-lanka",
    },
  ];
  const requestTimeoutMs = educationRequestTimeoutMs(docs);
  const keys = loadGroqKeys();
  const header =
    `Target degreeLevel=bachelor. Extract fields for this level. ` +
    `If a TRANSCRIPT or CERTIFICATE prints only one award and it is a different level ` +
    `(e.g. National Certificate, National Diploma), still copy that award and its issuer. ` +
    `Priority fields: degreeTitle and institution, copied from the printed award and the issuing body. ` +
    `Each source below is the opening and the closing of that file. ` +
    `The unit list in the middle is omitted. A unit line is not a degree title.`;
  const bodyText =
    `=== SOURCE documentId=diag-sri documentType=TRANSCRIPT ===\n${window}`;
  const userPrompt = `${header}\n\n${bodyText}`;

  console.log("\n=== (2) LLM REQUEST ===");
  console.log("model: (from generateJsonGroq / first key)");
  console.log("keysConfigured:", keys.length);
  console.log("requestTimeoutMs:", requestTimeoutMs);
  console.log("retryDelaysMs:", EDUCATION_GROQ_RETRY_DELAYS_MS);
  console.log("maxTokens: 2048");
  console.log("userPromptChars:", userPrompt.length);
  console.log("systemPromptChars:", educationMultiSystemPrompt().length);

  console.log("\n=== (3) RAW HTTP / RESPONSE ===");
  let groqFailed = false;
  let data: Record<string, unknown> = { sources: [] };
  let rejectReason = "";
  try {
    if (!keys[0]) throw new Error("Groq is not configured");
    const out = await generateJsonGroq(userPrompt, educationMultiSystemPrompt(), {
      apiKey: keys[0],
      maxTokens: 2048,
      responseSchema: educationMultiExtractSchema,
      requestTimeoutMs,
      retryDelaysMs: EDUCATION_GROQ_RETRY_DELAYS_MS,
      retryTimeout: true,
    });
    data = out.data as Record<string, unknown>;
    console.log("modelUsed:", out.modelUsed);
    console.log("keyUsed:", out.keyUsed);
    console.log("rawData:", JSON.stringify(data, null, 2));
  } catch (err) {
    groqFailed = true;
    console.log("formatGroqErrorForLog:", formatGroqErrorForLog(err, "diag-sri-lanka"));
    if (err instanceof GroqUnavailableError) {
      console.log("statusCode:", err.statusCode);
      console.log("timedOut:", err.timedOut);
      console.log("message:", err.message);
      console.log("rawContent:", err.rawContent ?? "(none)");
    } else {
      console.log("error:", err instanceof Error ? err.message : err);
    }
    rejectReason = `groq_throw: ${formatGroqErrorForLog(err, "diag-sri-lanka")}`;
  }

  console.log("\n=== (4) WHY REJECTED / FALLBACK ===");
  const labeled = [
    { documentId: "diag-sri", documentType: "TRANSCRIPT" as const, text },
  ];
  const resolved = resolveLevelSources({
    labeled,
    data,
    degreeLevel: "bachelor",
    groqFailed,
  });
  console.log("groqFailed:", groqFailed);
  console.log("emptyFields:", resolved.emptyFields);
  console.log("fallback:", resolved.fallback);
  console.log(
    "resolvedSources:",
    JSON.stringify(
      resolved.sources.map((s) => ({
        documentId: s.documentId,
        degreeTitle: s.extract.degreeTitle,
        institution: s.extract.institution,
        country: s.extract.country,
      })),
      null,
      2,
    ),
  );

  const title = resolved.sources[0]?.extract.degreeTitle ?? null;
  if (!rejectReason) {
    if (resolved.emptyFields) {
      rejectReason =
        "Groq JSON parsed but every education field empty after sanitize — heuristics fallback triggered";
    } else if (!title) {
      rejectReason =
        "title empty after sanitizeEducationExtract / fillEmptyEducationFields (validator or heuristic miss)";
    } else {
      rejectReason = "ok — non-empty title";
    }
  }
  // Check Programme: label specifically
  const programmeLine = text.match(/(?:^|\n)\s*Programme\s*:\s*([^\n\r]+)/i);
  const programLine = text.match(/(?:^|\n)\s*Program\s*:\s*([^\n\r]+)/i);
  console.log("Programme: line capture:", programmeLine?.[1] ?? null);
  console.log("Program: line capture:", programLine?.[1] ?? null);
  console.log(
    "extractLabeledQualification would miss Programme: ?",
    Boolean(programmeLine) && !programLine,
  );
  console.log("REJECT_REASON:", rejectReason);
  console.log("FINAL_TITLE:", JSON.stringify(title));
  console.log(
    "FINAL_FIELD:",
    JSON.stringify(
      deriveAwardDetails({ degreeLevel: "bachelor", title, texts: [text] }).fieldOfStudy,
    ),
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
