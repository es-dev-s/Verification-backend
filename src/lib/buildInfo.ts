import { execFileSync } from "node:child_process";

let cached: string | null = null;

/**
 * Short git SHA of the running backend. GIT_COMMIT (set at build/deploy) wins;
 * otherwise `git rev-parse` in the working dir; otherwise the process start time.
 */
export function buildCommit(): string {
  if (cached) return cached;
  const fromEnv = process.env.GIT_COMMIT?.trim() || process.env.SOURCE_VERSION?.trim();
  if (fromEnv) {
    cached = fromEnv.slice(0, 7);
    return cached;
  }
  try {
    const sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      cwd: process.cwd(),
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2_000,
    })
      .toString()
      .trim();
    if (/^[0-9a-f]{4,40}$/i.test(sha)) {
      cached = sha;
      return cached;
    }
  } catch {
    // No git in the deploy image: fall through to build time.
  }
  cached = `built ${new Date().toISOString().slice(0, 16).replace("T", " ")}Z`;
  return cached;
}
