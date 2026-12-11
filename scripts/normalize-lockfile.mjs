#!/usr/bin/env node
// Rewrites Replit package-firewall tarball URLs in package-lock.json to the
// public npm registry, so `npm ci` works outside Replit (GitHub Actions).
// The tarballs and integrity hashes are identical; npm on Replit still routes
// registry.npmjs.org through the firewall via its configured registry.
//
// Usage: node scripts/normalize-lockfile.mjs          (rewrite in place)
//        node scripts/normalize-lockfile.mjs --check  (exit 1 if any remain)
import { readFileSync, writeFileSync } from "fs";

const FILE = "package-lock.json";
const PATTERN = /https?:\/\/package-firewall\.replit\.(?:internal|local)\/npm\//g;
const text = readFileSync(FILE, "utf-8");
const count = (text.match(PATTERN) || []).length;

if (process.argv.includes("--check")) {
  if (count > 0) {
    console.error(`${FILE} has ${count} Replit-internal download URL(s) that CI cannot reach. Run: node scripts/normalize-lockfile.mjs`);
    process.exit(1);
  }
  console.log(`${FILE} uses public registry URLs only.`);
} else {
  writeFileSync(FILE, text.replace(PATTERN, "https://registry.npmjs.org/"));
  console.log(`Rewrote ${count} URL(s) in ${FILE}.`);
}
