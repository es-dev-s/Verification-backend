/**
 * Groq JSON client — OpenAI-compatible chat completions.
 * One request per provided API key (no key rotation / fallback).
 */
import { z } from "zod";
import "../config.js"; // ensure .env is loaded before reading process.env

const PLACEHOLDERS = new Set(["", "YOUR_API_KEY_HERE", "your_api_key_here"]);
const DEFAULT_MODEL = "openai/gpt-oss-120b";
/** Fixed seed for every extraction call. Providers that ignore seed still get temperature 0. */
export const GROQ_EXTRACTION_SEED = 0;
const DEFAULT_MAX_TOKENS = 8192;
const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;
const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";

export type GroqKey = { name: string; value: string };

export class GroqUnavailableError extends Error {
  /** 429 / 5xx / dropped connection: the same request can succeed a moment later. */
  readonly retryable: boolean;
  readonly retryAfterMs: number | null;
  /** HTTP status when the provider returned an error response. */
  readonly statusCode: number | null;
  /** True when the client aborted after requestTimeoutMs. */
  readonly timedOut: boolean;
  /** Truncated / invalid JSON body when finish_reason=length or parse failed. */
  readonly rawContent: string | null;
  constructor(
    message: string,
    opts: {
      retryable?: boolean;
      retryAfterMs?: number | null;
      statusCode?: number | null;
      timedOut?: boolean;
      rawContent?: string | null;
    } = {},
  ) {
    super(message);
    this.name = "GroqUnavailableError";
    this.retryable = opts.retryable ?? false;
    this.retryAfterMs = opts.retryAfterMs ?? null;
    this.statusCode = opts.statusCode ?? null;
    this.timedOut = opts.timedOut ?? false;
    this.rawContent = opts.rawContent ?? null;
  }
}

/** One-line diagnostics for parse fallback logs. `fileHash` is the upload sha256. */
export function formatGroqErrorForLog(err: unknown, fileHash?: string | null): string {
  let line: string;
  if (err instanceof GroqUnavailableError) {
    const status = err.statusCode != null ? String(err.statusCode) : "n/a";
    line = `status=${status} timeout=${err.timedOut} message=${err.message}`;
  } else {
    const message = err instanceof Error ? err.message : String(err);
    const statusMatch = message.match(/\bHTTP\s+(\d{3})\b/i);
    const timedOut = /timed out|timeout|aborted/i.test(message);
    line = `status=${statusMatch?.[1] ?? "n/a"} timeout=${timedOut} message=${message}`;
  }
  const hash = fileHash?.trim();
  return hash ? `${line} sha256=${hash}` : line;
}

/** Waits before the 2nd and 3rd attempt on a 429 / 5xx. */
export const GROQ_RETRY_DELAYS_MS = [2_000, 5_000];
const MAX_RETRY_AFTER_MS = 10_000;

function retryAfterMs(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header);
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  return Math.min(MAX_RETRY_AFTER_MS, Math.ceil(seconds * 1000));
}

const NETWORK_ERROR = /fetch failed|ECONNRESET|ECONNREFUSED|EPIPE|ETIMEDOUT|UND_ERR|socket|other side closed/i;

function stripJsonFence(text: string): string {
  const trimmed = text.trim();
  const fence = trimmed.match(/^```(?:json)?\s*([\s\S]*?)```$/i);
  return fence ? fence[1].trim() : trimmed;
}

function loadModel(): string {
  const model = process.env.GROQ_MODEL?.trim();
  return model || DEFAULT_MODEL;
}

/** Load GROQ_API_KEY / GROQ_API_KEY_1..N (and optional GROQ_API_KEYS csv). */
export function loadGroqKeys(): GroqKey[] {
  const keys: GroqKey[] = [];
  const seen = new Set<string>();

  const push = (name: string, raw: string | undefined) => {
    const value = raw?.trim();
    if (!value || PLACEHOLDERS.has(value) || seen.has(value)) return;
    seen.add(value);
    keys.push({ name, value });
  };

  push("GROQ_API_KEY", process.env.GROQ_API_KEY);
  for (let i = 1; i <= 12; i++) {
    push(`GROQ_API_KEY_${i}`, process.env[`GROQ_API_KEY_${i}`]);
  }

  const csv = process.env.GROQ_API_KEYS?.trim();
  if (csv) {
    csv.split(/[,;\s]+/).forEach((value, idx) => {
      push(`GROQ_API_KEYS_${idx + 1}`, value);
    });
  }

  return keys;
}

export function groqIsConfigured(): boolean {
  return loadGroqKeys().length > 0;
}

export type GenerateJsonGroqOpts = {
  /** Required: bind this call to one specific key (parallel fan-out). */
  apiKey: GroqKey;
  maxTokens?: number;
  requestTimeoutMs?: number;
  responseSchema?: z.ZodType;
  model?: string;
  /** Waits before each retry of a 429 / 5xx; [] turns retries off. */
  retryDelaysMs?: number[];
  /** Also retry once the client aborts on requestTimeoutMs. Scoring leaves this off. */
  retryTimeout?: boolean;
  /** No retry starts after this time (epoch ms). */
  deadlineMs?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
};

type GroqChatResponse = {
  choices?: Array<{
    finish_reason?: string | null;
    message?: { content?: string | null };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
  error?: { message?: string; type?: string; code?: string };
};

type GroqResult = {
  data: Record<string, unknown>;
  keyUsed: string;
  modelUsed: string;
  /** Requests made, including retries (1 = first try succeeded). */
  attempts?: number;
};

/** One Groq request; a 429 / 5xx / dropped connection is retried with backoff. */
export async function generateJsonGroq(
  prompt: string,
  systemPrompt: string,
  opts: GenerateJsonGroqOpts,
): Promise<GroqResult> {
  const delays = opts.retryDelaysMs ?? GROQ_RETRY_DELAYS_MS;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 0; ; attempt++) {
    try {
      return { ...(await requestOnce(prompt, systemPrompt, opts)), attempts: attempt + 1 };
    } catch (err) {
      const delay = delays[attempt];
      if (!(err instanceof GroqUnavailableError) || !err.retryable || delay == null) throw err;
      const wait = Math.max(delay, err.retryAfterMs ?? 0);
      if (opts.deadlineMs != null && Date.now() + wait >= opts.deadlineMs) throw err;
      console.warn(
        `[groq] ${err.message.slice(0, 160)} — retry ${attempt + 1}/${delays.length} in ${wait}ms`,
      );
      await sleep(wait);
    }
  }
}

/** Each key is its own Groq organisation; a daily (TPD) limit lasts far longer than a retry delay. */
const DAILY_LIMIT_COOLDOWN_MS = 15 * 60_000;
const keyCooldownUntil = new Map<string, number>();

function isDailyLimit(err: unknown): boolean {
  return err instanceof GroqUnavailableError && err.statusCode === 429 && /\(TPD\)|per day/i.test(err.message);
}

/** Keys that are not cooling down after a daily-limit 429 first; order is otherwise kept. */
export function groqKeysByAvailability(keys: readonly GroqKey[], now = Date.now()): GroqKey[] {
  const ready = keys.filter((k) => (keyCooldownUntil.get(k.name) ?? 0) <= now);
  return [...ready, ...keys.filter((k) => !ready.includes(k))];
}

export function resetGroqKeyCooldowns(): void {
  keyCooldownUntil.clear();
}

/**
 * One call and exactly one retry. The retry goes to the next available key
 * (a separate quota) when there is one, otherwise the same key after
 * retryDelayMs. A non-retryable error (unparseable JSON, bad request) is
 * thrown at once.
 */
export async function generateJsonGroqWithFailover(
  prompt: string,
  systemPrompt: string,
  opts: Omit<GenerateJsonGroqOpts, "apiKey" | "retryDelaysMs"> & {
    keys: readonly GroqKey[];
    retryDelayMs?: number;
  },
): Promise<GroqResult> {
  const { keys, retryDelayMs = 2_000, ...rest } = opts;
  const ordered = groqKeysByAvailability(keys);
  const first = ordered[0];
  if (!first) throw new Error("Groq is not configured (set GROQ_API_KEY / GROQ_API_KEY_1..N)");
  const sleep = rest.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  try {
    return { ...(await requestOnce(prompt, systemPrompt, { ...rest, apiKey: first })), attempts: 1 };
  } catch (err) {
    if (!(err instanceof GroqUnavailableError) || !err.retryable) throw err;
    if (isDailyLimit(err)) keyCooldownUntil.set(first.name, Date.now() + DAILY_LIMIT_COOLDOWN_MS);
    const next = ordered.find((k) => k !== first && (keyCooldownUntil.get(k.name) ?? 0) <= Date.now());
    const retryKey = next ?? first;
    const wait = next ? 0 : Math.max(retryDelayMs, err.retryAfterMs ?? 0);
    if (rest.deadlineMs != null && Date.now() + wait >= rest.deadlineMs) throw err;
    console.warn(`[groq] ${err.message.slice(0, 160)} — retry 1/1 on ${retryKey.name}${wait ? ` in ${wait}ms` : ""}`);
    if (wait) await sleep(wait);
    try {
      return { ...(await requestOnce(prompt, systemPrompt, { ...rest, apiKey: retryKey })), attempts: 2 };
    } catch (retryErr) {
      if (isDailyLimit(retryErr)) keyCooldownUntil.set(retryKey.name, Date.now() + DAILY_LIMIT_COOLDOWN_MS);
      throw retryErr;
    }
  }
}

async function requestOnce(
  prompt: string,
  systemPrompt: string,
  opts: GenerateJsonGroqOpts,
): Promise<GroqResult> {
  const key = opts.apiKey;
  if (!key?.value) {
    throw new GroqUnavailableError("Groq API key missing");
  }

  const model = opts.model?.trim() || loadModel();
  const maxTokens = opts.maxTokens ?? DEFAULT_MAX_TOKENS;
  const requestTimeoutMs = opts.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), requestTimeoutMs);
  const started = Date.now();

  console.log(
    `[groq] → request model=${model} key=${key.name} ` +
      `promptChars=${prompt.length} systemChars=${systemPrompt.length} ` +
      `maxTokens=${maxTokens} timeoutMs=${requestTimeoutMs}`,
  );

  try {
    const res = await (opts.fetchImpl ?? fetch)(GROQ_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key.value}`,
        "Content-Type": "application/json",
      },
      signal: controller.signal,
      body: JSON.stringify({
        model,
        temperature: 0,
        // Education, subjects, duration and final-year project all go through here.
        seed: GROQ_EXTRACTION_SEED,
        max_tokens: maxTokens,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: prompt },
        ],
      }),
    });

    const elapsed = Date.now() - started;
    const rawBody = await res.text();

    if (!res.ok) {
      let detail = rawBody.slice(0, 400);
      try {
        const errJson = JSON.parse(rawBody) as GroqChatResponse;
        detail = errJson.error?.message ?? detail;
      } catch {
        /* keep raw */
      }
      const retry = {
        retryable: res.status === 429 || res.status >= 500,
        retryAfterMs: retryAfterMs(res.headers.get("retry-after")),
      };
      if (res.status === 429) {
        throw new GroqUnavailableError(
          `Groq rate limited on ${key.name}: ${detail}`,
          { ...retry, statusCode: res.status },
        );
      }
      throw new GroqUnavailableError(
        `Groq HTTP ${res.status} on ${key.name}: ${detail}`,
        { ...retry, statusCode: res.status },
      );
    }

    let parsedRes: GroqChatResponse;
    try {
      parsedRes = JSON.parse(rawBody) as GroqChatResponse;
    } catch {
      throw new GroqUnavailableError(
        `Groq returned non-JSON envelope on ${key.name}`,
      );
    }

    const choice = parsedRes.choices?.[0];
    const finish = choice?.finish_reason ?? null;
    const text = choice?.message?.content ?? "";

    console.log(
      `[groq] ← response model=${model} key=${key.name} elapsedMs=${elapsed} ` +
        `chars=${text.length} finish=${finish ?? "?"} ` +
        `tokens=${parsedRes.usage?.total_tokens ?? "?"}`,
    );

    if (finish === "length") {
      throw new GroqUnavailableError(
        `Groq response truncated (finish_reason=length) on ${key.name}`,
        { rawContent: text },
      );
    }
    if (!text.trim()) {
      throw new GroqUnavailableError(`Empty Groq response on ${key.name}`);
    }

    let data: Record<string, unknown>;
    try {
      data = JSON.parse(stripJsonFence(text)) as Record<string, unknown>;
    } catch (err) {
      throw new GroqUnavailableError(
        `Invalid JSON from Groq on ${key.name}: ${
          err instanceof Error ? err.message : String(err)
        }`,
        { rawContent: text },
      );
    }

    if (opts.responseSchema) {
      try {
        data = opts.responseSchema.parse(data) as Record<string, unknown>;
      } catch (err) {
        throw new GroqUnavailableError(
          `Invalid JSON from Groq on ${key.name}: ${
            err instanceof Error ? err.message : String(err)
          }`,
          { rawContent: text },
        );
      }
    }

    return { data, keyUsed: key.name, modelUsed: model };
  } catch (err) {
    if (err instanceof GroqUnavailableError) throw err;
    if (controller.signal.aborted) {
      throw new GroqUnavailableError(
        `Groq request timed out after ${requestTimeoutMs}ms on ${key.name}`,
        { timedOut: true, retryable: opts.retryTimeout === true },
      );
    }
    const cause =
      err instanceof Error && err.cause && typeof err.cause === "object"
        ? (err.cause as { code?: string }).code
        : undefined;
    const message = err instanceof Error ? err.message : String(err);
    throw new GroqUnavailableError(cause ? `${message} (${cause})` : message, {
      retryable: NETWORK_ERROR.test(`${message} ${cause ?? ""}`),
    });
  } finally {
    clearTimeout(timer);
  }
}
