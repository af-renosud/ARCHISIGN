# Archisign — E-Signature Platform

Internal tool for a French architecture firm (Maître d'Œuvre) handling external sign-offs (clients, contractors, partners) on architectural plans and contracts. Tokenised + OTP signing, Gmail integration, full audit trail, ArchiDoc / Architrak v1.x wire contract for inter-app integration.

Companion references (avoid duplicating their detail here):
- `ARCHISIGN_ARCHITECTURE.md` — engineering standards, service boundaries, AI-agent directives
- `ARCHITECTURE.md` — system architecture, schema, API
- `docs/INTER_APP_CONTRACT_v1.0.md` — frozen Inter-App Wire Contract (v1.0 + revs); contract is law for `/api/v1/*`

For implementation details and dependency versions, check current source and `package-lock.json`: architecture documents can lag the code. Engineering standards remain constraints, not a claim that every existing file complies.

## Stack
- **Runtime**: Node 22 (>=22.13 required by patched PDF.js), PostgreSQL 16 (Replit-hosted)
- **Frontend**: React 18 + Vite 7 + Tailwind 4 (Vite plugin, legacy config loaded with `@config`) + Shadcn (Radix) + wouter + TanStack Query 5 + react-hook-form + zod
- **Backend**: Express 5 + TypeScript (tsx in dev, esbuild bundle to `dist/index.cjs` in prod)
- **DB**: Drizzle ORM 0.45 over `pg` (no Neon HTTP driver — direct Postgres)
- **PDF**: `pdf-lib` + `@pdf-lib/fontkit` (server stamp); `pdfjs-dist` 6 (client canvas render)
- **File Storage**: Replit Object Storage (GCS-backed) via `@google-cloud/storage`; client uploads via Uppy
- **Email**: Gmail API (`googleapis`, lazy-loaded) through Replit Google Mail connector
- **Auth**: Google Workspace OAuth 2.0 (`openid-client` + `passport`, lazy OIDC discovery) for admin; token + OTP for external signers
- **Tests**: Node test runner suites under `server/**/__tests__/*.test.ts` + Playwright (`tests/e2e`); avoid hard-coded test counts

## Commands
| Command            | Purpose                                                |
|--------------------|--------------------------------------------------------|
| `npm run dev`      | Dev server (Express + Vite middleware) on port 5000    |
| `npm run build`    | Bundle via `tsx script/build.ts` → `dist/`             |
| `npm run start`    | Prod server: `node dist/index.cjs`                     |
| `npm run check`    | `tsc` typecheck                                        |
| `npm run db:push`  | `drizzle-kit push` — push schema to DB (no migrations) |
| `./scripts/run-node-tests.sh` | Run all server Node test suites; also invoked by `scripts/post-merge.sh` |
| `npx playwright test` | Run browser suites against an already-running test server; see testing guidance below |
| `npx tsx scripts/size-guard.ts` | Size guard (`--update` lowers limits, `--report` prints numbers) |
| `npx tsx scripts/route-table.ts` | Print route table in order, for before/after comparison of code moves |
| `./scripts/pre-publish-check.sh` | Full pre-publish gate (size guard, typecheck, lint, DB-change preview, build, Node tests, Playwright with its own test server) |
| `npx eslint .`     | Lint (also in the gate)                                |

Workflow `Start application` runs `npm run dev`. `.replit` configures deployment target `gce` (Reserved VM), `npm run build`, and `node ./dist/index.cjs` (port 5000 → 80). The port binds before route setup; `GET /health` is DB-free and is not a database-readiness check (use the token-gated `GET /ready`).

### Testing and reconciliation
- Run `npm run check`, `./scripts/run-node-tests.sh`, and relevant browser suites for code changes.
- `playwright.config.ts` does not start a server. Set `E2E_BASE_URL` to the test server; on NixOS, use `E2E_CHROMIUM_PATH=$(which chromium)` for the system browser.
- Admin browser tests need a dedicated development/test server with `E2E_AUTH_BYPASS=1`; disable scheduled jobs with `ARCHISIGN_DISABLE_SCHEDULERS=1`. These tests can write data: do not target production.
- `scripts/post-merge.sh` installs dependencies, pushes the schema, then runs Node tests. It does **not** run TypeScript or Playwright checks.
- The configured deployment build does **not** run the test suites automatically. Post-merge checks are not a pre-deployment test gate; use the pre-publish gate below.

### Pre-publish checks
`./scripts/pre-publish-check.sh` is the pre-publish gate (also the `pre-publish` validation step). In order, it runs the lockfile URL check, the size guard, typecheck, lint, the database-change preview, production build, all server Node tests, then the full Playwright suite. The browser suite runs against a test server the script starts and stops on `E2E_PORT` (default 5055), with auth bypass on, schedulers off and a throwaway partner API key. It stops at the first failure and prints GO / NO-GO with per-step timings; logs go to `generated-artifacts/pre-publish/`. It refuses to run in production.

**Lint:** `npx eslint .` (`eslint.config.js`, type-aware via `tsconfig.eslint.json`). Enforces no unhandled promises (use `await`, `.catch`, or `void` for deliberate fire-and-forget), React hook rules, and blocks `console.*` calls that log personal-data fields (email, names, phone, IP, OTP, tokens); log record IDs or fixed reason codes instead. Style rules are off. Exceptions must be line-scoped `eslint-disable-next-line <rule> -- reason`. The linter is dev-only and is the only reason `minimatch`/`brace-expansion` are in the lockfile; a nested `package.json` override gives `minimatch` `brace-expansion` 5.x (the global 2.x pin breaks it), and the dependency-security test allows them only as dev packages at patched versions.

**Regression suites (run with the Node tests, so in the gate and on GitHub):**
- Signed-PDF references (`server/services/__tests__/signedPdfReference.test.ts`): stamps five reference envelopes (single signer, multi-signer, initials, fixed-bottom, continuation chain) in a frozen clock/random environment and compares page counts, field geometry (±0.5 pt), certificate text and rendered page images with `server/services/__tests__/fixtures/signed-pdf/`. Failure images go to `generated-artifacts/pdf-reference-diffs/`. After an intentional stamping or certificate change, run `./scripts/update-pdf-references.sh`, review the image diffs and commit the fixtures.
- Signed-document integrity (`signedPdfIntegrity.test.ts`): previously signed PDFs in `fixtures/signed-pdf/archive/` must keep passing their hash checks and remain strippable and re-stampable. The regenerate script never overwrites archived files.
- Partner contract (`server/routes/__tests__/partnerApiContract.test.ts`, `server/services/__tests__/webhookContract.test.ts`): every `/api/v1/*` endpoint, error shape, API-key and rate-limit behaviour, and all seven webhook payloads with v1/v2 signatures, checked against strict schemas transcribed from the contract (`server/routes/__tests__/helpers/partnerContractSchemas.ts`). A new response field fails these tests until the schema (and contract) is updated.

**Database-change preview:** `npx tsx scripts/schema-preview.ts` is read-only. It prints what `db:push` would change in the database in `DATABASE_URL`, and with `--prod-catalog <file>` compares development with a production catalog snapshot (what Publish would change). Dropped tables/columns/enum values, type changes and new NOT NULL constraints give NO-GO unless their printed keys are listed in `ARCHISIGN_SCHEMA_ACK` (comma-separated). It never applies changes or writes migration files. `--print-catalog-sql` prints the read-only catalog query.

**Readiness check:** `GET /ready` runs `SELECT 1` and returns 200 / 503. It is not public: it needs header `X-Readiness-Token` (an HMAC derived from `SESSION_SECRET`) and returns 404 otherwise. `/health` stays instant and DB-free.

When the user types `run pre-publish checks` in the Agent chat:
1. Run the read-only catalog query (`--print-catalog-sql`) against production, save the JSON result to `generated-artifacts/prod-catalog.json`, then run the gate with `SCHEMA_PROD_CATALOG=generated-artifacts/prod-catalog.json`. If production cannot be queried, run the gate without it and say the production comparison was skipped.
2. Run the dependency audit, the code-security (SAST) scan and the personal-data (HoundDog) scan.
3. Report one combined GO / NO-GO: GO only if the gate passes and no scan reports a critical or high finding.

After the user publishes: run `npx tsx scripts/check-readiness.ts <published URL>` (expects READY), then check the deployment logs for errors since the publish.

If the user also asks, run `run pre-deployment audits` (below) afterwards. Never publish as part of this command.

**GitHub CI:** `.github/workflows/ci.yml` (repo `af-renosud/ARCHISIGN`) runs the same gate on every push and pull request. It uses a throwaway Postgres 16 service, adds `npm audit --omit=dev --audit-level=high`, and uploads logs and screenshots on failure. Results are in the repo's **Actions** tab ("Pre-publish checks"). It uses no real secrets and pins `ubuntu-24.04` (Playwright does not yet support newer runners). `package-lock.json` must use public registry URLs, not Replit's package-firewall addresses; the gate's first step checks this, and `node scripts/normalize-lockfile.mjs` fixes it after installs. The Replit GitHub connection lacks the `workflow` permission, so changes to `.github/workflows/*` must be committed by a person (GitHub web editor or an authorised push), not pushed by the agent.

**Test sandbox:** `ARCHISIGN_TEST_SANDBOX=1` (honoured only when `NODE_ENV` is development/test) stores files under `ARCHISIGN_TEST_STORAGE_DIR` (default `generated-artifacts/test-sandbox`) instead of Object Storage. It also records outgoing emails to `outbox.jsonl` (recipient and subject only) instead of sending them via Gmail. The gate enables it for its test server, so browser tests never send real email.

### Operations: alerts, scheduled checks and release discipline
**Alerts (`server/services/AlertService.ts`):** office admins get an email through the Gmail connector when the nightly integrity check crashes, finds signed documents missing from storage, or cannot probe storage; when a webhook delivery is dead-lettered after all retries; and when any signer email (invitation, reminder, reply, verification code, signed copy) fails to send. Recipients: `ARCHISIGN_ALERT_EMAILS` (default `help@renosud.com`). At most one email per alert type per `ARCHISIGN_ALERT_MIN_INTERVAL_MINUTES` (default 60); later occurrences are summarised in the next email. Bodies carry envelope ids and reason codes only. Emails are sent only in production (or recorded in the test sandbox); in development they are logged. The rate-limit state is in memory, so a restart can send one extra alert.

**Weekly dependency scan:** `.github/workflows/dependency-audit.yml` runs `npm audit --omit=dev --audit-level=high` every Monday 06:00 UTC (and on demand). On high/critical advisories the run fails and opens or comments on a GitHub issue labelled `dependency-audit`; a clean run closes it. Like `ci.yml`, a person must commit this file on GitHub.

**Monthly backup-restore drill (first working day of each month):**
1. In the development workspace run `npx tsx scripts/backup-restore-drill.ts --fresh` (takes a new backup and drills it), or without `--fresh` to drill the newest backup listed under Settings → Backups, or `--file <backup.json>` for a downloaded production backup.
2. It restores the backup into a throwaway database on the same server, checks row counts for every table in the backup, checks each restored envelope keeps its audit events, checks signed records against the live database, and verifies the embedded hash of a sample of stored signed PDFs (`--sample <n>`, default 5). The throwaway database is dropped unless `--keep`.
3. RESULT must be PASS. Treat FAIL as an incident. WARN "no file in storage" in development is expected for browser-test envelopes (their files live in the test sandbox); in production it is a retention breach.
4. The JSON backup (format 2) contains every envelope including soft-deleted ones, signers, field placements, the audit trail, communication logs, contacts, the webhook ledger, settings and rollback versions. Older format-1 backups (no field placements/audit trail/contacts/webhook ledger) still restore with a WARN. Login sessions, the contact bulk-import dedup ledger and wishlist items are not in it; the production database's own Replit backups cover those.

**Release checklist (every publish):**
1. Change note: what changed and why, in one or two sentences.
2. Risk level: low (copy/UI), medium (behaviour change), high (schema, signing, stamping, partner API, auth).
3. Pre-publish checks GO (`run pre-publish checks`); for high risk also `run pre-deployment audits`.
4. Rollback point: note the checkpoint to restore and take a database snapshot.
5. After publishing: readiness check, then watch deployment logs for 15–30 minutes (longer for high risk) and check for alert emails.

**Quarterly review (January, April, July, October):** update `threat_model.md`; review staff access (`ADMIN_EMAILS`, Google Workspace accounts, partner API keys); rotate secrets (`SESSION_SECRET`, `ARCHISIGN_WEBHOOK_SECRET`, `ARCHISIGN_SIGNED_URL_SECRET`, partner API keys, coordinated with ArchiDoc/Architrak); load-test signing on large PDFs (50+ pages) and long continuation chains (5+ rounds) in development.

### Pre-deployment audit chat commands
The three audit prompts live in `client/src/pages/pre-deployment.tsx` (Settings → Pre-Deployment Checks). When the user types one of these commands in the Agent chat, read the matching constant from that file and execute it as the full instruction (do not paraphrase from memory; the file is the source of truth):

| Chat command | Prompt executed |
|--------------|-----------------|
| `run database audit` | `DATABASE_AUDIT_PROMPT` |
| `run application audit` | `APPLICATION_AUDIT_PROMPT` |
| `run data persistence audit` | `DATA_PERSISTENCE_AUDIT_PROMPT` |
| `run pre-deployment audits` | All three, in that order, then one combined GO / NO-GO summary |
| `update audit prompts` | `REGEN_INSTRUCTION` — rewrite the three prompts (and the card summaries) to match the current code |

Audits are read-only against production; ask before any destructive or schema-changing action.

### Code size rules (permanent)
- Target: no file over 600 lines. Hard limit: 1,000 lines, enforced by the size guard.
- Before a change would take a file past 600 lines, split it first (word-for-word move, with a test), as a separate change.
- New route families go in `server/routes/*.ts`; new UI sections go in their own component files.
- Every agent change must end with the size guard passing; every publish must have a GO from `run pre-publish checks`.
- Limits only go down. Raising one needs the user's written OK and a recorded reason.

### Code size and clean-up (approved 2026-12-12)
Shared discipline with ArchiDoc, Architrak and Ouvro. Baseline on 2026-12-12: 128 application files (`client/src`, `server`, `shared`, no tests), 24,303 lines; 3 files over 1,500 lines; 109 `any`; 15 empty `catch {}`; 13 empty `.catch(() => {})`; 0 type-check errors; all server and browser tests passing. `server/routes.ts` had 1,608 lines and 49 directly registered routes.

**Size guard:** `npx tsx scripts/size-guard.ts` (first step after the lockfile check in the pre-publish gate) fails when:
- `server/index.ts` or `server/routes.ts` gains lines, routes or `app.use` calls
- a file passes 1,000 lines (1,500 until 2026-12-12)
- a file already over 1,000 lines grows (only `envelope-field-editor.tsx`, capped at 1,010)
- the total of `any`, empty `catch {}` or empty `.catch(() => {})` rises

Limits live in `scripts/size-guard.baseline.json`. After cleaning up, run `--update` to lower them; it never raises them. Raising a limit means editing `limits` and adding a `history` entry with `from`, `to` and a written reason. The guard rejects any change that is not recorded in `history`. Never raise a limit to make a change fit without asking the user.

**Splitting large files:**
- Move code word for word, with no behaviour change. Bug fixes go in separate changes.
- Before and after each move, `npx tsx scripts/route-table.ts` must give identical output: the same routes in the same order, with the same middleware around them (the admin guard, API-key check, ID validation).
- The type-check error count must stay the same (0), and the server and browser tests must pass test by test. The 2026-12-12 test-name lists and route table are in `docs/clean-up-baseline/`.
- Each moved area gets a test. Do one area per change and checkpoint, then lower the guard limits.
- Order: settings/wishlist/rollback/backups → soft-delete/restore → field placements and review → envelope admin (create, edit, signers, send, reply) → signer routes part 1 (info, OTP, document) → signer routes part 2 (initial, query, sign, download). Then split `envelope-field-editor.tsx` and `envelope-detail.tsx` into components, then `PdfService.ts`.

**Frozen during clean-up (change only with coordination with ArchiDoc/Architrak):**
- `/api/v1/*` paths, request and response shapes, errors and rate limits
- the signed-PDF-fetch URL format
- the seven webhook events, their payloads, and the `X-Archisign-Signature`/`X-Archisign-Timestamp` v1/v2 signatures
- headers `X-API-KEY`, `X-Batch-Id` and `X-RateLimit-Remaining`
- secrets `ARCHIDOC_API_KEY`, `ARCHITRAK_API_KEY`, `ARCHISIGN_WEBHOOK_SECRET`, `ARCHISIGN_SIGNED_URL_SECRET` and the webhook v2 tenant settings

**User decisions on known issues:**
- Missing actor on "Envelope deleted" audit entries: fix for new entries only. Never back-fill existing audit rows.
- Unknown `/api/v1/*` addresses answering 401 instead of 404: keep as is for now.

### Design preview artifact
- `artifacts/mockup-sandbox/` is the separate **Document view design proposals** artifact, with its own dependencies and managed workflow `artifacts/mockup-sandbox: Component Preview Server`.
- Its preview is `/__mockup/` on local port 23636. Mockups use demo data and are not the production application.
- `docs/design/document-view-review.md` records the design exploration; its checks and limitations describe that review, not current application health.

## Non-obvious layout pointers
- `server/routes.ts` — mounts the admin and signer-token route modules; within the architecture's 1,000-line target since the 2026-12-12 clean-up. Put new route families in `server/routes/*.ts` with injectable `build*Handler` factories, e.g. `resend.ts`, `continuation.ts`
- `server/routes/v1*.ts` — wire-contract endpoints (apiKeyAuth + rateLimit on router)
- `server/services/PdfService.ts` — pdf-lib stamping; **authoritative coordinate system**
- `server/utils/ssrfGuard.ts` — `safeFetch`/`assertSafeUrl` for ALL outbound URL fetches (pinned DNS, redirects disabled)
- `server/replit_integrations/` — generated wrappers (auth, object_storage); don't hand-edit
- `shared/schema.ts` — Drizzle tables + Zod schemas (single source of truth for DB shape)
- `scripts/post-merge.sh` — post-merge reconciliation hook
- `client/src/components/pdf-reader.tsx` — on-demand admin PDF reader; preserve compact document access rather than a permanently dominant viewer. Keep PDF.js library and worker on matching compatibility (`legacy`) builds.

## Database
- Driver: `pg` + Drizzle. Schema push via `npm run db:push` — **no migration files; never create a `migrations/` folder**
- Envelopes soft-delete via `deleted_at`; audit rows may have `envelopeId = null` (system events)
- Signed envelopes are immutable — further signatures go via continuation envelopes (new linked draft, cert pages stripped, non-null parent hash)

## Inter-App Wire Contract
Authoritative spec: `docs/INTER_APP_CONTRACT_v1.0.md` (includes v1.3 contacts channel, v1.4 email-rendering rev). Do not change `/api/v1/*` request/response shapes without a contract rev.
- API keys: `apiKeyAuth` resolves `X-API-KEY` against CSV in `ARCHIDOC_API_KEY` / `ARCHITRAK_API_KEY` → `req.apiKeyAuth = {tenant, keyHash}`
- Rate limits are per-(tenant, family) token buckets; contacts endpoints are archidoc-tenant-only
- All outbound webhooks go through `EventDispatcher.emitEvent` (idempotent ledger). V2 dual-emit defaults on; `ARCHISIGN_WEBHOOK_V2_TENANTS`, when set, overrides this with a legacy allowlist. Otherwise `ARCHISIGN_WEBHOOK_V2_DISABLED_TENANTS` supplies opt-outs.
- Schedulers (`server/jobs/scheduler.ts`): hourly `expirySweep`, daily `integrityCheck` (alerts admins on failure); disable with `ARCHISIGN_DISABLE_SCHEDULERS=1` in tests/CI

## Authentication & Authorization
- **Admin**: Google Workspace OAuth 2.0 via `server/services/GoogleAuthService.ts`; OIDC discovery is lazy (first `/api/login`), memoized 1h
- The `hd` claim is re-checked server-side from the signed ID token — never trust the URL param; `email_verified` required
- Domain rule: session email must end in `@<ARCHISIGN_ALLOWED_EMAIL_DOMAIN>` (default `renosud.com`); `ADMIN_EMAILS` (CSV) further narrows; denial destroys session + audits
- The admin guard protects `/api/*` and `/uploads`; signer-token routes, `/api/v1/*`, and OAuth handshake routes use their own access rules
- `/api/v1/envelopes/:envelopeId/signed-pdf-fetch` is intentionally mounted before the API-key router and uses signed-URL validation instead of an API key
- `E2E_AUTH_BYPASS=1` (development/test only) injects a synthetic authenticated admin and skips the domain check; never enable it for normal use
- Sessions: connect-pg-simple, 7-day TTL, `SESSION_SECRET` required

## Environment Variables & Secrets
| Variable                                | Type   | Required    | Description                                                                 |
|-----------------------------------------|--------|-------------|-----------------------------------------------------------------------------|
| DATABASE_URL                            | secret | Yes         | PostgreSQL connection string; never log its value                          |
| ARCHIDOC_API_KEY                        | secret | For ArchiDoc API | CSV of API keys for ArchiDoc tenant                                    |
| ARCHITRAK_API_KEY                       | secret | No          | CSV of API keys for Architrak tenant                                        |
| ARCHISIGN_WEBHOOK_SECRET                | secret | No          | HMAC secret for v1+v2 webhook payload signing                               |
| ARCHISIGN_WEBHOOK_V2_TENANTS            | env    | No (legacy) | CSV or JSON-map allowlist override; when set, ONLY listed tenants get v2    |
| ARCHISIGN_WEBHOOK_V2_DISABLED_TENANTS   | env    | No          | CSV opt-out list (consulted only when the legacy allowlist is unset)        |
| ARCHISIGN_SIGNED_URL_SECRET             | secret | No          | HMAC secret for /signed-pdf-fetch URLs; falls back to `ARCHISIGN_WEBHOOK_SECRET` |
| ARCHISIGN_RETENTION_REMEDIATION_CONTACT | env    | No          | Email returned in 410 retention_breach + retention_breach event body        |
| ARCHISIGN_DISABLE_SCHEDULERS            | env    | No          | Set to `1` to disable expirySweep + integrityCheck (test/CI)                |
| ARCHISIGN_ALERT_EMAILS                  | env    | No          | CSV of admin alert recipients (default `help@renosud.com`; empty disables)   |
| ARCHISIGN_ALERT_MIN_INTERVAL_MINUTES    | env    | No          | Minimum minutes between alert emails of the same type (default 60)          |
| ARCHISIGN_TEST_SANDBOX                  | env    | No          | Test/CI only: local files + recorded (unsent) emails; ignored in production |
| ARCHISIGN_ALLOWED_EMAIL_DOMAIN          | env    | No          | Email domain admin sign-in is restricted to (default `renosud.com`)         |
| ADMIN_EMAILS                            | env    | No          | CSV allowlist of admin emails (further narrowing on top of the domain rule) |
| SESSION_SECRET                          | secret | Yes         | Express session secret                                                      |
| DEFAULT_OBJECT_STORAGE_BUCKET_ID        | secret | Auto        | Object Storage bucket ID                                                    |
| PRIVATE_OBJECT_DIR                      | secret | Auto        | Object Storage private directory path                                       |
| PUBLIC_OBJECT_SEARCH_PATHS              | secret | Auto        | Object Storage public search paths                                          |
| GOOGLE_OAUTH_CLIENT_ID                  | secret | Yes         | Google Workspace OAuth 2.0 web client ID (Renosud Google Cloud Console)     |
| GOOGLE_OAUTH_CLIENT_SECRET              | secret | Yes         | Google Workspace OAuth 2.0 web client secret; pairs with the client ID above |
| REPLIT_CONNECTORS_HOSTNAME, REPL_IDENTITY, WEB_REPL_RENEWAL | env | Auto | Replit connector plumbing (Gmail, Object Storage) |

## AI-Agent Gotchas
- **Don't edit `package.json`** — use the package manager tool instead.
- **Don't touch `vite.config.ts`, `server/vite.ts`, or `drizzle.config.ts`** unless absolutely necessary; they are wired for the Replit single-port setup.
- **Schema changes ship via `npm run db:push`** — no migration files; do not invent a `migrations/` folder.
- **`PdfService.stampSignedPdf` is the authoritative coordinate system.** Any client-side preview (e.g. `LockedPageView`) must project from the same PDF-point geometry — never re-derive from CSS pixels.
- **All outbound webhooks must go through `EventDispatcher.emitEvent`** — never call HTTP directly; the ledger and v2 dual-emit depend on it.
- **All outbound URL fetches (user-supplied URLs) must go through `server/utils/ssrfGuard.ts`** — never raw `fetch`.
- **`/api/v1/*` must not use admin OAuth middleware.** Router endpoints use API-key auth; the signed-PDF-fetch route is the deliberate signed-URL exception.
- **No PDF/crypto/email logic in route handlers** — services only; routes use `asyncHandler` + `validateId`; DB via `IStorage` (direct `db` only for transactions).
- **Object Storage filename inputs**: validate `..` / `/` rejection on any new endpoint that accepts a filename; layout `<prefix>/uploads/` + `<prefix>/backups/`.
- **Keep boot fast**: port binds before route setup; no awaited network calls (OIDC discovery, googleapis) on the boot path; `GET /health` must stay instant and DB-free.
- Length-guarded `timingSafeEqual` on every HMAC/OTP compare; tokens/OTPs/API keys redacted in logs.
- This is **Archisign**. The companion projects are **ArchiDoc** (document ingest) and **Architrak** (project tracker). Requests about meeting agendas, attendees, plan changes, image-paste editors, etc. belong to those — not here.

## User Preferences
- Communication: terse; no emojis; no tool-name mentions.
- **Do not modify or trim `replit.md` without explicit user approval in the current turn.** If asked to clean it up, propose changes for review first, await confirmation, then apply.
