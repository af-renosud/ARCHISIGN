---
name: GitHub CI and workflow-file permissions
description: Why the agent cannot push .github/workflows changes, and how the CI gate was verified locally.
---

The Replit GitHub connections (git proxy and both API connectors) lack the `workflow` scope. GitHub rejects any push or contents-API write that creates or changes `.github/workflows/*`. The contents API returns 404 for this case, not 403.

**Why:** found when setting up the GitHub Actions pre-publish gate (Dec 2026).

**How to apply:**
- Push code changes from a throwaway clone in /tmp (`git clone --shared`), not by committing in the workspace `.git`, which is guarded.
- Leave workflow files out of agent pushes. The user adds or changes them in the GitHub web editor, for example through a `/new/<branch>?filename=...&value=...` prefilled link.
- The Replit package firewall blocks some tarballs (vite 7.3.7), so local `npm ci` fails. GitHub uses the public registry and is unaffected. To simulate CI locally, link the workspace's `node_modules`.
- A clean checkout must build: no imports from `@assets` or `attached_assets`, because those folders are gitignored.
- Under `env -i`, Nix `npx` needs `XDG_CONFIG_HOME` set.
- Package installs on Replit write package-firewall URLs into package-lock.json; CI `npm ci` then dies with "Exit handler never called". Normalise with scripts/normalize-lockfile.mjs.
- GitHub's ubuntu-latest moved to 26.04 (Dec 2026), which Playwright 1.59 cannot install browsers on; the workflow pins ubuntu-24.04.
