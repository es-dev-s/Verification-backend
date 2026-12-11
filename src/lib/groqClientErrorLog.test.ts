import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatGroqErrorForLog, GroqUnavailableError } from "./groqClient.js";

describe("formatGroqErrorForLog (Bug H)", () => {
  it("includes status code, timeout flag, and message", () => {
    const err = new GroqUnavailableError("Groq HTTP 429 on GROQ_API_KEY: rate limit", {
      statusCode: 429,
      timedOut: false,
      retryable: true,
    });
    assert.match(formatGroqErrorForLog(err), /status=429/);
    assert.match(formatGroqErrorForLog(err), /timeout=false/);
    assert.match(formatGroqErrorForLog(err), /rate limit/);
    assert.match(
      formatGroqErrorForLog(err, "abc123sha"),
      /status=429 timeout=false message=.*rate limit sha256=abc123sha/,
    );
  });

  it("marks client timeouts", () => {
    const err = new GroqUnavailableError("Groq request timed out after 60000ms on GROQ_API_KEY", {
      timedOut: true,
    });
    assert.match(formatGroqErrorForLog(err), /status=n\/a/);
    assert.match(formatGroqErrorForLog(err), /timeout=true/);
  });
});
