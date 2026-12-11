/**
 * The Phase 1 transcript / certificate read for one degree level: one Groq
 * call with one retry on another key, then resolveLevelSources. No DB, so the
 * whole decision (llm vs heuristic) is unit-tested with a scripted fetch.
 *
 * The heuristics are used only when the call failed after its retry or the
 * answer is not JSON in the expected shape. Missing, empty or unmappable
 * fields keep the LLM result.
 */
import {
  formatGroqErrorForLog,
  generateJsonGroqWithFailover,
  type GroqKey,
} from "../lib/groqClient.js";
import { educationReadMetaOf, type EducationReadMeta } from "../assess/readMeta.js";
import { heuristicsEducationMulti } from "./heuristics.js";
import { resolveLevelSources, type LabeledLevelDoc } from "./levelSources.js";
import { educationMultiExtractSchema, educationMultiFromModel, type DegreeLevelLabel } from "./schemas.js";

export type LevelEducationRead = ReturnType<typeof resolveLevelSources> & {
  meta: EducationReadMeta;
  groqError: string | null;
  geminiMeta: { keyUsed?: string; modelUsed?: string };
};

export async function readLevelEducation(input: {
  labeled: LabeledLevelDoc[];
  degreeLevel: DegreeLevelLabel;
  prompt: string;
  systemPrompt: string;
  keys: readonly GroqKey[];
  requestTimeoutMs?: number;
  retryDelayMs?: number;
  fileHash?: string | null;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}): Promise<LevelEducationRead> {
  const { labeled, degreeLevel } = input;
  let data: Record<string, unknown>;
  let groqError: string | null = null;
  let attempts: number | null = null;
  let geminiMeta: { keyUsed?: string; modelUsed?: string } = {};

  try {
    const out = await generateJsonGroqWithFailover(input.prompt, input.systemPrompt, {
      keys: input.keys,
      maxTokens: 2048,
      requestTimeoutMs: input.requestTimeoutMs,
      retryDelayMs: input.retryDelayMs,
      retryTimeout: true,
      fetchImpl: input.fetchImpl,
      sleep: input.sleep,
    });
    const shaped = educationMultiExtractSchema.safeParse(educationMultiFromModel(out.data));
    if (!shaped.success) {
      throw new Error(`Unparseable education JSON from Groq on ${out.keyUsed}: ${shaped.error.message.slice(0, 160)}`);
    }
    data = out.data;
    attempts = out.attempts ?? null;
    geminiMeta = { keyUsed: out.keyUsed, modelUsed: out.modelUsed };
  } catch (err) {
    groqError = err instanceof Error ? err.message : String(err);
    console.warn(
      `[parse/education/${degreeLevel}] Groq failed (${formatGroqErrorForLog(err, input.fileHash ?? null)}) — heuristics fallback`,
    );
    data = heuristicsEducationMulti(labeled) as unknown as Record<string, unknown>;
  }

  const resolved = resolveLevelSources({ labeled, data, degreeLevel, groqFailed: groqError != null });
  if (resolved.emptyFields && !groqError) {
    console.warn(
      `[parse/education/${degreeLevel}] Groq returned no fields — kept as the llm read (filled from page text where possible)`,
    );
  }
  const meta = educationReadMetaOf({
    groqError,
    emptyFields: resolved.emptyFields,
    attempts,
    titleFilledFromText: resolved.titleFilledFromText,
  });
  return { ...resolved, meta, groqError, geminiMeta };
}
