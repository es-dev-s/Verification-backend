import { createHash } from "node:crypto";
import { TRANSCRIPT_PARSER_VERSION } from "./transcriptReadCache.js";
import {
  generateJsonGroq,
  GroqUnavailableError,
  groqIsConfigured,
  loadGroqKeys,
  type GroqKey,
} from "../lib/groqClient.js";
import { assessConfig } from "./config.js";
import {
  subjectExtractSystemPrompt,
  subjectExtractUserPrompt,
} from "./prompts.js";
import {
  subjectExtractLlmSchema,
  subjectNameToExtractedRow,
  type ExtractedSubjectRow,
  type QualificationType,
} from "./schemas.js";
import {
  compactSubjectsToRows,
  expectedSubjectCountFromTranscript,
  lastSubjectCursor,
  salvageSubjectsFromTruncatedJson,
  subjectExtractContinueUserPrompt,
  subjectsStillIncomplete,
  type CompactSubject,
} from "./subjectExtractContinue.js";

export type TranscriptSource = {
  documentId: string;
  text: string;
  degreeLevelHint?: QualificationType | "unknown";
};

/** Bump when extract prompt / normalisation / Groq seed behaviour changes. */
export const SUBJECT_PARSER_VERSION = "v7-vet-outcomes";

/** Output budget for subject JSON. Compact keys + continue-on-cut-off. */
export const SUBJECT_EXTRACT_MAX_TOKENS = 16_384;

/**
 * Stable subject list before scoring: trim names/codes, lowercase compare key,
 * sort by qualification → name → code. Same transcript always yields the same order.
 */
export function normalizeExtractedSubjects(
  rows: readonly ExtractedSubjectRow[],
): ExtractedSubjectRow[] {
  return [...rows]
    .map((r) => ({
      ...r,
      name: (r.name ?? "").trim(),
      code: r.code != null ? String(r.code).trim() || null : null,
      yearOrSemester: r.yearOrSemester != null ? String(r.yearOrSemester).trim() || null : null,
    }))
    .filter((r) => r.name.length > 0)
    .sort((a, b) => {
      const q = String(a.qualification).localeCompare(String(b.qualification));
      if (q !== 0) return q;
      const n = a.name.toLowerCase().localeCompare(b.name.toLowerCase());
      if (n !== 0) return n;
      return String(a.code ?? "").localeCompare(String(b.code ?? ""));
    });
}

/**
 * Split transcript text into `parts` roughly equal slices for parallel Groq keys.
 * Prefers page markers, then newlines, falling back to hard char cuts.
 */
export function splitForParallelKeys(text: string, parts: number): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (parts <= 1) return [trimmed];

  const pages = trimmed
    .split(/\n---\s*page\s+\d+\s*---\n/i)
    .map((p) => p.trim())
    .filter(Boolean);

  if (pages.length >= parts) {
    const bags: string[] = Array.from({ length: parts }, () => "");
    pages.forEach((page, i) => {
      const slot = Math.min(parts - 1, Math.floor((i * parts) / pages.length));
      bags[slot] = bags[slot] ? `${bags[slot]}\n\n${page}` : page;
    });
    return bags.filter((b) => b.trim());
  }

  // Prefer splitting on blank lines near equal char boundaries.
  const target = Math.ceil(trimmed.length / parts);
  const slices: string[] = [];
  let start = 0;
  for (let p = 0; p < parts - 1; p++) {
    let cut = Math.min(trimmed.length, start + target);
    if (cut < trimmed.length) {
      const window = trimmed.slice(cut, Math.min(trimmed.length, cut + 800));
      const nl = window.search(/\n\s*\n|\n/);
      if (nl >= 0) cut += nl + 1;
    }
    const piece = trimmed.slice(start, cut).trim();
    if (piece) slices.push(piece);
    start = cut;
  }
  const rest = trimmed.slice(start).trim();
  if (rest) slices.push(rest);
  return slices.length ? slices : [trimmed];
}

/**
 * Lowercase and strip punctuation. Titles keep word spaces ("circuit theory").
 * Codes drop spaces too, so EE-101 and EE101 are the same unit.
 */
export function normaliseSubjectPart(
  value: string | null | undefined,
  kind: "code" | "title" = "title",
): string {
  const text = (value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return kind === "code" ? text.replace(/ /g, "") : text;
}

/**
 * Drop duplicate subjects within the same qualification (first wins, later
 * copies only flag isRepeat). Identity is normalised code + title, so a
 * page-break repeat of the same unit does not change the count. A row with
 * no code still matches the same title. A Bachelor and a Master's subject
 * with the same name are both kept — they are scored in different pools.
 * Two rows with the same title but different unit codes are both kept.
 */
/** Drop table headers and elective-menu labels that models sometimes emit as subjects. */
export function isNonSubjectRowName(name: string | null | undefined): boolean {
  const n = (name ?? "").replace(/\s+/g, " ").trim();
  if (!n) return true;
  if (
    /^(?:(?:course|subject|unit)\s+)?(?:code|title|name)(?:\s+(?:course|subject|unit))?(?:\s+(?:title|name|code))?(?:\s+(?:credits?|grade|marks?))+$/i.test(
      n,
    ) ||
    /^(?:course|subject|unit)\s*(?:code|title|name)?(?:\s*\/\s*|\s+)(?:course|subject|unit)?\s*(?:title|name|code)?(?:\s*(?:credits?|grade|marks?))?$/i.test(
      n,
    )
  ) {
    return true;
  }
  if (/^(?:code|title|credits?|grade|marks?|s\.?\s*no\.?|sr\.?\s*no\.?)$/i.test(n)) return true;
  if (/^(?:elective\s+options?|optional\s+subjects?|available\s+electives?|choose\s+\d+)/i.test(n)) {
    return true;
  }
  return false;
}

export function dedupeSubjects(rows: ExtractedSubjectRow[]): ExtractedSubjectRow[] {
  const seen: ExtractedSubjectRow[] = [];
  for (const row of rows) {
    if (isNonSubjectRowName(row.name)) continue;
    const title = normaliseSubjectPart(row.name, "title");
    if (!title) continue;
    const code = normaliseSubjectPart(row.code, "code");
    const qual = String(row.qualification ?? "unknown");
    const existing = seen.find((kept) => {
      if (String(kept.qualification ?? "unknown") !== qual) return false;
      if (normaliseSubjectPart(kept.name, "title") !== title) return false;
      const keptCode = normaliseSubjectPart(kept.code, "code");
      return keptCode === "" || code === "" || keptCode === code;
    });
    if (existing) {
      existing.isRepeat = true;
      // Keep a unit code found by another chunk for the same subject.
      if (!existing.code && row.code) existing.code = row.code;
      // Same for credits / year-semester printed only in another chunk.
      if (!existing.credits && row.credits) existing.credits = row.credits;
      if (!existing.yearOrSemester && row.yearOrSemester) {
        existing.yearOrSemester = row.yearOrSemester;
      }
      if (row.grade && (!existing.grade || (existing.grade === "C" && /^(?:RPL|CT)$/.test(row.grade)))) {
        existing.grade = row.grade;
      }
      continue;
    }
    seen.push({ ...row, isRepeat: row.isRepeat ?? false });
  }
  return seen;
}

function applyDegreeHint(
  row: ExtractedSubjectRow,
  hint?: QualificationType | "unknown",
): ExtractedSubjectRow {
  if (row.qualification !== "unknown") return row;
  if (hint && hint !== "unknown") {
    return { ...row, qualification: hint };
  }
  return row;
}

/** Why a chunk could not be read (logged and kept on the extraction record). */
export type ChunkFailureReason =
  | "rate_limited"
  | "cut_off"
  | "empty"
  | "invalid_json"
  | "timeout"
  | "deadline"
  | "error";

export function classifyExtractError(err: unknown): ChunkFailureReason {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  if (/rate limit|\b429\b|too many requests/.test(msg)) return "rate_limited";
  if (/truncated|finish_reason=length/.test(msg)) return "cut_off";
  if (/empty groq response/.test(msg)) return "empty";
  if (/invalid json|non-json|zod|expected|required/.test(msg)) return "invalid_json";
  if (/timed out|abort/.test(msg)) return "timeout";
  return "error";
}

type ChunkCall = (
  chunk: string,
  apiKey: GroqKey,
  requestTimeoutMs: number,
  deadlineMs?: number,
  userPrompt?: string,
) => Promise<unknown>;

const defaultChunkCall: ChunkCall = async (
  chunk,
  apiKey,
  requestTimeoutMs,
  deadlineMs,
  userPrompt,
) => {
  const { data, modelUsed, keyUsed } = await generateJsonGroq(
    userPrompt ?? subjectExtractUserPrompt(chunk),
    subjectExtractSystemPrompt(),
    {
      apiKey,
      maxTokens: SUBJECT_EXTRACT_MAX_TOKENS,
      requestTimeoutMs,
      deadlineMs: deadlineMs != null ? deadlineMs - 1_500 : undefined,
      responseSchema: subjectExtractLlmSchema,
    },
  );
  console.log(
    `[assess] subject extract ok model=${modelUsed} key=${keyUsed} subjects=${
      (data as { subjects?: unknown[] }).subjects?.length ?? "?"
    }`,
  );
  return data;
};

function rowsFromLlmData(data: unknown): ExtractedSubjectRow[] {
  const parsed = subjectExtractLlmSchema.parse(data);
  return parsed.subjects.map((s) =>
    subjectNameToExtractedRow(s.name, s.code ?? null, {
      credits: s.credits ?? null,
      yearOrSemester: s.yearOrSemester ?? null,
      entryStatus: s.entryStatus ?? null,
    }),
  );
}

function compactFromRows(rows: ExtractedSubjectRow[]): CompactSubject[] {
  return rows.map((r) => ({
    name: r.name,
    code: r.code ?? null,
    credits: r.credits,
    yearOrSemester: r.yearOrSemester,
    entryStatus: r.grade === "Credit transfer" ? "credited" : r.grade,
  }));
}

function salvageRowsFromError(err: unknown): ExtractedSubjectRow[] {
  const raw =
    err instanceof GroqUnavailableError
      ? err.rawContent
      : err instanceof Error && "rawContent" in err
        ? String((err as { rawContent?: string }).rawContent ?? "")
        : "";
  if (!raw) return [];
  return compactSubjectsToRows(salvageSubjectsFromTruncatedJson(raw));
}

export type ChunkAttempt = { key: string; reason: ChunkFailureReason };

export type ChunkOutcome =
  | { ok: true; rows: ExtractedSubjectRow[]; attempts: ChunkAttempt[] }
  | { ok: false; reason: ChunkFailureReason; attempts: ChunkAttempt[] };

/** Backoff before retrying on the same key (rate limits wait longer). */
export const EXTRACT_RETRY_BACKOFF_MS = { rateLimited: 4_000, other: 1_500 };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * After a cut-off / mid-JSON response, ask again for subjects after the last
 * code instead of keeping a partial list from that chunk alone.
 */
async function continueSubjectsAfterCutoff(
  chunk: string,
  already: ExtractedSubjectRow[],
  key: GroqKey,
  call: ChunkCall,
  requestMs: number,
  deadlineMs: number,
  label: string,
): Promise<ExtractedSubjectRow[]> {
  let collected = [...already];
  for (let round = 0; round < 4; round++) {
    if (Date.now() >= deadlineMs - 1500) break;
    const compact = compactFromRows(collected);
    const cursor = lastSubjectCursor(compact);
    const prompt = subjectExtractContinueUserPrompt(chunk, compact);
    try {
      const data = await call(chunk, key, requestMs, deadlineMs, prompt);
      const next = rowsFromLlmData(data);
      const before = collected.length;
      collected = dedupeSubjects([...collected, ...next]);
      console.log(
        `[assess] subject extract ${label} continue after ` +
          `${cursor.code ?? cursor.name ?? "start"} +${collected.length - before} ` +
          `(total ${collected.length})`,
      );
      if (collected.length === before || next.length === 0) break;
    } catch (err) {
      const salvaged = salvageRowsFromError(err);
      if (salvaged.length) {
        const before = collected.length;
        collected = dedupeSubjects([...collected, ...salvaged]);
        console.warn(
          `[assess] subject extract ${label} continue salvaged +${collected.length - before} ` +
            `after ${classifyExtractError(err)}`,
        );
        if (collected.length === before) break;
        continue;
      }
      console.error(
        `[assess] subject extract ${label} continue failed:`,
        err instanceof Error ? err.message : err,
      );
      break;
    }
  }
  return collected;
}

/**
 * Read one chunk: first on its own key, then on each other key, then once
 * more on its own key after a backoff. A cut-off or mid-JSON response is
 * salvaged and continued from the last code instead of dropping the chunk.
 */
export async function extractChunkWithRetry(
  chunk: string,
  ownKey: GroqKey,
  keys: GroqKey[],
  pipelineDeadlineMs: number,
  opts: { call?: ChunkCall; backoffMs?: typeof EXTRACT_RETRY_BACKOFF_MS; label?: string } = {},
): Promise<ChunkOutcome> {
  if (!chunk.trim()) return { ok: true, rows: [], attempts: [] };
  const call = opts.call ?? defaultChunkCall;
  const backoff = opts.backoffMs ?? EXTRACT_RETRY_BACKOFF_MS;
  const others = keys.filter((k) => k.name !== ownKey.name);
  const plan: Array<{ key: GroqKey; waitFirst: boolean }> = [
    { key: ownKey, waitFirst: false },
    ...others.map((key) => ({ key, waitFirst: false })),
    { key: ownKey, waitFirst: true },
  ];
  const attempts: ChunkAttempt[] = [];
  let last: ChunkFailureReason = "error";
  let bestRows: ExtractedSubjectRow[] = [];
  for (const step of plan) {
    if (step.waitFirst) {
      const wait = last === "rate_limited" ? backoff.rateLimited : backoff.other;
      if (Date.now() + wait >= pipelineDeadlineMs - 1500) break;
      await sleep(wait);
    }
    if (Date.now() >= pipelineDeadlineMs - 1500) {
      last = attempts.length ? last : "deadline";
      break;
    }
    const requestMs = Math.min(
      assessConfig.extractRequestTimeoutMs,
      Math.max(8_000, pipelineDeadlineMs - Date.now() - 1_000),
    );
    try {
      const data = await call(chunk, step.key, requestMs, pipelineDeadlineMs);
      const rows = rowsFromLlmData(data);
      if (attempts.length) {
        console.log(
          `[assess] subject extract ${opts.label ?? "chunk"} recovered on key=${step.key.name} after ${attempts.length} failed attempt(s)`,
        );
      }
      return { ok: true, rows, attempts };
    } catch (err) {
      last = classifyExtractError(err);
      attempts.push({ key: step.key.name, reason: last });
      console.error(
        `[assess] subject extract ${opts.label ?? "chunk"} failed key=${step.key.name} reason=${last}:`,
        err instanceof Error ? err.message : err,
      );
      if (last === "cut_off" || last === "invalid_json") {
        const salvaged = salvageRowsFromError(err);
        const seed = salvaged.length >= bestRows.length ? salvaged : bestRows;
        if (seed.length) bestRows = seed;
        if (seed.length) {
          const continued = await continueSubjectsAfterCutoff(
            chunk,
            seed,
            step.key,
            call,
            requestMs,
            pipelineDeadlineMs,
            opts.label ?? "chunk",
          );
          if (continued.length > bestRows.length) bestRows = continued;
          if (continued.length > seed.length) {
            return { ok: true, rows: continued, attempts };
          }
        }
      }
    }
  }
  if (bestRows.length) return { ok: true, rows: bestRows, attempts };
  return { ok: false, reason: last, attempts };
}

/** Pages ("--- page N ---" markers) a chunk covers, when the text has markers. */
export function pagesInChunk(chunk: string, fullText: string): number[] {
  const markers = [...fullText.matchAll(/---\s*page\s+(\d+)\s*---/gi)];
  if (!markers.length) return [];
  // Page text inside the chunk: find which page bodies it contains.
  const bodies = fullText
    .trim()
    .split(/\n?---\s*page\s+\d+\s*---\n/i)
    .map((p) => p.trim());
  const nums = markers.map((m) => Number(m[1]));
  // When the text starts with a marker the first split piece is empty.
  const offset = bodies.length > nums.length ? 1 : 0;
  const out: number[] = [];
  nums.forEach((n, i) => {
    const body = bodies[i + offset];
    if (body && chunk.includes(body.slice(0, Math.min(200, body.length)))) out.push(n);
  });
  return out;
}

/** All page numbers marked in the transcript, or `[1]` when there are no markers. */
export function pagesInTranscript(fullText: string): number[] {
  const nums = [...fullText.matchAll(/---\s*page\s+(\d+)\s*---/gi)].map((m) => Number(m[1]));
  if (!nums.length) return [1];
  return [...new Set(nums)].sort((a, b) => a - b);
}

export type FailedChunk = {
  documentId: string;
  chunk: number;
  chunks: number;
  pages: number[];
  reason: ChunkFailureReason;
  attempts: number;
};

/** Per-page extraction outcome after retries (true = page read successfully). */
export type PageReadSuccess = {
  documentId: string;
  page: number;
  ok: boolean;
  reason?: ChunkFailureReason;
};

export type SubjectExtractResult = {
  rows: ExtractedSubjectRow[];
  /** True only when a page failed after retries (pagesFailed is non-empty). */
  partial: boolean;
  failedChunks: FailedChunk[];
  /** One flag per transcript page — the only source of the partial warning. */
  pageSuccess: PageReadSuccess[];
  /**
   * Found subjects still short of the transcript's printed total / term
   * blocks with every page read. Logged only: never a partial read or warning.
   */
  countShort?: boolean;
};

/** Page numbers that failed after retries, ascending and unique. */
export function failedPagesOf(pageSuccess: readonly PageReadSuccess[]): number[] {
  return [...new Set(pageSuccess.filter((p) => !p.ok).map((p) => p.page))].sort((a, b) => a - b);
}

/** "Some pages couldn't be read (page 3)." — null when every page was read. */
export function pagesFailedWarning(pagesFailed: readonly number[] | null | undefined): string | null {
  const pages = [...new Set(pagesFailed ?? [])].filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (!pages.length) return null;
  const list = pages.length === 1 ? `page ${pages[0]}` : `pages ${pages.slice(0, -1).join(", ")} and ${pages.at(-1)}`;
  return `Some pages couldn't be read (${list}).`;
}

/**
 * Chunk count for one transcript. Split only when the text is longer than
 * maxChunkChars — never force a split just because several API keys exist.
 * Short 2-page PDFs stay in one request so a single cut-off can continue
 * from the last code instead of marking page 2 unread.
 */
export function chunkCountFor(textLength: number, keyCount: number, maxChunkChars: number): number {
  void keyCount;
  const bySize = maxChunkChars > 0 ? Math.ceil(textLength / maxChunkChars) : 1;
  return Math.max(1, bySize);
}

/**
 * Extract subjects from transcript text via Groq.
 * Long transcripts are split by size (page markers first); short files stay in
 * one request. A cut-off continues from the last code. Partial ("Some pages
 * couldn't be read") comes only from per-page success flags after retries.
 */
export async function extractSubjectsDetailed(
  sources: TranscriptSource[],
  opts?: { deadlineMs?: number; keys?: GroqKey[]; call?: ChunkCall; backoffMs?: typeof EXTRACT_RETRY_BACKOFF_MS; maxChunkChars?: number },
): Promise<SubjectExtractResult> {
  const deadlineMs = opts?.deadlineMs ?? Date.now() + assessConfig.timeoutMs;
  const all: ExtractedSubjectRow[] = [];
  const failedChunks: FailedChunk[] = [];
  const pageSuccess: PageReadSuccess[] = [];
  let subjectsShort = false;

  const keys = opts?.keys ?? (groqIsConfigured() ? loadGroqKeys() : []);
  if (!keys.length) {
    console.error(
      "[assess] subject extract: no GROQ_API_KEY / GROQ_API_KEY_1..N configured",
    );
    return { rows: [], partial: false, failedChunks: [], pageSuccess: [] };
  }
  const maxChunkChars = opts?.maxChunkChars ?? assessConfig.extractMaxChunkChars;
  const call = opts?.call ?? defaultChunkCall;

  for (const source of sources) {
    if (!source.text?.trim()) continue;

    const parts = chunkCountFor(source.text.trim().length, keys.length, maxChunkChars);
    const chunks = splitForParallelKeys(source.text, parts);
    const paired = chunks.map((chunk, i) => ({ chunk, index: i, key: keys[i % keys.length]! }));

    console.log(
      `[assess] extract doc=${source.documentId} chars=${source.text.length} ` +
        `parts=${paired.length} keys=${[...new Set(paired.map((p) => p.key.name))].join(",")} ` +
        `parallel=${paired.length > 1} maxTokens=${SUBJECT_EXTRACT_MAX_TOKENS} ` +
        `requestMs=${assessConfig.extractRequestTimeoutMs}`,
    );

    // Keys run in parallel; chunks sharing a key are read one after another.
    const byKey = new Map<string, typeof paired>();
    for (const p of paired) byKey.set(p.key.name, [...(byKey.get(p.key.name) ?? []), p]);
    const outcomes: Array<{ index: number; outcome: ChunkOutcome }> = [];
    await Promise.all(
      [...byKey.values()].map(async (queue) => {
        for (const p of queue) {
          const outcome =
            Date.now() >= deadlineMs - 1500
              ? ({ ok: false, reason: "deadline", attempts: [] } as ChunkOutcome)
              : await extractChunkWithRetry(p.chunk, p.key, keys, deadlineMs, {
                  call,
                  backoffMs: opts?.backoffMs,
                  label: `doc=${source.documentId} part=${p.index + 1}/${paired.length}`,
                });
          outcomes.push({ index: p.index, outcome });
        }
      }),
    );
    outcomes.sort((a, b) => a.index - b.index);

    // Per-page flags: start unknown, then set from each chunk's final outcome.
    const pageOk = new Map<number, { ok: boolean; reason?: ChunkFailureReason }>();
    for (const page of pagesInTranscript(source.text)) {
      pageOk.set(page, { ok: true });
    }

    let docRows: ExtractedSubjectRow[] = [];
    const docFailed: FailedChunk[] = [];
    for (const { index, outcome } of outcomes) {
      const pages = pagesInChunk(paired[index]!.chunk, source.text);
      const covered = pages.length ? pages : pagesInTranscript(source.text);
      if (!outcome.ok) {
        for (const page of covered) {
          pageOk.set(page, { ok: false, reason: outcome.reason });
        }
        docFailed.push({
          documentId: source.documentId,
          chunk: index + 1,
          chunks: paired.length,
          pages: covered,
          reason: outcome.reason,
          attempts: outcome.attempts.length,
        });
        console.error(
          `[assess] subject extract incomplete doc=${source.documentId} part=${index + 1}/${paired.length} ` +
            `pages=${covered.join(",")} reason=${outcome.reason} attempts=${outcome.attempts.length}`,
        );
        continue;
      }
      for (const page of covered) {
        // Keep a prior fail: success on another chunk does not clear it.
        if (pageOk.get(page)?.ok === false) continue;
        pageOk.set(page, { ok: true });
      }
      for (const row of outcome.rows) {
        docRows.push({
          ...applyDegreeHint(row, source.degreeLevelHint),
          documentId: source.documentId,
        });
      }
    }
    docRows = dedupeSubjects(docRows);

    const expected = expectedSubjectCountFromTranscript(source.text);
    if (subjectsStillIncomplete(docRows.length, expected.expected)) {
      console.warn(
        `[assess] subject extract count short doc=${source.documentId} ` +
          `found=${docRows.length} expected=${expected.expected} via=${expected.method} — continuing from last code`,
      );
      const continued = await continueSubjectsAfterCutoff(
        source.text,
        docRows,
        keys[0]!,
        call,
        assessConfig.extractRequestTimeoutMs,
        deadlineMs,
        `doc=${source.documentId} count-gap`,
      );
      docRows = dedupeSubjects(
        continued.map((row) => ({
          ...applyDegreeHint(row, source.degreeLevelHint),
          documentId: source.documentId,
        })),
      );
    }

    const stillShort = subjectsStillIncomplete(docRows.length, expected.expected);
    if (stillShort) subjectsShort = true;

    const failedPages = [...pageOk.entries()]
      .filter(([, s]) => !s.ok)
      .map(([page]) => page)
      .sort((a, b) => a - b);
    const pageFailed = failedPages.length > 0;

    for (const [page, s] of [...pageOk.entries()].sort((a, b) => a[0] - b[0])) {
      pageSuccess.push({
        documentId: source.documentId,
        page,
        ok: s.ok,
        ...(s.reason && !s.ok ? { reason: s.reason } : {}),
      });
    }

    // Partial only from real page failures after retry. A short count with every
    // page read is logged, never a warning.
    if (pageFailed || stillShort) {
      console.error(
        `[assess] subject extract PARTIAL doc=${source.documentId} ` +
          `found=${docRows.length} expected=${expected.expected ?? "n/a"} via=${expected.method} ` +
          `failedPages=${failedPages.length ? failedPages.join(",") : "none"} stillShort=${stillShort} ` +
          `failedChunks=${docFailed.length}`,
      );
      if (pageFailed) failedChunks.push(...docFailed);
    }

    all.push(...docRows);
  }

  return {
    rows: dedupeSubjects(all),
    partial: failedPagesOf(pageSuccess).length > 0,
    failedChunks,
    pageSuccess,
    ...(subjectsShort ? { countShort: true } : {}),
  };
}

/** Rows only (callers that do not track partial reads). */
export async function extractSubjectsFromTranscripts(
  sources: TranscriptSource[],
  opts?: { deadlineMs?: number },
): Promise<ExtractedSubjectRow[]> {
  return (await extractSubjectsDetailed(sources, opts)).rows;
}

/**
 * Legacy (v1) cache key: transcript ids/texts + CV text only. Kept so subjects
 * persisted by older runs can still be reused without re-extraction.
 */
export function hashAssessmentInput(
  transcripts: Array<{ id: string; text: string }>,
  cvText: string | null,
): string {
  const h = createHash("sha256");
  for (const t of transcripts) {
    h.update(t.id);
    h.update("\0");
    h.update(t.text);
    h.update("\0");
  }
  h.update(cvText ?? "");
  return h.digest("hex");
}

/** Hash of exactly what subject extraction depends on (transcripts + degree levels). */
export function hashSubjectInput(
  transcripts: Array<{ id: string; text: string; degreeLevel?: string | null; sha256?: string | null }>,
): string {
  const h = createHash("sha256");
  // File bytes (sha256) + parser version, so a new case with the same PDF
  // shares the subject cache. Without a file hash, the document id is used.
  h.update(`subjects-${SUBJECT_PARSER_VERSION}\0${TRANSCRIPT_PARSER_VERSION}\0`);
  const byFile =
    transcripts.length > 0 && transcripts.every((t) => !!t.sha256?.trim());
  const ordered = [...transcripts].sort((a, b) => {
    const ak = byFile ? a.sha256!.trim() : a.id;
    const bk = byFile ? b.sha256!.trim() : b.id;
    return ak.localeCompare(bk);
  });
  for (const t of ordered) {
    h.update(byFile ? t.sha256!.trim() : t.id);
    h.update("\0");
    h.update(t.degreeLevel ?? "");
    h.update("\0");
    h.update(t.text);
    h.update("\0");
  }
  return h.digest("hex");
}

/**
 * Full scoring cache key: subject hash + everything else that changes the
 * score (CV, confirmed experience, qualifications / degree selections, rubric
 * files, scoring config). Values are serialised with sorted keys.
 */
export function hashScoringInput(parts: Record<string, unknown>): string {
  return createHash("sha256")
    .update("score-v4\0") // v4: duration counts the span studied
    .update(stableStringify(parts))
    .digest("hex");
}

export function stableStringify(value: unknown): string {
  if (value === undefined) return "null";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .sort()
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
    .join(",")}}`;
}

/**
 * Degree level named by a qualification / transcript title, or null when the
 * title does not say. Checked most-specific first ("Advanced Diploma" before
 * "Diploma", "Associate Degree" before "Degree").
 */
export function degreeLevelFromTitle(
  title: string | null | undefined,
): QualificationType | null {
  const t = (title ?? "").toLowerCase();
  if (!t.trim()) return null;
  if (/\bassociate\s+(?:degree|of\b)|\bassoc\.?\s+deg/.test(t)) return "associate_degree";
  if (/\badv(?:anced|\.)?\s+dip(?:loma|\.)?\b/.test(t)) return "advanced_diploma";
  if (
    /\b(?:master|masters|master's|m\.?\s?sc|m\.?\s?eng|m\.?\s?tech|m\.?\s?e\.?|mba|mphil)\b/.test(
      t,
    )
  ) {
    return "master";
  }
  if (
    /\b(?:bachelor|bachelors|bachelor's|b\.?\s?sc|b\.?\s?eng|b\.?\s?tech|b\.?e\.|b\.?s\.)(?=\W|$)/.test(t)
  ) {
    return "bachelor";
  }
  // Graduate / postgraduate diplomas sit above a bachelor: not a diploma-level group.
  if (/\b(?:post\s*-?\s*graduate|graduate)\s+diploma\b/.test(t)) return null;
  // PBTE "DAE" is Diploma of Associate Engineer (a diploma, not a degree).
  if (/\bdae\b/.test(t) || /\bdiploma\b/.test(t)) return "diploma";
  return null;
}

/**
 * Map Document.degreeLevel (+ the qualification title at that level, when
 * known) to the subject qualification used for scoring. The DB enum has no
 * associate degree, so an "Associate Degree …" title refines a diploma /
 * advanced-diploma / unlabelled document; a document without a level falls
 * back to whatever level its title names.
 */
export function degreeLevelToQualification(
  level: string | null | undefined,
  degreeTitle?: string | null,
): QualificationType | "unknown" {
  const fromTitle = degreeLevelFromTitle(degreeTitle);
  // Title-derived Diploma / Advanced Diploma / Associate Degree beats a mismatched Bachelor/Master upload tag.
  if (
    (level === "bachelor" || level === "master") &&
    (fromTitle === "diploma" || fromTitle === "advanced_diploma" || fromTitle === "associate_degree")
  ) {
    return fromTitle;
  }
  if (level === "bachelor") return "bachelor";
  if (level === "master") return "master";
  if (level === "diploma" || level === "advanced_diploma") {
    return fromTitle === "associate_degree" ? "associate_degree" : level;
  }
  if (!level) return fromTitle ?? "unknown";
  return "unknown";
}
