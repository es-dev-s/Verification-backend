/**
 * Transcript-read cache keyed by SHA-256 of the file bytes plus a parser
 * version. A new case with the same file, and a re-read of that file, reuse
 * the cached result until TRANSCRIPT_PARSER_VERSION changes.
 * Heuristic-fallback and failed reads are never stored.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ExtractedSubjectRow } from "./schemas.js";

/** Bump to force every file to be read again. */
export const TRANSCRIPT_PARSER_VERSION = "v10-vet-outcomes";

export type CachedTranscriptRead = {
  parserVersion: string;
  /** One file's sha256, or sorted sha256s joined with commas. */
  fileSha256: string;
  durationYears: number | null;
  durationSource: string;
  subjectCount: number;
  finalYearProject: string | null;
  subjects: ExtractedSubjectRow[];
};

const memory = new Map<string, CachedTranscriptRead>();

let diskEnabled = process.env.TRANSCRIPT_READ_CACHE !== "memory";

export function setTranscriptReadCacheDisk(enabled: boolean): void {
  diskEnabled = enabled;
}

export function clearTranscriptReadCache(): void {
  memory.clear();
}

export function sha256Bytes(bytes: Buffer | Uint8Array | string): string {
  const buf = typeof bytes === "string" ? Buffer.from(bytes) : Buffer.from(bytes);
  return createHash("sha256").update(buf).digest("hex");
}

export function transcriptCacheKey(fileSha256: string, version = TRANSCRIPT_PARSER_VERSION): string {
  return createHash("sha256").update(`${version}\0${fileSha256}`).digest("hex");
}

/** Null when any document is missing a file hash (cannot share across cases). */
export function transcriptFileCacheKey(
  docs: ReadonlyArray<{ sha256?: string | null }>,
): string | null {
  if (!docs.length) return null;
  const hashes = docs.map((d) => d.sha256?.trim() ?? "");
  if (hashes.some((h) => !h)) return null;
  return [...hashes].sort().join(",");
}

/** Education Read job hash: file bytes + degree level + parser version. No case id. */
export function educationReadCacheKey(fileSha256s: readonly string[], degreeLevel: string): string {
  const files = fileSha256s.map((s) => s.trim()).filter(Boolean).sort();
  return createHash("sha256")
    .update(`${TRANSCRIPT_PARSER_VERSION}|EDUCATION|${degreeLevel}|${files.join(",")}`)
    .digest("hex");
}

function cacheDir(): string {
  return process.env.TRANSCRIPT_READ_CACHE_DIR ?? path.join(process.cwd(), ".cache", "transcript-reads");
}

function cachePath(key: string): string {
  return path.join(cacheDir(), `${key}.json`);
}

function readDisk(key: string): CachedTranscriptRead | null {
  if (!diskEnabled) return null;
  try {
    const raw = readFileSync(cachePath(key), "utf8");
    const parsed = JSON.parse(raw) as CachedTranscriptRead;
    if (!parsed || parsed.parserVersion !== TRANSCRIPT_PARSER_VERSION) return null;
    if (!Array.isArray(parsed.subjects)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeDisk(key: string, entry: CachedTranscriptRead): void {
  if (!diskEnabled) return;
  try {
    mkdirSync(cacheDir(), { recursive: true });
    writeFileSync(cachePath(key), JSON.stringify(entry));
  } catch (err) {
    console.warn(
      `[transcript-read] cache write failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

export function getCachedTranscriptRead(fileSha256: string | null | undefined): CachedTranscriptRead | null {
  if (!fileSha256?.trim()) return null;
  const key = transcriptCacheKey(fileSha256.trim());
  const hit = memory.get(key) ?? readDisk(key);
  if (!hit) return null;
  if (hit.parserVersion !== TRANSCRIPT_PARSER_VERSION) return null;
  if (!memory.has(key)) memory.set(key, hit);
  return hit;
}

/** Stores a successful read. Heuristic and failed results are ignored. */
export function putCachedTranscriptRead(
  entry: CachedTranscriptRead & { heuristic?: boolean; failed?: boolean },
): void {
  if (entry.heuristic || entry.failed) return;
  if (!entry.fileSha256?.trim() || !entry.subjects.length) return;
  if (entry.parserVersion !== TRANSCRIPT_PARSER_VERSION) return;
  const stored: CachedTranscriptRead = {
    parserVersion: entry.parserVersion,
    fileSha256: entry.fileSha256.trim(),
    durationYears: entry.durationYears,
    durationSource: entry.durationSource,
    subjectCount: entry.subjectCount,
    finalYearProject: entry.finalYearProject,
    subjects: entry.subjects,
  };
  const key = transcriptCacheKey(stored.fileSha256);
  memory.set(key, stored);
  writeDisk(key, stored);
}

/** Swap document ids for file hashes before storing, and back on a cache hit. */
export function subjectsToCache(
  rows: readonly ExtractedSubjectRow[],
  transcripts: ReadonlyArray<{ id: string; sha256?: string | null }>,
): ExtractedSubjectRow[] {
  const byId = new Map(
    transcripts.filter((t) => t.sha256?.trim()).map((t) => [t.id, t.sha256!.trim()]),
  );
  const onlySha = transcripts.length === 1 ? transcripts[0]?.sha256?.trim() || null : null;
  return rows.map((r) => ({
    ...r,
    documentId: (r.documentId && byId.get(r.documentId)) || onlySha,
  }));
}

export function subjectsFromCache(
  rows: readonly ExtractedSubjectRow[],
  transcripts: ReadonlyArray<{ id: string; sha256?: string | null }>,
): ExtractedSubjectRow[] {
  const bySha = new Map(
    transcripts.filter((t) => t.sha256?.trim()).map((t) => [t.sha256!.trim(), t.id]),
  );
  const only = transcripts.length === 1 ? transcripts[0]!.id : null;
  return rows.map((r) => {
    const mapped = r.documentId ? bySha.get(r.documentId) : undefined;
    return { ...r, documentId: mapped ?? only };
  });
}
