/**
 * Single source of truth for programme duration from transcript text.
 *
 * Called once in the transcript read route (after extraction, before the
 * read cache is written) and by countDuration, which every screen and Gate 1
 * use. Nothing downstream may replace its result except the assessor's own
 * entry. Do not add a parallel duration guess elsewhere.
 *
 * Rules:
 * - Use the HIGHEST term number printed, never the count of visible blocks.
 * - Semesters → ceil(max / 2) years; trimesters → ceil(max / 3) years.
 * - "Year N Part I/II" → N years; Year / Level N (Level 100–400 → 1–4) → N years.
 * - An explicit header duration that disagrees with the term headings is a
 *   conflict: no years are returned and the case goes to manual review.
 */

export type DurationBlockUnit = "semester" | "trimester" | "quarter" | "term" | "year" | "part" | "calendar";

export type DurationConflict = {
  kind: "header_vs_blocks";
  headerYears: number;
  blockYears: number;
  headerLabel: string;
  blockLabel: string;
  /** Unit of the term headings and the highest number printed (e.g. semester, 8). */
  blockUnit: DurationBlockUnit;
  blockMax: number;
  /** "Duration conflict: header says 3 years, transcript shows 8 semesters". */
  message: string;
};

export type ProgrammeDurationResult = {
  /** Years when confident; null on conflict or when nothing usable is printed. */
  years: number | null;
  /** Short method label for logs and UI. */
  source: string | null;
  /** Header vs block disagreements — route to manual review with DURATION_CONFLICT. */
  conflicts: DurationConflict[];
  /** Term numbers missing before the first printed block (e.g. Semesters 1–2 when only 3–6 appear). */
  missingEarlyTerms: number[];
  /** Unit of the term headings used (null when the header alone decided or nothing was found). */
  unit: DurationBlockUnit | null;
  /** Lowest and highest term number printed in that unit. */
  firstTerm: number | null;
  maxTerm: number | null;
  /**
   * At least half the programme's terms are missing before the first printed
   * block (Semesters 7–8 only): a partial record, not a programme length.
   */
  partial: boolean;
};

const WORD_NUM: Record<string, number> = {
  first: 1,
  second: 2,
  third: 3,
  fourth: 4,
  fifth: 5,
  sixth: 6,
  seventh: 7,
  eighth: 8,
  ninth: 9,
  tenth: 10,
  eleventh: 11,
  twelfth: 12,
};

const ROMAN: Record<string, number> = {
  i: 1,
  ii: 2,
  iii: 3,
  iv: 4,
  v: 5,
  vi: 6,
  vii: 7,
  viii: 8,
  ix: 9,
  x: 10,
  xi: 11,
  xii: 12,
};

const ORDINAL_WORDS = "twelfth|eleventh|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth";

const HEAD_NUM = `\\d{1,2}(?:st|nd|rd|th)?|${ORDINAL_WORDS}|xii|xi|viii|vii|iii|ii|iv|vi|ix|i|v|x`;

const UNIT_PLURAL: Record<DurationBlockUnit, string> = {
  semester: "semesters",
  trimester: "trimesters",
  quarter: "quarters",
  term: "terms",
  year: "years",
  part: "parts",
  calendar: "academic years",
};

function toNum(tok: string | undefined): number | null {
  if (!tok) return null;
  const t = tok.toLowerCase().trim();
  // OCR: lowercase L or pipe used as "1".
  if (t === "l" || t === "|") return 1;
  const d = t.match(/^(\d{1,2})/);
  if (d) return Number(d[1]);
  return WORD_NUM[t] ?? ROMAN[t] ?? null;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function summarizeInput(text: string): string {
  const lines = text.split(/\r?\n/).filter((l) => l.trim()).length;
  const chars = text.length;
  const hasHeader = /\b(?:duration|programme\s+length|program\s+length)\b/i.test(text);
  const hasSem = /\bsem(?:ester)?\b/i.test(text);
  const hasYear = /\b(?:year|yr|part|level|trimester|term)\b/i.test(text);
  return `chars=${chars} lines=${lines} header=${hasHeader} sem=${hasSem} yearLike=${hasYear}`;
}

/**
 * OCR clean-up before number extraction: "Semester l" / "SEMESTER-1" / "Sem 1",
 * and ordinal words glued to the previous token ("TOTALEIGHTH Semester").
 */
function normalizeSemesterOcr(text: string): string {
  return text
    .replace(new RegExp(`([a-z0-9)])(${ORDINAL_WORDS})(?=\\s*sem(?:ester)?\\b)`, "gi"), "$1 $2")
    .replace(/\bSEMESTER[\s\-–—.:]*([l|I])\b/gi, "Semester 1")
    .replace(/\bSem(?:ester)?[\s\-–—.:]+([l|])\b/gi, "Semester 1")
    .replace(/\bSEMESTER[\s\-–—.:]*(\d{1,2})\b/gi, "Semester $1")
    .replace(/\bSem\.?\s*[\-–—:]?\s*(\d{1,2})\b/gi, "Semester $1");
}

/** Explicit duration in the header / programme block (not footer issue dates). */
export function parseHeaderDurationYears(
  text: string,
): { years: number; label: string; text: string } | null {
  const LEAD =
    "(?:programme\\s+length|program\\s+length|duration(?:\\s+of\\s+(?:the\\s+)?(?:programme|program|course|study))?|(?:programme|program|course)\\s+duration|(?:normal|standard|prescribed)\\s+duration)";
  const yearPatterns: RegExp[] = [
    new RegExp(`\\b${LEAD}\\s*[:\\-–—]?\\s*(\\d{1,2}(?:\\.\\d)?)\\s*(?:years?|yrs?)\\b`, "i"),
    /\b(\d{1,2}(?:\.\d)?)\s*(?:years?|yrs?)\s+(?:duration|programme|program|course)\b/i,
  ];
  const termPattern = new RegExp(`\\b${LEAD}\\s*[:\\-–—]?\\s*(\\d{1,2})\\s*(semesters?|trimesters?)\\b`, "i");

  const accept = (m: RegExpMatchArray, years: number) => {
    if (!Number.isFinite(years) || years < 1 || years > 8) return null;
    // Skip experience / employment durations.
    const at = m.index ?? 0;
    const window = text.slice(Math.max(0, at - 40), at + m[0].length + 20);
    if (/\b(?:experience|employment|worked|consultancy)\b/i.test(window)) return null;
    return {
      years,
      label: `header ${plural(years, "year")}`,
      text: m[0].replace(/\s+/g, " ").trim(),
    };
  };

  for (const re of yearPatterns) {
    const m = text.match(re);
    if (!m?.[1]) continue;
    const hit = accept(m, Number(m[1]));
    if (hit) return hit;
  }
  const t = text.match(termPattern);
  if (t?.[1] && t[2]) {
    const n = Number(t[1]);
    const perYear = /^tri/i.test(t[2]) ? 3 : 2;
    const hit = accept(t, Math.ceil(n / perYear));
    if (hit) return hit;
  }
  return null;
}

type BlockSignal = {
  years: number;
  label: string;
  unit: DurationBlockUnit;
  first: number;
  last: number;
  missingEarlyTerms: number[];
  partial?: boolean;
  /** Diagnostic: unique term numbers used and how they became years. */
  trace?: string;
};

function isPartial(first: number, last: number): boolean {
  return (first - 1) * 2 >= last && first > 1;
}

function missingBefore(first: number): number[] {
  const out: number[] = [];
  for (let i = 1; i < first; i++) out.push(i);
  return out;
}

/** "after 4th semester", "up to 6th semester": a mention, not a heading. */
const NOT_A_HEADING_BEFORE_RE = /\b(?:after|before|up\s*to|upto|till|until|of|in|from)\s+(?:the\s+)?$/i;

/** Mentions, GPA digits glued to the unit ("9.9Semester") and credit-hour summaries ("Semester CH:"). */
function isNotAHeading(before: string, after: string): boolean {
  if (NOT_A_HEADING_BEFORE_RE.test(before.slice(-20))) return true;
  if (/\d\.$/.test(before)) return true;
  return /^\s*[-:#.]?\s*(?:C\.?\s*H\.?\b|credit\s*hours?\b)/i.test(after);
}

/** Numbers after / before a unit word on each line (repeat sittings skipped). */
function numbersFor(
  text: string,
  unitRe: string,
  max: number,
  skipLine?: (line: string, before: string) => boolean,
): number[] {
  const found: number[] = [];
  // "Semester : SE3" (some Indian universities prefix the number with SE).
  const reThen = new RegExp(
    `(?<![a-z0-9])(?:${unitRe})\\.?\\s*[-:#.]?\\s*(?:se\\s?(?=\\d))?(${HEAD_NUM}|[l|])(?![a-z0-9])`,
    "gi",
  );
  const reBefore = new RegExp(`(?<![a-z0-9])(${HEAD_NUM})\\s*[-:#.]?\\s*(?:${unitRe})(?![a-z0-9])`, "gi");
  for (const line of text.split("\n")) {
    if (/\b(?:supplementary|suppl\.?|repeat|re-?sit|backlog)\b/i.test(line)) continue;
    for (const re of [reThen, reBefore]) {
      re.lastIndex = 0;
      for (const m of line.matchAll(re)) {
        const at = m.index ?? 0;
        const before = line.slice(0, at);
        if (skipLine?.(line, before)) continue;
        if (isNotAHeading(before, line.slice(at + m[0].length))) continue;
        const n = toNum(m[1]);
        if (n != null && n >= 1 && n <= max) found.push(n);
      }
    }
  }
  return found;
}

/**
 * "Year 2 Semester 1" / "Level 300 Semester 2": semesters restart each year,
 * so the running index is (year − 1) × 2 + semester (Year 4 Semester 2 → 8).
 */
function yearSemesterIndexes(text: string): number[] {
  const out: number[] = [];
  const re = new RegExp(
    `\\b(?:year|yr|level)[ \\t]*[-:#.]?[ \\t]*(${HEAD_NUM}|\\d{3})[ \\t]*[,\\-–—/]?[ \\t]*sem(?:ester)?\\.?[ \\t]*[-:#.]?[ \\t]*(${HEAD_NUM}|[l|])(?![a-z0-9])`,
    "gi",
  );
  for (const line of text.split("\n")) {
    if (/\b(?:supplementary|suppl\.?|repeat|re-?sit|backlog)\b/i.test(line)) continue;
    for (const m of line.matchAll(re)) {
      const rawYear = m[1]!;
      const year = /^\d{3}$/.test(rawYear) ? Math.floor(Number(rawYear) / 100) : toNum(rawYear);
      const sem = toNum(m[2]);
      if (year == null || sem == null || year < 1 || year > 8 || sem < 1 || sem > 2) continue;
      out.push((year - 1) * 2 + sem);
    }
  }
  return out;
}

function semesterNumbers(text: string): number[] {
  const normalized = normalizeSemesterOcr(text);
  // The number before "Semester" in "Year 2 Semester 1" belongs to the year;
  // those pairs are counted by yearSemesterIndexes instead.
  const running = numbersFor(normalized, "sem(?:ester)?", 16, (_line, before) =>
    /\b(?:year|yr|level|part)\s*[-:#.]?\s*(?:\S+\s*[,\-–—/]?\s*)?$/i.test(before),
  );
  return [...running, ...yearSemesterIndexes(normalized)];
}

function trimesterNumbers(text: string): number[] {
  return numbersFor(text, "trimester|tri", 18);
}

function quarterNumbers(text: string): number[] {
  return numbersFor(text, "quarter|qtr", 24);
}

/**
 * Only "Semester I / II" printed, repeating (restarting each year) with no
 * year beside them: the highest number cannot give the programme length.
 */
function semestersRestartWithoutYears(nums: readonly number[]): boolean {
  return nums.length > new Set(nums).size && Math.max(...nums) <= 2;
}

/** Season + calendar year ("Fall 2017"; light OCR glue allowed: "WaringFall 2017"). */
const SEASON_YEAR_RE = /(?<![a-z])(fall|autumn|spring|summer|winter)\s*[,.\-/]?\s*(19[5-9]\d|20\d{2})(?![0-9])/gi;
const ACADEMIC_YEAR_RE = /\bacademic\s+(?:year|session)\s*[:\-]?\s*(19[5-9]\d|20\d{2})(?:\s*[-/–]\s*(?:\d{2}|\d{4}))?/gi;

/**
 * Academic years from Fall/Spring headings (Spring/Summer/Winter belong to the
 * academic year that started the previous calendar year) or "Academic Year 2017/18".
 */
function calendarBlocks(text: string): BlockSignal | null {
  const years: number[] = [];
  for (const m of text.matchAll(SEASON_YEAR_RE)) {
    const season = m[1]!.toLowerCase();
    const y = Number(m[2]);
    years.push(season === "fall" || season === "autumn" ? y : y - 1);
  }
  for (const m of text.matchAll(ACADEMIC_YEAR_RE)) years.push(Number(m[1]));
  if (new Set(years).size < 2) return null;
  const first = Math.min(...years);
  const last = Math.max(...years);
  const span = last - first + 1;
  if (span < 2 || span > 8) return null;
  return {
    years: span,
    label: `academic years ${first}–${last} on the transcript`,
    unit: "calendar",
    first,
    last,
    missingEarlyTerms: [],
  };
}

function termNumbers(text: string): number[] {
  return numbersFor(text, "term", 16, (line) => /\b(?:long\s+term|short\s+term|terms?\s+and\s+conditions|term\s+paper)\b/i.test(line));
}

/**
 * Year-of-study numbers, including Level 100/200 → year 1/2.
 * `units` limits the heading words: a Year-led transcript counts only "Year N"
 * (a UK "Level 6" beside "Year 3" is a qualification level, not year 6).
 */
function yearNumbers(text: string, units = "year|yr|level"): number[] {
  const found: number[] = [];
  // The "N Year" form only looks ahead at the unit word, so "Semester 1 Year 2"
  // still yields Year 2.
  const re = new RegExp(
    `\\b(?:(?:${units})(?:[ \\t]+of[ \\t]+study)?\\.?[ \\t]*[-:#.]?[ \\t]*(${HEAD_NUM}|\\d{3})|(${HEAD_NUM})[ \\t]*[-:#.]?[ \\t]*(?=(?:${units})\\b))\\b`,
    "gi",
  );
  for (const line of text.split("\n")) for (const m of line.matchAll(re)) {
    const before = line.slice(Math.max(0, (m.index ?? 0) - 8), m.index ?? 0);
    // Qualification-framework levels are not years of study.
    if (/\b(?:aqf|nqf|scqf|nzqf|eqf|nvq)\s*$/i.test(before)) continue;
    const raw = (m[1] ?? m[2] ?? "").toLowerCase();
    if (/^\d{3}$/.test(raw)) {
      const level = Math.floor(Number(raw) / 100);
      if (level >= 1 && level <= 7) found.push(level);
      continue;
    }
    const n = toNum(raw);
    if (n != null && n >= 1 && n <= 8) found.push(n);
  }
  return found;
}

/**
 * Nepal / South-Asia "Part" layout:
 * - "Year I Part I" / "Year I Part II" → parts are semesters within a year; N years.
 * - Bare "Part I"…"Part IV" (no Year N beside them) → parts are years.
 */
function partBlockYears(text: string): BlockSignal | null {
  const yearPart = [
    ...text.matchAll(
      /\b(?:year|yr)\s*[-:#.]?\s*([ivx\d]{1,4}|\d{1,2}(?:st|nd|rd|th)?|first|second|third|fourth|fifth)\s+part\s*[-:#.]?\s*([ivx\d]{1,4}|\d{1,2}|first|second|i{1,3}|iv)\b/gi,
    ),
  ];
  if (yearPart.length >= 1) {
    const years = yearPart
      .map((m) => toNum(m[1]))
      .filter((n): n is number => n != null && n >= 1 && n <= 8);
    if (years.length) {
      const last = Math.max(...years);
      const first = Math.min(...years);
      return {
        years: last,
        label: `year/part blocks (highest Year ${last})`,
        unit: "year",
        first,
        last,
        missingEarlyTerms: missingBefore(first),
      };
    }
  }

  const bareParts: number[] = [];
  const partRe = new RegExp(`\\bpart\\s*[-:#.]?\\s*(${HEAD_NUM})\\b`, "gi");
  for (const line of text.split("\n")) {
    if (/\b(?:year|yr)\b/i.test(line) && /\bpart\b/i.test(line)) continue;
    partRe.lastIndex = 0;
    for (const m of line.matchAll(partRe)) {
      const n = toNum(m[1]);
      if (n != null && n >= 1 && n <= 8) bareParts.push(n);
    }
  }
  if (bareParts.length >= 2) {
    const last = Math.max(...bareParts);
    const first = Math.min(...bareParts);
    return {
      years: last,
      label: `part headings (Part ${first}–${last})`,
      unit: "part",
      first,
      last,
      missingEarlyTerms: missingBefore(first),
    };
  }
  return null;
}

/** Highest term number → years (ceil). Never the count of visible blocks. */
function fromHighestTerm(nums: number[], perYear: number, unit: DurationBlockUnit): BlockSignal | null {
  if (!nums.length) return null;
  const last = Math.max(...nums);
  const first = Math.min(...nums);
  const years = Math.ceil(last / perYear);
  if (years < 1 || years > 8) return null;
  return {
    years,
    label: first === 1 ? `${unit} headings 1–${last}` : `${unit} headings ${first}–${last} (highest ${last})`,
    unit,
    first,
    last,
    missingEarlyTerms: missingBefore(first),
    partial: isPartial(first, last),
    trace: `${unit} numbers {${[...new Set(nums)].sort((a, b) => a - b).join(",")}} → highest ${last} ÷ ${perYear} = ${plural(years, "year")}`,
  };
}

function yearBlocks(text: string, units?: string): BlockSignal | null {
  const years = yearNumbers(text, units);
  if (!years.length) return null;
  const unique = [...new Set(years)].sort((a, b) => a - b);
  const last = unique.at(-1)!;
  const first = unique[0]!;
  return {
    years: last,
    label: first === last ? `Year ${last} printed` : `year blocks (Year ${first}–${last})`,
    unit: "year",
    first,
    last,
    missingEarlyTerms: missingBefore(first),
    partial: first !== last && isPartial(first, last),
    trace: `${units === "level" ? "Level" : "Year"} numbers {${unique.join(",")}} → highest ${last} = ${plural(last, "year")} (no semester conversion)`,
  };
}

type LeadUnit = "year" | "level" | "semester" | "trimester" | "quarter" | "term" | "part";

/** A term heading at the start of a line: the label of a subject block. */
const LEAD_RE = new RegExp(
  `^[\\s\\-–—•*#|:.]*(?:(year|yr|level|semester|sem|trimester|tri|quarter|qtr|term|part)\\.?[ \\t]*[-:#.]?[ \\t]*(?:${HEAD_NUM}|\\d{3}|[l|])(?![a-z0-9])|(${HEAD_NUM})[ \\t]*[-:#.]?[ \\t]*(year|yr|level|semester|sem|trimester|part)\\b)`,
  "i",
);

function leadUnitOf(word: string): LeadUnit {
  const w = word.toLowerCase();
  if (w === "yr" || w === "year") return "year";
  if (w === "sem" || w === "semester") return "semester";
  if (w === "tri" || w === "trimester") return "trimester";
  if (w === "qtr" || w === "quarter") return "quarter";
  return w as LeadUnit;
}

/**
 * Lines that start with a term heading, grouped by the unit that leads them.
 * "Year 2 Semester 1" / "Year II Part I" / "1st Year Odd Semester" lead with Year.
 */
function headingLeads(text: string): Map<LeadUnit, string[]> {
  const leads = new Map<LeadUnit, string[]>();
  for (const raw of normalizeSemesterOcr(text).split(/\r?\n/)) {
    const line = raw.replace(/\s+/g, " ").trim();
    if (!line || line.length > 120) continue;
    if (/\b(?:supplementary|suppl\.?|repeat|re-?sit|backlog)\b/i.test(line)) continue;
    const m = line.match(LEAD_RE);
    if (!m) continue;
    const unit = leadUnitOf(m[1] ?? m[3]!);
    leads.set(unit, [...(leads.get(unit) ?? []), line]);
  }
  return leads;
}

/**
 * Term type, decided once per transcript from the headings that label subject
 * blocks: Year-led → years (Year N counted as years, never converted from
 * semesters; Level / Semester / Part numbers beside it are ignored); otherwise
 * null, and the semester / trimester / level / part / term signals decide
 * ("Level 1 Semester 1" … "Level 4 Semester 2" stays semesters 1–8).
 */
function decideTermType(text: string): { unit: "year" | "level" | null; headings: string[] } {
  const leads = headingLeads(text);
  if (leads.get("year")?.length) return { unit: "year", headings: leads.get("year")! };
  if (leads.get("level")?.length) return { unit: "level", headings: leads.get("level")! };
  return { unit: null, headings: [...leads.values()].flat() };
}

/** Term headings printed in the text, as one signal. */
function detectBlocks(text: string): BlockSignal | null {
  const decided = decideTermType(text);
  if (decided.unit === "year") {
    const parts = partBlockYears(text);
    if (parts?.unit === "year") {
      return { ...parts, trace: `Year N Part I/II headings → highest Year ${parts.last} = ${plural(parts.last, "year")}` };
    }
    const years = yearBlocks(text, "year|yr");
    if (years) return years;
  }
  return detectMixedBlocks(text);
}

/** No Year / Level-led headings: the semester / trimester / part / term signal giving the most years. */
function detectMixedBlocks(text: string): BlockSignal | null {
  const semNums = semesterNumbers(text);
  const sems = semestersRestartWithoutYears(semNums) ? null : fromHighestTerm(semNums, 2, "semester");
  const tris = fromHighestTerm(trimesterNumbers(text), 3, "trimester");
  const quarters = fromHighestTerm(quarterNumbers(text), 4, "quarter");
  // "Term N" only counts as a running semester-like number when it goes past 3
  // (Term 1–3 inside one year is a UK-style term, not a programme length).
  const termNums = termNumbers(text);
  const terms = termNums.length && Math.max(...termNums) > 3 ? fromHighestTerm(termNums, 2, "term") : null;
  const parts = partBlockYears(text);
  const years = parts?.unit === "year" ? null : yearBlocks(text);

  const candidates = [sems, tris, quarters, terms, parts, years].filter((c): c is BlockSignal => !!c);
  // Fall/Spring or academic-year dates only decide when no term heading does
  // (or the term headings are only a partial record).
  if (!candidates.length || candidates.every((c) => c.partial)) {
    const calendar = calendarBlocks(text);
    if (calendar) candidates.push(calendar);
  }
  if (!candidates.length) return null;
  const unitRank = (s: BlockSignal) =>
    s.unit === "semester" || s.unit === "trimester" || s.unit === "quarter"
      ? 3
      : s.unit === "term"
        ? 2
        : s.unit === "part"
          ? 1
          : 0;
  candidates.sort(
    (a, b) => Number(!!a.partial) - Number(!!b.partial) || b.years - a.years || unitRank(b) - unitRank(a),
  );
  return candidates[0]!;
}

function conflictMessage(header: number, block: BlockSignal): string {
  const shows =
    block.unit === "year" || block.unit === "part" || block.unit === "calendar"
      ? plural(block.years, "year")
      : `${block.last} ${UNIT_PLURAL[block.unit]}`;
  return `Duration conflict: header says ${plural(header, "year")}, transcript shows ${shows}`;
}

/**
 * Detect programme duration from transcript text.
 * Logs an input summary and the {years, source, conflicts} result on every call.
 */
export function detectProgrammeDuration(text: string): ProgrammeDurationResult {
  const input = (text ?? "").trim();
  const empty: ProgrammeDurationResult = {
    years: null,
    source: null,
    conflicts: [],
    missingEarlyTerms: [],
    unit: null,
    firstTerm: null,
    maxTerm: null,
    partial: false,
  };
  const done = (result: ProgrammeDurationResult, summary: string) => {
    console.info(
      `[duration] input={${summary}} → ${JSON.stringify({
        years: result.years,
        source: result.source,
        conflicts: result.conflicts.map((c) => c.message),
      })}`,
    );
    return result;
  };
  if (!input) return done(empty, "empty");

  const header = parseHeaderDurationYears(input);
  const blocks = detectBlocks(input);
  const decided = decideTermType(input);
  const summary = `${summarizeInput(input)} termType=${decided.unit ?? blocks?.unit ?? "none"} headings=${JSON.stringify(
    [...new Set(decided.headings)].slice(0, 12),
  )} conversion=${JSON.stringify(blocks?.trace ?? null)}`;
  const blockFields = blocks
    ? {
        unit: blocks.unit,
        firstTerm: blocks.first,
        maxTerm: blocks.last,
        missingEarlyTerms: blocks.missingEarlyTerms,
        partial: !!blocks.partial,
      }
    : { unit: null, firstTerm: null, maxTerm: null, missingEarlyTerms: [], partial: false };

  if (header && blocks && Math.abs(header.years - blocks.years) > 1e-9) {
    return done(
      {
        ...blockFields,
        years: null,
        source: null,
        conflicts: [
          {
            kind: "header_vs_blocks",
            headerYears: header.years,
            blockYears: blocks.years,
            headerLabel: header.label,
            blockLabel: blocks.label,
            blockUnit: blocks.unit,
            blockMax: blocks.last,
            message: conflictMessage(header.years, blocks),
          },
        ],
      },
      summary,
    );
  }
  if (header) return done({ ...blockFields, years: header.years, source: header.label, conflicts: [] }, summary);
  if (blocks) return done({ ...blockFields, years: blocks.years, source: blocks.label, conflicts: [] }, summary);
  return done(empty, summary);
}

/** True when the detector reported a header-vs-blocks conflict. */
export function hasDurationConflict(result: ProgrammeDurationResult): boolean {
  return result.conflicts.some((c) => c.kind === "header_vs_blocks");
}

const TERM_HEADING_RE =
  /^(?:(?:year|yr|level|semester|sem\.?|trimester|term|part)\b[\s\-–—.:#]*(?:\d{1,3}|[ivx]{1,4}|first|second|third|fourth|fifth|sixth|seventh|eighth)\b|(?:\d{1,2}(?:st|nd|rd|th)?|first|second|third|fourth|fifth|sixth|seventh|eighth)\s+(?:year|semester|trimester|part)\b)/i;

/**
 * What the duration detector looked at: the header duration text (if any) and
 * the term headings printed in the transcript, in order. Diagnostic only.
 */
export function durationRawFromText(
  text: string,
  maxHeadings = 24,
): { header: string | null; headings: string[] } {
  const input = (text ?? "").trim();
  if (!input) return { header: null, headings: [] };
  const header = parseHeaderDurationYears(input)?.text ?? null;
  const headings: string[] = [];
  const seen = new Set<string>();
  const headingIn = new RegExp(
    `(?:(?:${ORDINAL_WORDS}|\\d{1,2}(?:st|nd|rd|th))\\s+(?:semester|trimester|year)|(?:semester|trimester|year|part|level)\\s*[-:#.]?\\s*(?:\\d{1,3}|[ivx]{1,4}\\b))`,
    "gi",
  );
  for (const line of normalizeSemesterOcr(input).split(/\r?\n/)) {
    const t = line.replace(/\s+/g, " ").trim();
    if (!t) continue;
    const hits = TERM_HEADING_RE.test(t) && t.length <= 80 ? [t] : (t.match(headingIn) ?? []);
    for (const h of hits) {
      const key = h.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      headings.push(h);
      if (headings.length >= maxHeadings) return { header, headings };
    }
  }
  return { header, headings };
}
