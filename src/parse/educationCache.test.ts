import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isHeuristicEducationResult,
  shouldReuseEducationCache,
} from "./educationCache.js";

describe("education Read cache (Bug H)", () => {
  it("treats fallback / heuristics_fallback as heuristic", () => {
    assert.equal(isHeuristicEducationResult({ fallback: true }), true);
    assert.equal(
      isHeuristicEducationResult({ flags: ["heuristics_fallback"] }),
      true,
    );
    assert.equal(isHeuristicEducationResult({ fallback: false, flags: [] }), false);
    assert.equal(isHeuristicEducationResult(null), false);
  });

  it("does not reuse heuristic or stale DONE jobs (Re-read must retry Groq)", () => {
    assert.equal(
      shouldReuseEducationCache({
        status: "DONE",
        stale: false,
        resultJson: { fallback: false, flags: [] },
      }),
      true,
    );
    assert.equal(
      shouldReuseEducationCache({
        status: "DONE",
        stale: false,
        resultJson: { fallback: true, flags: ["heuristics_fallback"] },
      }),
      false,
    );
    assert.equal(
      shouldReuseEducationCache({
        status: "DONE",
        stale: true,
        resultJson: { fallback: false },
      }),
      false,
    );
  });
});
