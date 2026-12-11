import { createHmac, timingSafeEqual } from "crypto";
import type { Request, Response } from "express";

/**
 * Database readiness check for after publishing. Unlike `/health` (instant,
 * public, never touches the database), this runs `SELECT 1` and is not
 * public: callers must send `X-Readiness-Token`, an HMAC derived from
 * SESSION_SECRET, so the token never has to be stored or shared separately.
 * Unauthenticated requests get 404 so the endpoint is not discoverable.
 */
const TOKEN_LABEL = "archisign-readiness-v1";
const DB_TIMEOUT_MS = 3_000;

export function readinessToken(secret: string): string {
  return createHmac("sha256", secret).update(TOKEN_LABEL).digest("hex");
}

function tokenMatches(given: unknown, expected: string): boolean {
  if (typeof given !== "string") return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface ReadinessDeps {
  secret: () => string | undefined;
  ping: () => Promise<void>;
  now?: () => number;
}

export function buildReadinessHandler(deps: ReadinessDeps) {
  const now = deps.now ?? Date.now;
  return async (req: Request, res: Response) => {
    res.setHeader("Cache-Control", "no-store");
    const secret = deps.secret();
    if (!secret || !tokenMatches(req.get("x-readiness-token"), readinessToken(secret))) {
      res.status(404).json({ message: "Not found" });
      return;
    }
    const start = now();
    try {
      await Promise.race([
        deps.ping(),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), DB_TIMEOUT_MS).unref()),
      ]);
      res.status(200).json({ status: "ready", database: "ok", latencyMs: now() - start });
    } catch (err) {
      // Fixed reason codes only: never echo driver errors (they can contain hosts or credentials).
      const reason = err instanceof Error && err.message === "timeout" ? "timeout" : "error";
      res.status(503).json({ status: "not_ready", database: reason, latencyMs: now() - start });
    }
  };
}
