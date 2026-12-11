import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  chunkCountFor,
  classifyExtractError,
  extractChunkWithRetry,
  extractSubjectsDetailed,
  failedPagesOf,
  pagesFailedWarning,
} from "./extractSubjects.js";
import { partialFromRead, partialFromSaved, partialReportOf, PARTIAL_HASH_PREFIX } from "./transcriptData.js";

const K1 = { name: "K1", value: "x" };
const K2 = { name: "K2", value: "y" };
const NO_WAIT = { rateLimited: 1, other: 1 };
const far = () => Date.now() + 60_000;

function pagesText(n: number): string {
  return Array.from({ length: n }, (_, i) => `--- page ${i + 1} ---\nSubject P${i + 1}A\nSubject P${i + 1}B`).join("\n");
}

/** Fake Groq read: returns one subject per "Subject …" line in the chunk. */
function reader(failOn: (chunk: string, key: string, attempt: number) => Error | null) {
  const seen = new Map<string, number>();
  const calls: string[] = [];
  const call = async (chunk: string, key: { name: string }) => {
    const n = (seen.get(chunk) ?? 0) + 1;
    seen.set(chunk, n);
    calls.push(key.name);
    const err = failOn(chunk, key.name, n);
    if (err) throw err;
    return { subjects: [...chunk.matchAll(/Subject (\S+)/g)].map((m) => ({ name: `Subject ${m[1]}` })) };
  };
  return { call, calls };
}

describe("transcript chunk retry", () => {
  it("classifies 429, cut-off, empty, invalid JSON and timeouts", () => {
    assert.equal(classifyExtractError(new Error("Groq rate limited on K1: slow down")), "rate_limited");
    assert.equal(classifyExtractError(new Error("Groq response truncated (finish_reason=length) on K1")), "cut_off");
    assert.equal(classifyExtractError(new Error("Empty Groq response on K1")), "empty");
    assert.equal(classifyExtractError(new Error("Invalid JSON from Groq on K1: Unexpected end")), "invalid_json");
    assert.equal(classifyExtractError(new Error("Groq request timed out after 60000ms on K1")), "timeout");
  });

  it("a failed chunk is retried on another key", async () => {
    const r = reader((_c, key) => (key === "K1" ? new Error("Groq rate limited on K1") : null));
    const out = await extractChunkWithRetry("Subject A", K1, [K1, K2], far(), { call: r.call, backoffMs: NO_WAIT });
    assert.equal(out.ok, true);
    assert.deepEqual(r.calls, ["K1", "K2"]);
  });

  it("with one key the chunk is retried on the same key after a backoff", async () => {
    const r = reader((_c, _k, n) => (n === 1 ? new Error("Empty Groq response on K1") : null));
    const out = await extractChunkWithRetry("Subject A", K1, [K1], far(), { call: r.call, backoffMs: NO_WAIT });
    assert.equal(out.ok, true);
    assert.deepEqual(r.calls, ["K1", "K1"]);
    assert.deepEqual(out.attempts, [{ key: "K1", reason: "empty" }]);
  });

  it("a chunk that keeps failing makes the read partial and logs its pages", async () => {
    const text = pagesText(4);
    const r = reader(() => new Error("Groq response truncated (finish_reason=length) on K"));
    const out = await extractSubjectsDetailed([{ documentId: "d1", text }], {
      keys: [K1, K2],
      call: r.call,
      backoffMs: NO_WAIT,
      deadlineMs: far(),
      // Force two chunks so one page-pair can fail while the other is read.
      maxChunkChars: 40,
    });
    assert.equal(out.partial, true);
    assert.ok(out.failedChunks.length >= 1);
    assert.equal(out.failedChunks[0]!.reason, "cut_off");
    assert.ok(out.failedChunks.some((f) => f.pages.length > 0));
  });

  it("a cut-off response continues from salvaged subjects instead of staying partial", async () => {
    const { GroqUnavailableError } = await import("../lib/groqClient.js");
    let calls = 0;
    const call = async (chunk: string, _key: { name: string }, _ms: number, _dl?: number, prompt?: string) => {
      calls += 1;
      if (!prompt) {
        throw new GroqUnavailableError("Groq response truncated (finish_reason=length) on K1", {
          rawContent: JSON.stringify({
            s: [
              { n: "Subject P1A", c: null },
              { n: "Subject P1B", c: null },
            ],
          }),
        });
      }
      return {
        subjects: [
          { name: "Subject P2A" },
          { name: "Subject P2B" },
        ],
      };
    };
    const out = await extractSubjectsDetailed([{ documentId: "d1", text: pagesText(2) }], {
      keys: [K1],
      call,
      backoffMs: NO_WAIT,
      deadlineMs: far(),
    });
    assert.equal(out.partial, false);
    assert.ok(calls >= 2, `expected a continue call, got ${calls}`);
    assert.deepEqual(
      out.rows.map((x) => x.name).sort(),
      ["Subject P1A", "Subject P1B", "Subject P2A", "Subject P2B"],
    );
  });

  it("a complete read is not partial", async () => {
    const r = reader(() => null);
    const out = await extractSubjectsDetailed([{ documentId: "d1", text: pagesText(3) }], {
      keys: [K1],
      call: r.call,
      deadlineMs: far(),
    });
    assert.equal(out.partial, false);
    assert.equal(out.rows.length, 6);
  });

  it("a full read of every page gives no warning", async () => {
    const text = [
      "Total subjects: 4",
      "--- page 1 ---",
      "Subject P1A",
      "Subject P1B",
      "--- page 2 ---",
      "Subject P2A",
      "Subject P2B",
    ].join("\n");
    const r = reader(() => null);
    const out = await extractSubjectsDetailed([{ documentId: "d1", text }], {
      keys: [K1],
      call: r.call,
      deadlineMs: far(),
    });
    assert.equal(out.rows.length, 4);
    assert.ok(out.pageSuccess.length >= 2);
    assert.ok(out.pageSuccess.every((p) => p.ok), "every page flag must be ok");
    assert.equal(out.partial, false);
    assert.equal(out.failedChunks.length, 0);
  });

  it("short subject count with every page read is not partial (no warning)", async () => {
    const text = [
      "Total subjects: 10",
      "--- page 1 ---",
      "Subject P1A",
      "--- page 2 ---",
      "Subject P2A",
    ].join("\n");
    const r = reader(() => null);
    const out = await extractSubjectsDetailed([{ documentId: "d1", text }], {
      keys: [K1],
      call: r.call,
      deadlineMs: far(),
    });
    assert.ok(out.pageSuccess.every((p) => p.ok), "pages themselves succeeded");
    assert.equal(out.partial, false, "a full read never warns");
    assert.equal(out.countShort, true, "the short count is still reported for logs");
    assert.equal(out.failedChunks.length, 0, "do not invent page failures");
    assert.equal(partialFromRead(out), undefined);
    assert.equal(pagesFailedWarning(failedPagesOf(out.pageSuccess)), null);
  });

  it("a failed page after retry sets pageSuccess false and warns", async () => {
    const text = pagesText(4);
    const r = reader((chunk) =>
      /Subject P3A/.test(chunk) ? new Error("Empty Groq response on K") : null,
    );
    const out = await extractSubjectsDetailed([{ documentId: "d1", text }], {
      keys: [K1],
      call: r.call,
      backoffMs: NO_WAIT,
      deadlineMs: far(),
      maxChunkChars: 40,
    });
    assert.equal(out.partial, true);
    assert.ok(out.pageSuccess.some((p) => !p.ok));
    assert.ok(out.failedChunks.length >= 1);
    const failed = failedPagesOf(out.pageSuccess);
    assert.ok(failed.includes(3), `page 3 must be named, got ${failed.join(",")}`);
    assert.deepEqual(partialFromRead(out)?.pages, failed);
    assert.match(pagesFailedWarning(failed) ?? "", /Some pages couldn't be read \(pages? .*3/);
  });

  it("long documents are split even with a single key; short ones are not split by key count", async () => {
    assert.equal(chunkCountFor(40_000, 1, 14_000), 3);
    assert.equal(chunkCountFor(5_000, 1, 14_000), 1);
    assert.equal(chunkCountFor(5_000, 3, 14_000), 1);
    const r = reader(() => null);
    const out = await extractSubjectsDetailed([{ documentId: "d1", text: pagesText(6) }], {
      keys: [K1],
      call: r.call,
      deadlineMs: far(),
      maxChunkChars: 60,
    });
    assert.ok(r.calls.length >= 3, `expected ≥3 requests, got ${r.calls.length}`);
    assert.equal(out.rows.length, 12);
  });
});

describe("partial read record", () => {
  it("collects pages and reasons", () => {
    const p = partialReportOf([
      { pages: [4, 3], reason: "cut_off" },
      { pages: [3], reason: "rate_limited" },
    ]);
    assert.deepEqual(p, { failedChunks: 2, pages: [3, 4], reasons: ["cut_off", "rate_limited"] });
  });

  it("a saved partial hash is read back and never equals a real hash", () => {
    assert.equal(partialFromSaved("abc", "abc"), null);
    const saved = partialFromSaved(`${PARTIAL_HASH_PREFIX}abc`, JSON.stringify({ failedChunks: 1, pages: [2], reasons: ["empty"] }));
    assert.deepEqual(saved, { failedChunks: 1, pages: [2], reasons: ["empty"] });
  });

  it("a stale saved partial with no failed pages is ignored", () => {
    const hash = `${PARTIAL_HASH_PREFIX}abc`;
    assert.equal(partialFromSaved(hash, JSON.stringify({ failedChunks: 0, pages: [], reasons: [] })), null);
    assert.equal(partialFromSaved(hash, "not json"), null);
    assert.equal(partialFromSaved(hash, null), null);
  });

  it("a partial is only recorded with failed pages", () => {
    const ok = [{ documentId: "d", page: 1, ok: true }, { documentId: "d", page: 2, ok: true }];
    assert.equal(partialFromRead({ partial: false, failedChunks: [], pageSuccess: ok }), undefined);
    assert.equal(partialFromRead({ partial: true, failedChunks: [], pageSuccess: ok }), undefined);
  });
});

describe("pages-failed warning", () => {
  it("is null for a full read and names the failed pages otherwise", () => {
    assert.equal(pagesFailedWarning([]), null);
    assert.equal(pagesFailedWarning(null), null);
    assert.equal(pagesFailedWarning([3]), "Some pages couldn't be read (page 3).");
    assert.equal(pagesFailedWarning([5, 3, 3]), "Some pages couldn't be read (pages 3 and 5).");
    assert.equal(pagesFailedWarning([4, 2, 7]), "Some pages couldn't be read (pages 2, 4 and 7).");
  });

  it("failedPagesOf lists only pages that failed", () => {
    assert.deepEqual(
      failedPagesOf([
        { documentId: "a", page: 2, ok: false },
        { documentId: "a", page: 1, ok: true },
        { documentId: "b", page: 2, ok: false },
        { documentId: "b", page: 5, ok: false },
      ]),
      [2, 5],
    );
  });
});
