/**
 * Structured Gate 1 flag when programme duration cannot be counted with
 * confidence. Stops automatic scoring (same path as other Rule 2 manual
 * reviews); the assessor enters the duration in Transcript data / Verify
 * details and re-runs assessment.
 */

export type DurationUncertainFlag = {
  status: "MANUAL_REVIEW";
  reasonCode: "DURATION_UNCERTAIN" | "DURATION_CONFLICT";
  reason: string;
  reasonMessage: string;
  /** Qualification title or level the uncertain duration belongs to. */
  qualification: string | null;
  /** How the detector described the failure (method text). */
  method: string | null;
};

/** Header years and block years disagree — assessor must choose. */
export function durationConflictFlag(input: {
  qualification: string | null;
  headerYears: number;
  blockYears: number;
  method?: string | null;
  /** Detector text, e.g. "Duration conflict: header says 3 years, transcript shows 8 semesters". */
  message?: string | null;
}): DurationUncertainFlag {
  const name = input.qualification?.trim() || "the qualification";
  const both =
    input.message?.trim().replace(/^duration conflict:\s*/i, "") ||
    `header ${input.headerYears} years vs blocks ${input.blockYears} years`;
  return {
    status: "MANUAL_REVIEW",
    reasonCode: "DURATION_CONFLICT",
    reason: `the duration of "${name}" conflicts (${both}) and was not entered in Transcript data.`,
    reasonMessage: `${name}: duration conflict (${both}). Enter the programme length in Transcript data or Verify details, then re-run assessment.`,
    qualification: input.qualification?.trim() || null,
    method: input.method?.trim() || both,
  };
}

export function durationUncertainReason(name: string): string {
  return `the duration of "${name}" could not be determined confidently from the transcript and was not entered in Transcript data.`;
}

export function durationUncertainReasonMessage(name: string | null): string {
  const shown = name?.trim() ? `'${name.trim()}'` : "This qualification";
  return `${shown}: duration couldn't be determined from the transcript. Enter the programme length in Transcript data or Verify details, then re-run assessment.`;
}

/** Build the flag Gate 1 / Clients list attach when duration is uncertain. */
export function durationUncertainFlag(input: {
  qualification: string | null;
  method?: string | null;
}): DurationUncertainFlag {
  const name = input.qualification?.trim() || "the qualification";
  return {
    status: "MANUAL_REVIEW",
    reasonCode: "DURATION_UNCERTAIN",
    reason: durationUncertainReason(name),
    reasonMessage: durationUncertainReasonMessage(input.qualification),
    qualification: input.qualification?.trim() || null,
    method: input.method?.trim() || null,
  };
}

/** Readable text for an assessor who sends an unknown duration to manual review. */
export const DURATION_UNKNOWN_MESSAGE =
  "Programme duration could not be determined from the transcript";

/**
 * Assessor chose "Send to manual review" because the programme length could
 * not be read. Same Gate 1 manual-review outcome as a business degree (no
 * scoring); the banner shows DURATION_UNKNOWN_MESSAGE.
 */
export type DurationUnknownFlag = {
  status: "MANUAL_REVIEW";
  reasonCode: "DURATION_UNKNOWN";
  reason: string;
  reasonMessage: string;
  qualification: string | null;
};

export function durationUnknownFlag(qualification: string | null): DurationUnknownFlag {
  return {
    status: "MANUAL_REVIEW",
    reasonCode: "DURATION_UNKNOWN",
    reason: DURATION_UNKNOWN_MESSAGE,
    reasonMessage: DURATION_UNKNOWN_MESSAGE,
    qualification: qualification?.trim() || null,
  };
}

export function durationUnknownOfResult(resultJson: unknown): DurationUnknownFlag | null {
  const flag = (resultJson as { gate1?: { durationUnknown?: DurationUnknownFlag | null } } | null)
    ?.gate1?.durationUnknown;
  return flag?.reasonCode === "DURATION_UNKNOWN" ? flag : null;
}

/** True when this Gate 1 reason is a duration-uncertainty manual review. */
export function isDurationUncertainReason(reason: string | null | undefined): boolean {
  if (!reason) return false;
  return (
    /could not be (?:counted|determined)/i.test(reason) &&
    /duration/i.test(reason) &&
    /transcript/i.test(reason)
  );
}
