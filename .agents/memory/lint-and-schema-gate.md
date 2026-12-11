---
name: Lint and database-change gate decisions
description: Why ESLint dependencies are pinned/overridden the way they are, and how the schema preview reaches production.
---

ESLint pulls `minimatch`, which the project's global `brace-expansion` 2.x override breaks (newer minimatch imports a named `expand` export); the failure is latent until a glob is matched. Keep the nested override that gives `minimatch` brace-expansion 5.x, and keep minimatch at a patched release (>= 11.0.1).

**Why:** The dependency-security test bans globbing libraries from shipped packages and sets version floors; downgrading ESLint to dodge the override reintroduced an advisory-flagged minimatch.

**How to apply:** After changing lint tooling, run `npm ls brace-expansion minimatch`, `npm audit`, and the dependency-security test; actually call `minimatch()` to confirm it works.

The database-change preview cannot read production from shell scripts. Production is compared by running the printed catalog query through the agent's read-only production SQL, saving the JSON, and passing it to the gate. That query requires an authenticated user session; when it is refused, say the production comparison was skipped.

**Why:** Shell has only the development DATABASE_URL; Publish, not the agent, applies production schema changes.
