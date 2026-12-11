/**
 * Text window for the single-key degree read.
 * Subjects stay split across every Groq key. This window is only the opening
 * and the closing of a transcript, where the qualification and the award are
 * printed. The unit table in the middle is left for subject extraction.
 */
import { heuristicsEducationFromText, inferCountryFromEducation } from "./heuristics.js";
import type { EducationExtract } from "./schemas.js";

const HEAD_CHARS = 4_000;
const TAIL_CHARS = 3_000;
const PAGE_MARK = /---\s*page\s+\d+\s*---/i;

function cap(page: string, max: number): string {
  const trimmed = page.trim();
  return trimmed.length <= max ? trimmed : trimmed.slice(0, max).trim();
}

export function degreeReaderWindow(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "";

  const pages = trimmed
    .split(PAGE_MARK)
    .map((page) => page.trim())
    .filter(Boolean);

  if (pages.length >= 2) {
    const first = pages[0]!;
    const last = pages[pages.length - 1]!;
    const head = cap(first, HEAD_CHARS);
    const tail = cap(last, TAIL_CHARS);
    if (head === tail) return head;
    const omitted =
      pages.length > 2 || first.length > HEAD_CHARS || last.length > TAIL_CHARS;
    const glue = omitted ? "\n\n--- later pages omitted ---\n\n" : "\n\n";
    return `${head}${glue}${tail}`;
  }

  if (trimmed.length <= HEAD_CHARS + TAIL_CHARS) return trimmed;
  const head = trimmed.slice(0, HEAD_CHARS).trim();
  const tail = trimmed.slice(-TAIL_CHARS).trim();
  return `${head}\n\n--- later pages omitted ---\n\n${tail}`;
}

const TEXT_FIELDS = [
  "degreeTitle",
  "institution",
  "country",
  "start",
  "end",
  "statedDuration",
] as const;

/** First page (or opening window) — where ME/MSc/MBA and diploma awards are printed. */
export function page1HeaderText(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  const pages = trimmed
    .split(PAGE_MARK)
    .map((page) => page.trim())
    .filter(Boolean);
  if (pages.length >= 1) return cap(pages[0]!, HEAD_CHARS);
  return cap(trimmed, HEAD_CHARS);
}

/**
 * Fill only the fields Groq left empty. A value Groq already returned is kept,
 * including when the label reader would have chosen something else.
 * Empty ME/MEng/MSc/MBA titles get a page-1 header retry so they do not stay null.
 */
export function fillEmptyEducationFields(
  extract: EducationExtract,
  fullText: string,
  opts: { isCv?: boolean } = {},
): EducationExtract {
  const guessed = heuristicsEducationFromText(fullText);
  const next: EducationExtract = { ...extract };
  for (const field of TEXT_FIELDS) {
    if (next[field]?.trim()) continue;
    // Transcripts / certificates: country only from the lookup below. A CV keeps
    // its Education-block lookup (same unique-match rule).
    if (field === "country" && !opts.isCv) continue;
    const value = guessed[field];
    if (value?.trim()) next[field] = value;
  }
  // Page-1 header retry when the title is still empty (masters / diploma headers).
  if (!next.degreeTitle?.trim()) {
    const header = page1HeaderText(fullText);
    if (header) {
      const fromHeader = heuristicsEducationFromText(header);
      if (fromHeader.degreeTitle?.trim()) next.degreeTitle = fromHeader.degreeTitle;
      if (!next.institution?.trim() && fromHeader.institution?.trim()) {
        next.institution = fromHeader.institution;
      }
    }
  }
  // Country from institution / address / letterhead when still blank: only when
  // exactly one country matches — never invented. A CV letterhead is the
  // applicant's own address, not the institution's.
  if (!next.country?.trim()) {
    const inferred = inferCountryFromEducation({
      institution: next.institution,
      text: opts.isCv ? null : fullText,
    });
    if (inferred?.trim()) next.country = inferred;
  }
  return next;
}
