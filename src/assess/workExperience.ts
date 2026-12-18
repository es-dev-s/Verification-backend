import type { QualificationInfo } from "./qualificationCheck.js";
import { completionYearOf, scoringQualification } from "./qualificationYear.js";

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** Month index (year * 12 + month) for CV dates and transcript completion dates. */
export function monthIndex(raw: string | null | undefined, now: Date, end = false): number | null {
  const s = (raw ?? "").trim().toLowerCase();
  if (!s) return null;
  if (/present|current|ongoing|till date|to date|now/.test(s)) return now.getFullYear() * 12 + now.getMonth();
  const named = s.match(/([a-z]{3,9})\.?\s*,?\s*((?:19|20)\d{2})/);
  if (named) {
    const month = MONTHS.indexOf(named[1]!.slice(0, 3));
    if (month >= 0) return Number(named[2]) * 12 + month;
  }
  const monthFirst = s.match(/\b(\d{1,2})\s*[/.-]\s*((?:19|20)\d{2})\b/);
  if (monthFirst && Number(monthFirst[1]) >= 1 && Number(monthFirst[1]) <= 12) {
    return Number(monthFirst[2]) * 12 + Number(monthFirst[1]) - 1;
  }
  const yearFirst = s.match(/\b((?:19|20)\d{2})\s*[/.-]\s*(\d{1,2})\b/);
  if (yearFirst && Number(yearFirst[2]) >= 1 && Number(yearFirst[2]) <= 12) {
    return Number(yearFirst[1]) * 12 + Number(yearFirst[2]) - 1;
  }
  const year = s.match(/\b((?:19|20)\d{2})\b/);
  return year ? Number(year[1]) * 12 + (end ? 11 : 0) : null;
}

const COMPLETION_DATE = /\b(?:date\s+of\s+(?:course\s+|degree\s+|program(?:me)?\s+)?(?:completion|graduation|passing|final\s+exam(?:ination)?)|completion\s+date|graduated(?:\s+on)?|completed\s+on|month\s*(?:&|and)\s*year\s+of\s+(?:the\s+)?final\s+exam(?:ination)?)\s*[:\-]?\s*([^\r\n]{1,40})/gi;

export type CompletionDocument = { type: string; status: string; degreeLevel: string | null; text: string | null };

export function formatMonthIndex(index: number): string {
  return `${Math.floor(index / 12)}-${String(index % 12 + 1).padStart(2, "0")}`;
}

/** Detected completion as YYYY-MM or YYYY, preserving the precision of the evidence. */
export function inferredCompletionPeriod(
  qualification: QualificationInfo,
  documents: readonly CompletionDocument[],
  single: boolean,
  now = new Date(),
): string | null {
  const certificates = documents.filter((d) => d.type === "CERTIFICATE" && d.status === "DONE" &&
    (d.degreeLevel === (qualification.rawLevel ?? qualification.level) || (!d.degreeLevel && single)));
  const texts = [...(qualification.texts ?? []), ...certificates.map((d) => d.text ?? "")];
  const { year } = completionYearOf([{ ...qualification, completionDateOverride: null }]);
  const dates = texts.flatMap((text) => [...text.matchAll(COMPLETION_DATE)].map((match) => match[1]!));
  const periods = dates.filter((date) => /\b(?:19|20)\d{2}\b/.test(date)).flatMap((date) => {
    const start = monthIndex(date, now);
    const end = monthIndex(date, now, true);
    if (start == null || end == null || (year != null && Math.floor(end / 12) !== year)) return [];
    return [{ end, hasMonth: start === end }];
  }).sort((a, b) =>
    Math.floor(b.end / 12) - Math.floor(a.end / 12) || Number(b.hasMonth) - Number(a.hasMonth) || b.end - a.end,
  );
  const latest = periods[0];
  if (latest?.hasMonth) return formatMonthIndex(latest.end);
  const completionYear = year ?? (latest ? Math.floor(latest.end / 12) : null);
  return completionYear == null ? null : String(completionYear);
}

/** First full month after completion. With only a year, start the next year. */
export function experienceEligibleFrom(
  qualifications: readonly QualificationInfo[],
  documents: readonly CompletionDocument[] = [],
  now = new Date(),
): number | null {
  const qualification = scoringQualification(qualifications);
  if (!qualification) return null;
  const completion = qualification.completionDateOverride ??
    inferredCompletionPeriod(qualification, documents, qualifications.length === 1, now);
  if (!completion) return null;
  const [year, month = "12"] = completion.split("-");
  return Number(year) * 12 + Number(month);
}

export function isStudyExperience(title: string | null | undefined): boolean {
  return /\b(?:industrial\s+(?:training|visits?|tours?|placements?|attachments?)|(?:site|field|plant|factory|study)\s+(?:visits?|tours?)|intern(?:ship)?s?|studentship|(?:student|academic|curricular|university|clinical)\s+(?:training|placement|attachment|practicum)|practicum|work\s+experience\s+placement)\b/i.test(title ?? "");
}

/** Eligible CV span in whole months, represented as [start, end). */
export function postQualificationSpan(
  job: { title?: string | null; start?: string | null; end?: string | null },
  eligibleFrom: number | null,
  now: Date,
): [number, number] | null {
  if (eligibleFrom == null || !job.title?.trim() || isStudyExperience(job.title)) return null;
  const start = monthIndex(job.start, now);
  const end = monthIndex(job.end, now, true);
  if (start == null || end == null || start < eligibleFrom) return null;
  const b = Math.min(end, now.getFullYear() * 12 + now.getMonth()) + 1;
  return b > start ? [start, b] : null;
}
