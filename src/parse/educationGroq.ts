/**
 * Education-read Groq settings. Subject scoring uses its own timeout and
 * retries and does not go through these helpers.
 */

/** One wait before the second attempt. */
export const EDUCATION_GROQ_RETRY_DELAYS_MS = [2_000];

export const EDUCATION_GROQ_TIMEOUT_MS = 60_000;
/** Large transcripts and scans (Sri Lanka PDFs, photo certificates). */
export const EDUCATION_GROQ_LONG_TIMEOUT_MS = 180_000;

/** Native text longer than this is treated as a large file. */
export const EDUCATION_LARGE_TEXT_CHARS = 15_000;

export type EducationGroqDoc = {
  format?: string | null;
  text?: string | null;
  extractionMethod?: string | null;
  sha256?: string | null;
};

export function isImageDocument(format: string | null | undefined): boolean {
  const value = (format ?? "").toUpperCase();
  return value === "PNG" || value === "JPG" || value === "JPEG";
}

/** OCR already produced text. "needs_ocr" / "ocr_failed" still need a read. */
export function ocrTextReady(doc: EducationGroqDoc): boolean {
  if (!doc.text?.trim()) return false;
  const method = (doc.extractionMethod ?? "").toLowerCase();
  if (!method || method === "needs_ocr") return false;
  if (/ocr_(failed|skipped|unavailable)/.test(method)) return false;
  return method === "ocr" || method.endsWith("+ocr") || method.includes("ocr");
}

/** Images are OCR'd before the education LLM so it receives text, not a photo. */
export function imageNeedsOcr(doc: EducationGroqDoc): boolean {
  if (!isImageDocument(doc.format)) return false;
  return !ocrTextReady(doc);
}

export function educationRequestTimeoutMs(docs: readonly EducationGroqDoc[]): number {
  const long = docs.some((doc) => {
    if (isImageDocument(doc.format)) return true;
    const method = (doc.extractionMethod ?? "").toLowerCase();
    if (method.includes("ocr")) return true;
    return (doc.text?.length ?? 0) >= EDUCATION_LARGE_TEXT_CHARS;
  });
  return long ? EDUCATION_GROQ_LONG_TIMEOUT_MS : EDUCATION_GROQ_TIMEOUT_MS;
}

/** File hashes for the education-read failure log. */
export function educationFileHash(docs: readonly EducationGroqDoc[]): string | null {
  const hashes = docs.map((doc) => doc.sha256?.trim()).filter((hash): hash is string => Boolean(hash));
  if (!hashes.length) return null;
  return [...new Set(hashes)].join(",");
}
