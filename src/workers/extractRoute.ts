/**
 * How a file moves through extract. Native text finishes on the fast read.
 * A scan is queued on its own and never occupies a fast slot.
 */

export type ExtractStep = "text" | "ocr" | "fail";

export function shouldStartFastExtract(status: string): boolean {
  return status === "QUEUED" || status === "FAILED";
}

export function shouldStartOcrExtract(status: string): boolean {
  return status === "QUEUED" || status === "FAILED" || status === "EXTRACTING";
}

export function decideExtractStep(result: {
  ok?: boolean;
  needs_ocr?: boolean;
  raw_text?: string;
}): ExtractStep {
  if (result.needs_ocr) return "ocr";
  if (result.ok && (result.raw_text ?? "").trim()) return "text";
  return "fail";
}

/**
 * Older extractor builds only expose /extract-text. When the fast route is
 * missing (HTTP 404), the worker should fall back instead of failing the doc.
 */
export function isMissingFastExtractRoute(error: string | null | undefined): boolean {
  if (!error) return false;
  return /extractor http 404/i.test(error) || /\/extract-text-fast\b.*\b404\b/i.test(error);
}
