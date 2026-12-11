import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { generateJsonGroq, GROQ_EXTRACTION_SEED, GROQ_RETRY_DELAYS_MS } from "./groqClient.js";

const key = { name: "GROQ_API_KEY_1", value: "test" };

function okResponse(content: unknown): Response {
  return new Response(
    JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(content) } }] }),
    { status: 200 },
  );
}

function scriptedFetch(responses: Array<() => Response>) {
  let calls = 0;
  const fetchImpl = (async () => responses[calls++]!()) as unknown as typeof fetch;
  return { fetchImpl, calls: () => calls };
}

describe("Groq extraction sampling", () => {
  it("sends temperature 0 and a fixed seed on every call", async () => {
    let body: { temperature?: number; seed?: number } = {};
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      body = JSON.parse(String(init?.body)) as { temperature?: number; seed?: number };
      return okResponse({ ok: true });
    }) as typeof fetch;
    await generateJsonGroq("p", "s", { apiKey: key, fetchImpl, retryDelaysMs: [] });
    assert.equal(body.temperature, 0);
    assert.equal(body.seed, GROQ_EXTRACTION_SEED);
    assert.equal(GROQ_EXTRACTION_SEED, 0);
  });
});

describe("Groq retry", () => {
  it("retries 429 then 503 with 2s / 5s waits and returns the third answer", async () => {
    const waits: number[] = [];
    const { fetchImpl, calls } = scriptedFetch([
      () => new Response(JSON.stringify({ error: { message: "rate limit" } }), { status: 429 }),
      () => new Response("Service Unavailable", { status: 503 }),
      () => okResponse({ rows: [] }),
    ]);
    const out = await generateJsonGroq("p", "s", {
      apiKey: key,
      fetchImpl,
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    assert.deepEqual(out.data, { rows: [] });
    assert.equal(calls(), 3);
    assert.deepEqual(waits, GROQ_RETRY_DELAYS_MS);
    assert.deepEqual(GROQ_RETRY_DELAYS_MS, [2000, 5000]);
  });

  it("waits for Retry-After when Groq asks for longer", async () => {
    const waits: number[] = [];
    const { fetchImpl } = scriptedFetch([
      () => new Response("{}", { status: 429, headers: { "retry-after": "4" } }),
      () => okResponse({ ok: true }),
    ]);
    await generateJsonGroq("p", "s", { apiKey: key, fetchImpl, sleep: async (ms) => void waits.push(ms) });
    assert.deepEqual(waits, [4000]);
  });

  it("gives up after two retries", async () => {
    const { fetchImpl, calls } = scriptedFetch([
      () => new Response("{}", { status: 503 }),
      () => new Response("{}", { status: 503 }),
      () => new Response("{}", { status: 503 }),
    ]);
    await assert.rejects(
      generateJsonGroq("p", "s", { apiKey: key, fetchImpl, sleep: async () => undefined }),
      /Groq HTTP 503/,
    );
    assert.equal(calls(), 3);
  });

  it("does not retry a 400 or when retries are off", async () => {
    const bad = scriptedFetch([() => new Response("{}", { status: 400 })]);
    await assert.rejects(generateJsonGroq("p", "s", { apiKey: key, fetchImpl: bad.fetchImpl }), /HTTP 400/);
    assert.equal(bad.calls(), 1);
    const off = scriptedFetch([() => new Response("{}", { status: 429 })]);
    await assert.rejects(
      generateJsonGroq("p", "s", { apiKey: key, fetchImpl: off.fetchImpl, retryDelaysMs: [] }),
      /rate limited/,
    );
    assert.equal(off.calls(), 1);
  });

  it("retries a timeout once when education asks, and not by default", async () => {
    const hanging = (untilCall: number) => {
      let calls = 0;
      const fetchImpl = (async (_url: string, init?: RequestInit) => {
        calls += 1;
        if (calls <= untilCall) {
          await new Promise<void>((_resolve, reject) => {
            const abort = () => {
              const err = new Error("The operation was aborted");
              err.name = "AbortError";
              reject(err);
            };
            if (init?.signal?.aborted) abort();
            else init?.signal?.addEventListener("abort", abort, { once: true });
          });
        }
        return okResponse({ degreeTitle: "Bachelor of Engineering" });
      }) as typeof fetch;
      return { fetchImpl, calls: () => calls };
    };

    const once = hanging(1);
    const recovered = await generateJsonGroq("p", "s", {
      apiKey: key,
      fetchImpl: once.fetchImpl,
      requestTimeoutMs: 30,
      retryDelaysMs: [5],
      retryTimeout: true,
      sleep: async () => undefined,
    });
    assert.equal(once.calls(), 2);
    assert.equal(recovered.data.degreeTitle, "Bachelor of Engineering");

    const noRetry = hanging(1);
    await assert.rejects(
      generateJsonGroq("p", "s", {
        apiKey: key,
        fetchImpl: noRetry.fetchImpl,
        requestTimeoutMs: 30,
        retryDelaysMs: [5],
        sleep: async () => undefined,
      }),
      /timed out/,
    );
    assert.equal(noRetry.calls(), 1);
  });

  it("does not start a retry past the deadline", async () => {
    const { fetchImpl, calls } = scriptedFetch([() => new Response("{}", { status: 503 })]);
    await assert.rejects(
      generateJsonGroq("p", "s", {
        apiKey: key,
        fetchImpl,
        deadlineMs: Date.now() + 1000,
        sleep: async () => undefined,
      }),
      /HTTP 503/,
    );
    assert.equal(calls(), 1);
  });
});
