---
name: Running Playwright e2e in this workspace
description: How to actually run the tests/e2e suite here (NixOS browser + server lifetime gotchas)
---

**Rule:** prefer the pre-publish gate script, which already handles everything below (own test server, system chromium, throwaway partner API key, cleanup). For a subset, replicate its approach by hand.

`npx playwright install chromium` downloads a browser that fails on NixOS (`libgbm.so.1` missing). Use the system chromium via `E2E_CHROMIUM_PATH=$(which chromium)`.

Background servers started in one agent shell command are killed when that command exits. Start the e2e server and run playwright in the SAME shell command, and wait for `/` to return 200 (not just `/health`, which answers before routes are ready).

Specs assume the auth bypass is ON (most need it); any spec that needs the signed-out view must stub `/api/auth/user` to 401 itself.

**Why:** debugging cycles were lost to ECONNREFUSED mid-run, to the libgbm failure, and to specs that silently rotted because the full suite was never run together.
