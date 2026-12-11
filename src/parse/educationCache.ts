/**
 * Education Read cache policy: heuristic-fallback results must not stick as
 * reusable cache hits — Re-read should call Groq again.
 */

export type EducationReadResultLike = {
  fallback?: boolean;
  flags?: string[] | null;
};

/** True when the parse used heuristics (Groq failed or empty fields). */
export function isHeuristicEducationResult(
  result: EducationReadResultLike | null | undefined,
): boolean {
  if (!result) return false;
  if (result.fallback) return true;
  return (result.flags ?? []).includes("heuristics_fallback");
}

/** Results cached before readMeta was returned with the read get it from their saved fallback flag. */
export function withEducationReadMeta<T>(result: T): T {
  if (!result || typeof result !== "object" || "readMeta" in result) return result;
  const heuristic = isHeuristicEducationResult(result as EducationReadResultLike);
  return {
    ...result,
    readMeta: { educationSource: heuristic ? "heuristic" : "llm", educationRejectReason: null },
  };
}

/**
 * Whether a DONE readJob may be returned as a cache hit.
 * Heuristic / retryable jobs are skipped so the next Read runs Groq again.
 */
export function shouldReuseEducationCache(job: {
  status: string;
  stale?: boolean | null;
  resultJson?: unknown;
}): boolean {
  if (job.status !== "DONE" || job.stale) return false;
  const result = job.resultJson as EducationReadResultLike | null | undefined;
  if (isHeuristicEducationResult(result)) return false;
  return true;
}
