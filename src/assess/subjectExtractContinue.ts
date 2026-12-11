/**
 * Subject-extract continue + completeness checks.
 * Truncation (finish_reason=length / mid-JSON) used to drop a whole chunk;
 * we salvage what was returned and re-ask for the rest from the last code.
 */
import type { ExtractedSubjectRow } from "./schemas.js";
import { subjectNameToExtractedRow } from "./schemas.js";

export type CompactSubject = {
  name: string;
  code: string | null;
  credits: number | string | null;
  yearOrSemester: string | number | null;
  entryStatus: string | null;
};

/** Map compact or verbose LLM subject objects into one shape. */
export function normalizeLlmSubject(raw: Record<string, unknown>): CompactSubject | null {
  const name = String(raw.name ?? raw.n ?? "").trim();
  if (!name) return null;
  const codeRaw = raw.code ?? raw.c;
  const credits = (raw.credits ?? raw.cr ?? null) as number | string | null;
  const yearOrSemester = (raw.yearOrSemester ?? raw.y ?? null) as string | number | null;
  const entryStatus = (raw.entryStatus ?? raw.e ?? null) as string | null;
  return {
    name,
    code: codeRaw == null || codeRaw === "" ? null : String(codeRaw),
    credits,
    yearOrSemester,
    entryStatus: entryStatus == null || entryStatus === "" ? null : String(entryStatus),
  };
}

export function compactSubjectsToRows(items: CompactSubject[]): ExtractedSubjectRow[] {
  return items.map((s) =>
    subjectNameToExtractedRow(s.name, s.code, {
      credits: s.credits,
      yearOrSemester: s.yearOrSemester,
      entryStatus: s.entryStatus,
    }),
  );
}

/**
 * Pull complete subject objects out of a truncated JSON payload.
 * Used when finish_reason=length or JSON.parse fails mid-array.
 */
export function salvageSubjectsFromTruncatedJson(text: string): CompactSubject[] {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  if (!trimmed) return [];

  try {
    const parsed = JSON.parse(trimmed) as { subjects?: unknown; s?: unknown };
    const list = parsed.subjects ?? parsed.s;
    if (Array.isArray(list)) {
      return list
        .filter((row): row is Record<string, unknown> => !!row && typeof row === "object")
        .map((row) => normalizeLlmSubject(row))
        .filter((row): row is CompactSubject => row != null);
    }
  } catch {
    /* fall through to brace salvage */
  }

  const out: CompactSubject[] = [];
  const arrayMatch = trimmed.match(/"(?:subjects|s)"\s*:\s*\[([\s\S]*)/);
  const body = arrayMatch?.[1] ?? trimmed;
  const objectRe = /\{[^{}]*\}/g;
  for (const m of body.matchAll(objectRe)) {
    try {
      const obj = JSON.parse(m[0]) as Record<string, unknown>;
      const row = normalizeLlmSubject(obj);
      if (row) out.push(row);
    } catch {
      /* skip incomplete object */
    }
  }
  return out;
}

export function lastSubjectCursor(rows: readonly CompactSubject[]): {
  code: string | null;
  name: string | null;
} {
  const last = rows[rows.length - 1];
  if (!last) return { code: null, name: null };
  return { code: last.code, name: last.name };
}

export function subjectExtractContinueUserPrompt(
  chunk: string,
  already: readonly CompactSubject[],
): string {
  const cursor = lastSubjectCursor(already);
  const listed = already
    .slice(-12)
    .map((s) => `- ${s.code ? `${s.code} ` : ""}${s.name}`)
    .join("\n");
  const after =
    cursor.code || cursor.name
      ? `Continue AFTER the last returned subject` +
        (cursor.code ? ` (code ${cursor.code})` : "") +
        (cursor.name ? ` "${cursor.name}"` : "") +
        `. Do not repeat any subject already listed.`
      : `Continue extracting subjects. Do not repeat any already listed.`;
  return `The previous JSON response was cut off or incomplete. ${after}

Already extracted (do not repeat):
${listed || "(none)"}

Return ONLY new subjects still in this transcript text, same compact JSON schema.
---
${chunk}
---`;
}

/** Table header row printed above subject lines — never a subject. */
export function isSubjectTableHeader(line: string): boolean {
  const t = line.replace(/\s+/g, " ").trim();
  if (!t) return false;
  if (
    /^(?:(?:course|subject|unit)\s+)?(?:code|title|name)(?:\s+(?:course|subject|unit))?(?:\s+(?:title|name|code))?(?:\s+(?:credits?|grade|marks?|cr\.?|gr\.?))+$/i.test(
      t,
    ) ||
    /^(?:course|subject|unit)\s*(?:code|title|name)?(?:\s*\/\s*|\s+)(?:course|subject|unit)?\s*(?:title|name|code)?(?:\s*(?:credits?|grade|marks?|cr\.?|gr\.?))?$/i.test(
      t,
    )
  ) {
    return true;
  }
  if (/^(?:code|title|name)\s+(?:credits?|grade|marks?)\b/i.test(t)) return true;
  if (/^(?:s\.?\s*no\.?|sr\.?\s*no\.?|#)\s+(?:course|subject|code|title)\b/i.test(t)) return true;
  return false;
}

/**
 * Expected subject count from an explicit total line, else from listed
 * term-block subject lines (codes / titled rows under Year/Semester headings).
 * Skips table headers and elective/option menu blocks.
 */
export function expectedSubjectCountFromTranscript(text: string): {
  expected: number | null;
  method: string;
} {
  const trimmed = text.trim();
  if (!trimmed) return { expected: null, method: "empty" };

  const total =
    trimmed.match(
      /\b(?:total|no\.?\s*of|number\s+of)\s+subjects?\s*[:=]?\s*(\d{1,3})\b/i,
    ) ??
    trimmed.match(/\bsubjects?\s*(?:listed|printed|offered)?\s*[:=]\s*(\d{1,3})\b/i);
  if (total) {
    const n = Number(total[1]);
    if (n >= 5 && n <= 200) return { expected: n, method: "printed_total" };
  }

  const lines = trimmed.split(/\r?\n/);
  const codes = new Set<string>();
  let listed = 0;
  let inBlock = false;
  let inReexam = false;
  let inOptionList = false;
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    if (
      /\b(?:supplementary|suppl\.?|repeat(?:ed|ing)?|re-?exam|re-?appear|re-?sit|backlog)\b/i.test(
        t,
      ) &&
      !/\b(?:semester|sem\.?\s*\d|year\s+\d|trimester|term\s+\d)\b/i.test(t)
    ) {
      // Supplementary / re-exam blocks are not new programme subjects for the total.
      inReexam = true;
      inBlock = false;
      inOptionList = false;
      continue;
    }
    // Elective / option menus list choices, not enrolled subjects.
    if (
      /^(?:elective\s+options?|optional\s+subjects?|choose\s+(?:one|two|\d+)\s+(?:of|from)|available\s+electives?)\b/i.test(
        t,
      ) ||
      /\b(?:elective|option)\s+list\b/i.test(t)
    ) {
      inOptionList = true;
      inBlock = false;
      continue;
    }
    // Term headings only — not subject titles that mention "Year" (e.g. "Final Year Project").
    if (
      /^(?:year|yr|level|semester|sem\.?|trimester|term|part|fall|winter|spring|summer)\b/i.test(t) &&
      /\d|[ivx]+/i.test(t) &&
      t.length < 80 &&
      !/\b[A-Z]{2,4}\d{2,4}[A-Z]?\b/.test(t)
    ) {
      inBlock = true;
      inReexam = false;
      inOptionList = false;
      continue;
    }
    if (/---\s*page\s+\d+\s*---/i.test(t)) {
      inBlock = true;
      inReexam = false;
      inOptionList = false;
      continue;
    }
    if (inReexam || inOptionList) continue;
    if (!inBlock) continue;
    if (
      /^(?:gpa|cgpa|spi|cpi|sgpa|total|grand\s+total|result|pass|fail|page\b|university|faculty|name\s*:|programme|branch|date\s+of)\b/i.test(
        t,
      )
    ) {
      continue;
    }
    // Table header rows (Course Code / Subject Name / Credits / Grade).
    if (isSubjectTableHeader(t)) continue;
    const code = t.match(/\b([A-Z]{2,4}\d{2,4}[A-Z]?)\b/);
    if (code) {
      const key = code[1]!.toUpperCase();
      if (!codes.has(key)) {
        codes.add(key);
        listed += 1;
      }
      continue;
    }
    // Titled subject line with a trailing grade (no printed code).
    if (
      /\b[A-Za-z][A-Za-z0-9 &\-\/(),.]{5,80}\b/.test(t) &&
      /\b(?:[A-F][+-]?|pass|credit|exempt|hd)\b/i.test(t)
    ) {
      listed += 1;
    }
  }
  if (listed >= 5) return { expected: listed, method: "term_block_lines" };
  return { expected: null, method: "none" };
}

/** True when the read is still short of the transcript's listed subjects. */
export function subjectsStillIncomplete(
  found: number,
  expected: number | null,
  opts?: { tolerance?: number },
): boolean {
  if (expected == null || expected <= 0) return false;
  const tol = opts?.tolerance ?? 0;
  return found + tol < expected;
}
