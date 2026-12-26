---
name: GitHub CI and workflow-file permissions
description: Why the agent cannot push .github/workflows changes, and how the CI gate was verified locally.
---

The GitHub proxy can push `.github/workflows/*` after reconnecting GitHub (App) with `workflow` permission. Do not assume the earlier scope restriction is permanent.

**Why:** GitHub explicitly rejected the OAuth workflow scope before reauthorization. After reconnecting GitHub (App), a normal push including both workflows succeeded and the remote and local commit IDs matched.

**How to apply:**
- If a generic sync rejection recurs, check the actual remote rejection and compare heads. A dry run alone did not reveal the missing scope.
- The Replit package firewall blocks some tarballs (vite 7.3.7), so local `npm ci` fails. GitHub uses the public registry and is unaffected. To simulate CI locally, link the workspace's `node_modules`.
- A clean checkout must build: no imports from `@assets` or `attached_assets`, because those folders are gitignored.
- Under `env -i`, Nix `npx` needs `XDG_CONFIG_HOME` set.
- Package installs on Replit write package-firewall URLs into package-lock.json; CI `npm ci` then dies with "Exit handler never called". Normalise with scripts/normalize-lockfile.mjs.
- GitHub's ubuntu-latest moved to 26.04 (Dec 2026), which Playwright 1.59 cannot install browsers on; the workflow pins ubuntu-24.04.
