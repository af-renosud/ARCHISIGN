/**
 * Post-publish readiness check: calls the non-public `/ready` endpoint of a
 * running ArchiSign instance and confirms the database responds.
 *
 * Usage: npx tsx scripts/check-readiness.ts <base-url>
 * Needs SESSION_SECRET (the same value the target instance uses) to derive
 * the request token. Prints only status, never the token.
 */
import { readinessToken } from "../server/routes/readiness";

async function main() {
  const base = process.argv[2];
  if (!base) throw new Error("Usage: npx tsx scripts/check-readiness.ts <base-url>");
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("SESSION_SECRET is not set");
  const url = new URL("/ready", base);
  const res = await fetch(url, {
    headers: { "X-Readiness-Token": readinessToken(secret) },
    signal: AbortSignal.timeout(15_000),
  });
  const body = await res.text();
  console.log(`${url.origin}/ready -> HTTP ${res.status} ${body}`);
  if (res.status === 404) {
    console.log("404: token rejected or endpoint missing (is this build published, and does it use the same SESSION_SECRET?)");
  }
  if (res.status !== 200) process.exit(1);
  console.log("READY: the app is up and its database responds.");
}

main().catch((err) => {
  console.error(`Readiness check failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
