export function subjectExtractSystemPrompt(): string {
  return `You extract academic subject / unit / course NAMES (and unit codes when printed) from university or vocational (TAFE / RTO) transcript plain text.

Return ONE compact JSON object (no markdown, no extra keys). Prefer short keys to avoid cut-off:
{"s":[{"n":string,"c":string|null,"cr":number|null,"y":string|null,"e":"RPL"|"CT"|"C"|"credited"|"exempt"|null}]}

Verbose keys are also accepted: subjects/name/code/credits/yearOrSemester/entryStatus.

Rules:
- "n"/"name" is ONLY the subject / unit / course title. Do NOT put credit hours, grades, marks, semesters, years, or degree level (bachelor/master) in it.
- "c"/"code" is the unit / course code printed next to that subject exactly as written (e.g. "UEECD0007", "MATH1001"), or null when none is printed. Never invent a code and never put the code inside the name.
- "cr"/"credits" is the credit points / hours printed for that subject as a number, or null when not printed. Never guess.
- "y"/"yearOrSemester" is the year / semester / term heading the subject is listed under, copied as printed (e.g. "Year 3 Semester 2", "SEM : 3"), or null when this chunk shows no heading. Copy only the year / semester part; never use an exam session / attempt code (e.g. "W2019", "TRIAL : 2"). Never guess.
- "e"/"entryStatus" is "RPL" for Recognition of Prior Learning, "CT" for Credit Transfer, "C" for Competent, "credited" for other credit or advanced standing, or "exempt" for exemption. Use only the outcome recorded for that unit, never an outcome listed only in the grading legend. Otherwise return null.
- Extract EVERY distinct subject in this text chunk. Do not invent or rename subjects.
- Keep each name exactly as written (minor whitespace cleanup only).
- Include projects, theses, capstones, internships / industrial training when they appear as named entries.
- Ignore GPA, totals, grading scales, headers, footers, signatures, university details, and non-title columns.
- This text may be only ONE PART of a longer transcript — extract from this part only.
- If the same subject appears twice in this chunk, include it once.
- Omit null fields when possible. If none found: {"s":[]}.`;
}

export function subjectExtractUserPrompt(chunk: string): string {
  return `Extract every subject (compact JSON: n, c, cr, y, e) from this transcript text.
---
${chunk}
---`;
}

export function unclearMatchSystemPrompt(
  occupationTitle = "the target occupation",
  anzscoCode?: string,
): string {
  const label = anzscoCode
    ? `${occupationTitle} (ANZSCO ${anzscoCode})`
    : occupationTitle;
  return `You match transcript subject names to a fixed ${label} rubric subject list.

Return JSON only:
{
  "decisions": [
    {
      "transcriptName": string,
      "matchedSubject": string|null,
      "match": "yes" | "partial" | "no",
      "confidence": number,
      "reason": string
    }
  ]
}

Rules:
- matchedSubject MUST be exactly one of the provided rubric subject names, or null.
- "yes" = clearly the same knowledge area; "partial" = related but incomplete; "no" = not a match.
- Do not invent rubric subjects. Prefer "no" when unsure.
- One short reason (≤20 words).`;
}

export function unclearMatchUserPrompt(
  unclear: string[],
  rubricNames: Array<{ name: string; variants: string[] }>,
): string {
  return `Rubric subjects (name + example variants):
${rubricNames
  .map((r) => `- ${r.name}: ${(r.variants ?? []).slice(0, 8).join("; ")}`)
  .join("\n")}

Transcript subjects to classify:
${unclear.map((n, i) => `${i + 1}. ${n}`).join("\n")}

Return one decision per transcript subject.`;
}

/** Multi-occupation work relevance (Groq) for top ANZSCO candidates. */
export function workExperienceTop3SystemPrompt(): string {
  return `You assess whether confirmed work-experience jobs support each suggested ANZSCO occupation.

Return JSON only:
{
  "occupations": [
    {
      "anzscoCode": string,
      "related": boolean,
      "matchedJobs": [{ "title": string, "employer": string|null }],
      "analysis": string
    }
  ]
}

Rules:
- Use ONLY the jobs listed in the user message (from the confirmed form / database).
- Prefer jobs marked engineeringRelated=true when judging relevance; still allow a clear occupation match if duties/title align.
- related=true only when at least one job clearly aligns with that ANZSCO's duties/knowledge.
- Generic "engineer" titles without occupation-specific content are NOT related.
- matchedJobs must be a subset of the provided jobs (copy title/employer exactly). Empty when related=false.
- analysis: 1–2 short lines max explaining why the matched job(s) raise confidence for that ANZSCO. Empty string when related=false.
- Include exactly one occupations[] entry per ANZSCO provided, using the same anzscoCode.
- Be conservative. Do not invent jobs or ANZSCO codes.`;
}

export function workExperienceTop3UserPrompt(
  jobsSummary: string,
  occupationsSummary: string,
): string {
  return `Confirmed work experience jobs:
${jobsSummary || "(none)"}

Top ANZSCO candidates (academic ranking):
${occupationsSummary || "(none)"}

For each ANZSCO, decide if any listed job is relevant and return matchedJobs + a 1–2 line analysis.`;
}

export function explanationSystemPrompt(
  occupationTitle = "the target occupation",
  anzscoCode?: string,
): string {
  const label = anzscoCode
    ? `ANZSCO ${anzscoCode} ${occupationTitle}`
    : occupationTitle;
  return `Write a short assessor-facing explanation (2–4 sentences) for an ${label} academic assessment.
Use ONLY the computed numbers and outcomes provided. Do not invent subjects or change the determination.
Return JSON: { "explanation": string }`;
}

export function explanationUserPrompt(payload: Record<string, unknown>): string {
  return `Computed assessment:
${JSON.stringify(payload, null, 2)}`;
}
