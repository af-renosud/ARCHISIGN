import { useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { AlertTriangle, Database, Shield, Link2, Copy, Check, ChevronLeft, CheckCircle2, RefreshCw, ListChecks, CalendarClock } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { Link } from "wouter";

const PRE_PUBLISH_COMMAND = "run pre-publish checks";

const DATABASE_AUDIT_PROMPT = `## ARCHISIGN — DATABASE AUDIT (Pre-Deployment)

Run a read-first database audit of Archisign before publishing. Do not modify production data. Ask before any destructive or schema-changing action.

Treat \`shared/schema.ts\` and \`shared/models/auth.ts\` as the source of truth. Enumerate tables, enums, columns, constraints and indexes from those files; do not rely on counts written in this prompt.

### 1. Schema sync (development vs production)
- Compare the Drizzle schema with BOTH the development database and the production database (read-only). Production can lag: it only receives schema changes when the app is published.
- Expected tables include: \`envelopes\`, \`signers\`, \`annotations\`, \`communication_logs\`, \`audit_events\`, \`webhook_deliveries\`, \`settings\`, \`rollback_versions\`, \`backups\`, \`contacts\`, \`contact_bulk_dedup\`, \`wishlist_items\`, \`users\`, \`sessions\`. Report any table in code but missing in a database, or vice versa.
- Expected enums include: \`envelope_status\` (draft, sent, viewed, queried, signed, declined, expired, void), \`annotation_type\` (initial, signature, date, text), \`webhook_delivery_state\`, \`signature_placement_mode\`, \`placement_review_state\`, \`placement_confidence\`, \`rollback_version_status\`, \`contact_source\`, \`contact_category\`, \`wishlist_kind\`, \`wishlist_status\`. Enum values may be added safely; removals or renames are blocking.
- For each table, confirm column type, nullability and default match Drizzle. Pay particular attention to recently added columns: envelope placement-review fields, continuation lineage (\`parent_envelope_id\`, \`parent_document_hash\`, \`continuation_sequence\`, \`document_hash\`), retention fields, signer OTP evidence (\`otp_issued_at\`, \`otp_verified_at\`, \`otp_attempts\`, \`signer_ip_address\`, \`signer_user_agent\`), resend-claim and token-rotation fields, and annotation \`width\`, \`height\`, \`placed\`.

### 2. Foreign keys and delete behaviour
- CASCADE: \`signers\`, \`annotations\`, \`communication_logs\` and envelope-linked \`audit_events\` → \`envelopes\`; \`annotations.signer_id\` → \`signers\`.
- SET NULL: \`envelopes.parent_envelope_id\` (continuation lineage must survive deletion of a parent) and \`webhook_deliveries.envelope_id\` (the delivery ledger must outlive envelopes).
- \`audit_events.envelope_id\` is nullable; null rows are system events (for example unauthorized admin access) and are valid.
- Confirm no API path performs a hard delete of signed envelopes; the normal deletion path is soft-delete via \`deleted_at\`.

### 3. Uniqueness and indexes
- Unique: \`signers.access_token\`, \`webhook_deliveries.event_id\` (idempotency key), \`contacts_archidoc_user_id_unique\`, the partial unique index on local contact email, and \`contact_bulk_dedup_pk\` (tenant, batch_id, archidoc_user_id).
- \`users.email\` must NOT be unique; \`users.id\` (Google subject) is the identity.
- Indexes present: \`envelopes_parent_envelope_id_idx\`, \`IDX_session_expire\`, contacts lower(email)/lower(display_name), \`contact_bulk_dedup_processed_at_idx\`.
- Flag missing indexes on high-volume lookups (\`signers.envelope_id\`, \`annotations.envelope_id\`, \`audit_events.envelope_id\`, \`communication_logs.envelope_id\`, \`webhook_deliveries.envelope_id\`) as WARN with row counts, not as automatic FAIL.

### 4. Data integrity queries (read-only)
- Orphans: signers, annotations, communication logs or envelope-linked audit events whose envelope no longer exists; annotations whose signer belongs to a different envelope.
- Draft or sent envelopes with no \`original_pdf_url\` (cannot be signed).
- Envelopes in \`sent\` / \`viewed\` / \`queried\` with zero placed signature fields where placement mode requires them.
- Signed envelopes missing \`signed_pdf_url\` or \`document_hash\`.
- Continuation envelopes whose \`parent_envelope_id\` is set but \`parent_document_hash\` is null, or whose sequence is inconsistent with the parent chain.
- \`webhook_deliveries\` stuck in \`pending\` for more than one hour, and any \`dead_lettered\` rows (list event, envelope and last error).
- Envelopes with \`retention_breach_at\` set (each needs an incident reference).
- Signers with stale OTP state (\`otp_code\` present but expired) or stale resend claims.

### 5. Schema change safety
- Run \`npm run db:push\` against development only after reviewing its plan. Report any statement that drops or renames a table/column, changes a type, or tightens nullability on populated data.
- There are no migration files; never create a \`migrations/\` folder.
- Never use \`--force\` against production data without explicit approval.

### 6. Connection and secrets
- \`DATABASE_URL\` is set; the app uses \`pg\` + Drizzle (not the Neon HTTP driver).
- Graceful shutdown closes the HTTP server and then the database pool.
- No credentials or connection strings are hard-coded in source or logged.

### Output format
For each check report PASS, WARN (with explanation) or FAIL (with remediation). Include counts for every integrity query. End with **GO** or **NO-GO** and list blocking items.`;

const APPLICATION_AUDIT_PROMPT = `## ARCHISIGN — APPLICATION AUDIT (Pre-Deployment)

Run an application, security and integration audit of Archisign before publishing. Read \`ARCHISIGN_ARCHITECTURE.md\`, \`ARCHITECTURE.md\`, \`docs/INTER_APP_CONTRACT_v1.0.md\` and \`replit.md\` first. Enumerate routes and pages from the code rather than trusting counts in this prompt.

### 1. Build and automated checks
- \`npm run check\` (TypeScript) passes.
- \`npm run build\` succeeds and produces \`dist/index.cjs\` and the client bundle.
- \`./scripts/run-node-tests.sh\` passes (all server Node suites).
- Run the Playwright suites in \`tests/e2e\` against a dedicated development server started with \`E2E_AUTH_BYPASS=1\` and \`ARCHISIGN_DISABLE_SCHEDULERS=1\` (use the system Chromium via \`E2E_CHROMIUM_PATH\`). Never run them against production.
- Note: neither the publish build nor the post-merge script runs TypeScript or Playwright, so this audit is the gate.

### 2. Boot and runtime
- Port binds before route registration; \`GET /health\` responds instantly without touching the database. A 503 "starting up" response is expected only during boot.
- No awaited network calls (OIDC discovery, googleapis) on the boot path.
- SIGTERM/SIGINT trigger a single graceful shutdown with a forced-exit timeout.
- JSON body limits are enforced: 25 MB only where ArchiDoc PDF payloads require it, 5 MB elsewhere, with a structured 413 response.
- Schedulers start once (hourly expiry sweep, daily retention integrity check) and are disabled by \`ARCHISIGN_DISABLE_SCHEDULERS=1\`.
- Admin alerts (\`AlertService\`): integrity-check failures, dead-lettered webhooks and failed signer emails email \`ARCHISIGN_ALERT_EMAILS\` at most once per type per window; bodies contain no personal data.

### 3. Route inventory and structure
- List every route in \`server/routes.ts\`, \`server/routes/*.ts\`, \`server/services/GoogleAuthService.ts\` and \`server/replit_integrations/*\`. Confirm each is reachable and returns correct status codes.
- Admin families: envelopes (list, deleted, detail, patch, create with PDF, soft-delete, restore), annotations (list, create, auto-initials, update, delete), placement review (approve, request), send, resend, reply, continuation (\`/continue\`, \`/lineage\`), certificate PDF, contacts, settings, wishlist, rollback versions, backups.
- Signer families: \`/api/sign/:token/*\` (info, request-otp, verify-otp, document, original-pdf, review-pdf, initial, query, sign, download).
- Partner API \`/api/v1/*\`: envelope create, send, signed-pdf-url, contacts (bulk, update, delete), plus the signed-URL \`signed-pdf-fetch\` route.
- Handlers use \`asyncHandler\` and \`validateId\`; PDF, crypto, email and webhook logic lives in services. Flag new logic added directly to \`server/routes.ts\` (the file is already above its 1,000-line target).

### 4. Authentication and authorization
- Admin sign-in is Google Workspace OAuth: \`GOOGLE_OAUTH_CLIENT_ID\` and \`GOOGLE_OAUTH_CLIENT_SECRET\` set; the production \`/api/auth/google/callback\` URL is registered in Google Cloud Console.
- The \`hd\` claim is re-checked from the signed ID token; \`email_verified\` is required; email must match \`ARCHISIGN_ALLOWED_EMAIL_DOMAIN\` (default renosud.com); \`ADMIN_EMAILS\`, when set, narrows further. Denials destroy the session, return 403 with a code, and write an audit event.
- The admin guard covers \`/api/*\` and \`/uploads\`, except signer-token routes, \`/api/v1/*\` and the OAuth handshake routes.
- \`E2E_AUTH_BYPASS\` cannot activate unless \`NODE_ENV\` is development or test. Confirm it is not set in production.
- \`/api/v1/*\` uses \`X-API-KEY\` (CSV in \`ARCHIDOC_API_KEY\` / \`ARCHITRAK_API_KEY\`) with per-tenant rate limits; contacts endpoints are ArchiDoc-only. \`signed-pdf-fetch\` validates an expiring HMAC signature instead of an API key.
- Sessions: \`connect-pg-simple\` with the \`sessions\` table, 7-day TTL, \`SESSION_SECRET\` required.

### 5. Signer security
- Access tokens and OTPs come from \`SecurityService\` (cryptographic randomness); OTPs are stored hashed, expire after 10 minutes, are cleared after verification, and lock after the maximum number of failed attempts.
- Every comparison of secrets (OTP, HMAC, API key) is length-guarded and timing-safe.
- Document, initial, query and sign endpoints require OTP verification; signing is atomic (cannot double-sign) and rejected for already-signed, expired, void or declined envelopes.
- Token rotation on resend invalidates the previous link.

### 6. Outbound requests and webhooks
- Every user-supplied URL fetch goes through \`server/utils/ssrfGuard.ts\` (pinned DNS, private ranges blocked, redirects disabled); the custom DNS lookup must honour \`{ all: true }\`.
- All webhooks go through \`EventDispatcher.emitEvent\`: idempotent ledger in \`webhook_deliveries\`, HMAC signature, 5 attempts with backoff, 10-second timeout, dead-letter on exhaustion, v2 dual-emit controlled by \`ARCHISIGN_WEBHOOK_V2_TENANTS\` / \`ARCHISIGN_WEBHOOK_V2_DISABLED_TENANTS\`.
- Webhook failure never rolls back or blocks the primary action.
- Events emitted match the contract (sent, queried, signed with signed-PDF fetch URL and identity verification, expired, retention breach, and any others defined in the contract).

### 7. Email (Gmail connector)
- Sending uses the Replit Gmail connector; profile lookup may lack scope, so office notifications must not depend on it.
- Send fails safe: if no invitation is delivered the envelope stays draft; partial failures are recorded.
- Resend and reminder delivery use ownership claims so a signer who completes signing during a resend is not emailed again.
- Email copy comes from the \`settings\` table with code defaults.

### 8. PDF processing and field placement
- \`PdfService.stampSignedPdf\` is the authoritative coordinate system; client previews project from the same PDF-point geometry.
- Envelopes cannot be created or sent without a PDF.
- The field editor saves against fresh server annotations and never updates deleted annotation ids (regression: production 404 "Annotation not found").
- Placement-review rules for ArchiDoc envelopes: any field change invalidates approval atomically; send is blocked until approved.
- The client PDF reader uses the PDF.js compatibility (legacy) build for both library and worker.
- Certificates are only available once all signers have signed and are bound to the signed document hash.

### 9. Continuations
- Signed envelopes are immutable. "Send for further signature" creates a new linked draft with certificate pages stripped and a non-null parent document hash. Partner-created envelopes cannot be continued.
- Lineage view and certificates cite the correct parent chain across multiple rounds.

### 10. Privacy and logging
- Tokens, OTPs, API keys, secrets and authorization headers are redacted in logs.
- Check whether API response logging writes personal data (contact names, emails, phone numbers, signer details) to production logs. Report it as WARN with the affected routes.
- No secrets are hard-coded in source.

### 11. Frontend
- Every route in \`client/src/App.tsx\` loads: dashboard, new envelope, envelope detail, field editor, contacts, settings, wishlist, pre-deployment, rollback ledger, data recovery, signer verify and signer document, plus not-found.
- Sidebar links match registered routes; interactive elements carry \`data-testid\`.
- Run \`npm audit --omit=dev\` and report high/critical advisories.

### Output format
For each check report PASS, WARN (with explanation) or FAIL (with remediation). End with **GO** or **NO-GO** and list blocking items.`;

const DATA_PERSISTENCE_AUDIT_PROMPT = `## ARCHISIGN — DATA PERSISTENCE AUDIT (Pre-Deployment)

Run a data persistence and recovery audit of Archisign before publishing. Use development data for write tests; use read-only queries against production.

### 1. Envelope lifecycle
- Statuses: draft → sent → viewed → queried ↔ sent → signed; also declined, expired and void. Confirm each transition is persisted with \`updated_at\` refreshed and an audit event written.
- Creation (admin upload or partner API) stores the PDF in Object Storage, records \`total_pages\`, signers and an "Envelope created" / "Envelope created via API" audit event in one transaction. If the transaction fails after upload, the uploaded object is cleaned up.
- Sending persists \`gmail_thread_id\`; replies and completion emails reuse it.
- When the last signer signs: \`signed_pdf_url\` and \`document_hash\` are set, completion emails are sent, and the \`envelope.signed\` webhook is recorded in \`webhook_deliveries\`.
- Expiry sweep moves past-due envelopes to \`expired\` once and emits exactly one webhook per envelope.

### 2. Signer lifecycle and evidence
- OTP request stores a hash, \`otp_issued_at\`, expiry and reset attempts; verification sets \`otp_verified\`, \`otp_verified_at\`, clears the code, and records IP address and user agent.
- \`last_viewed_at\`, initials per page and the final signature are stored; signing is atomic.
- These evidence fields feed the certificate and the \`envelope.signed\` webhook. Report signed signers missing them (legacy rows will show the documented sentinel).

### 3. Field placement persistence
- Annotations store normalized 0–1 position plus width, height and \`placed\`. Saving fields must round-trip exactly: place → save → reload shows the same fields with server ids.
- Test in the field editor: save, remove a field, save again, press Undo, add a field, save. No 404 and no lost fields.
- Placement revision increments on every field change; approval records reviewer, time and approved revision.

### 4. Continuations and lineage
- A continuation copies the signed document (certificate pages removed) into a new draft with \`parent_envelope_id\`, \`parent_document_hash\` and \`continuation_sequence\`.
- Deleting a parent sets the child link to null rather than deleting the child.
- Lineage and certificates remain correct for three or more rounds.

### 5. Contacts
- Local contacts are unique by email (case-insensitive); ArchiDoc contacts are unique by \`archidoc_user_id\`.
- Bulk sync is idempotent per (tenant, batch, user) via \`contact_bulk_dedup\`; replays do not create duplicates.
- Archiving keeps history; \`last_used_at\` updates when a contact is used.

### 6. Webhook ledger
- Every emitted event has one row keyed by \`event_id\`; retries update attempts, status code and last error; final state is \`succeeded\` or \`dead_lettered\`.
- Report counts by state and list any dead-lettered deliveries in production.

### 7. File storage (Replit Object Storage)
- Original PDFs, signed PDFs and JSON backups live in Object Storage under the configured private directory (\`<prefix>/uploads/\`, \`<prefix>/backups/\`), not on the local filesystem.
- For a production sample, confirm every \`original_pdf_url\` and \`signed_pdf_url\` resolves to an existing object.
- The daily retention integrity check flags unrecoverable signed PDFs (\`retention_breach_at\`) and emits one webhook; report any flagged envelopes.
- Filename inputs reject \`..\` and \`/\`; large PDFs are streamed, not buffered.

### 8. Soft delete, backup and recovery
- Soft-delete sets \`deleted_at\` only; restore clears it; child records are untouched.
- JSON backup (\`POST /api/backups\`) exports envelopes with signers, settings and rollback versions to Object Storage; download returns the same content; delete removes the record and the object.
- Replit checkpoints cover code and the development database; confirm the production database has its own backup/restore path.
- Run \`npx tsx scripts/backup-restore-drill.ts --fresh\` (development) and report its RESULT; report the age of the newest production backup and whether its file still exists in Object Storage.
- Rollback ledger entries support create, edit (label, note, status active/superseded) and delete.

### 9. Settings
- Expected keys include: \`firm_name\`, \`email_registration_line\`, \`email_footer_text\`, \`email_invitation_body\`, \`email_otp_body\`, \`email_completion_body\`, \`email_invitation_subject_prefix\`, \`default_signature_placement_mode\`. Code defaults exist for each.
- Settings are read fresh on each use; bulk save upserts by primary key.

### 10. Audit trail
- Audit events exist for: creation, send (and send failure), resend to pending/selected signers, OTP requested and verified, page initialed, clarification requested, reply sent, document signed, placement approved/invalidated, continuation created, deletion/restore, and unauthorized admin access (null envelope).
- Every envelope has at least a creation event. Events are returned newest first.
- Audit metadata does not contain OTPs, tokens or full message bodies beyond what is intentionally recorded.

### 11. Authentication persistence
- \`users\` is upserted on each Google sign-in, keyed by Google subject; duplicate emails from the old Replit Auth migration are expected.
- \`sessions\` stores sessions with a 7-day TTL; expired sessions are pruned.

### Output format
For each check report PASS, WARN (with explanation) or FAIL (with remediation), with record counts where relevant. End with **GO** or **NO-GO** and list blocking items.`;

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const { toast } = useToast();

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      toast({ title: "Copied", description: `${label} copied to clipboard` });
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast({ title: "Copy failed", description: "Please try again", variant: "destructive" });
    }
  };

  return (
    <Button
      variant="outline"
      onClick={handleCopy}
      data-testid={`button-copy-${label.toLowerCase().replace(/\s/g, '-')}`}
    >
      {copied ? <Check className="h-4 w-4 mr-2" /> : <Copy className="h-4 w-4 mr-2" />}
      {copied ? "Copied" : "Copy Prompt"}
    </Button>
  );
}

const REGEN_INSTRUCTION = `## ARCHISIGN — Update Pre-Deployment Audit Prompts

Analyse the current state of the Archisign application: database schema (shared/schema.ts, shared/models/auth.ts), routes (server/routes.ts, server/routes/*.ts, server/services/GoogleAuthService.ts), services and storage layer (server/services/*, server/storage.ts), integrations (Gmail connector, Replit Object Storage, webhooks, /api/v1 partner API), frontend pages (client/src/App.tsx), and replit.md.

Regenerate all three pre-deployment audit prompts (DATABASE_AUDIT_PROMPT, APPLICATION_AUDIT_PROMPT, DATA_PERSISTENCE_AUDIT_PROMPT) in client/src/pages/pre-deployment.tsx so they match any tables, columns, enums, endpoints, integrations or workflows added, changed or removed since they were last written. Update the short card summaries on the same page to match.

Avoid hard-coded counts that go stale; tell the auditor to enumerate details from the code. Keep the chat command table in replit.md ("Pre-deployment audit chat commands") in sync if prompt names change.

Shortcut: type "update audit prompts" in the Agent chat.`;

export default function PreDeployment() {
  const [regenCopied, setRegenCopied] = useState(false);
  const { toast } = useToast();

  const handleRegenCopy = async () => {
    try {
      await navigator.clipboard.writeText(REGEN_INSTRUCTION);
      setRegenCopied(true);
      toast({ title: "Copied", description: "Regeneration instruction copied to clipboard" });
      setTimeout(() => setRegenCopied(false), 2000);
    } catch {
      toast({ title: "Copy failed", description: "Please try again", variant: "destructive" });
    }
  };

  return (
    <div className="h-full overflow-y-auto">
      <div className="max-w-4xl mx-auto p-6 space-y-6">
        <div className="flex items-center gap-3 mb-2">
          <Link href="/settings" data-testid="link-back-settings">
            <Button variant="ghost" size="sm">
              <ChevronLeft className="h-4 w-4 mr-1" />
              Back to Settings
            </Button>
          </Link>
        </div>

        <div className="flex items-center gap-3">
          <div className="p-2 rounded-md bg-primary/10">
            <Shield className="h-6 w-6 text-primary" />
          </div>
          <div>
            <h1 className="text-2xl font-bold" data-testid="text-page-title">Pre-Deployment Checks</h1>
            <p className="text-sm text-muted-foreground">Audits obligatoires avant chaque deployment</p>
          </div>
        </div>

        <Card className="border-2 border-destructive/50 bg-destructive/5">
          <CardContent className="p-4">
            <div className="flex items-start gap-3">
              <AlertTriangle className="h-5 w-5 text-destructive mt-0.5 shrink-0" />
              <div className="space-y-2">
                <h3 className="font-semibold text-destructive" data-testid="text-critical-warning">Avertissement critique - Protection des donn&eacute;es</h3>
                <div className="text-sm space-y-1">
                  <p><strong>JAMAIS</strong> ex&eacute;cuter <code className="px-1.5 py-0.5 rounded bg-muted text-xs font-mono">npm run db:push --force</code> sur la production</p>
                  <p><strong>JAMAIS</strong> ex&eacute;cuter <code className="px-1.5 py-0.5 rounded bg-muted text-xs font-mono">drizzle-kit push --force</code> directement</p>
                  <p><strong>TOUJOURS</strong> cr&eacute;er un snapshot DB dans le panneau Replit avant d&eacute;ploiement</p>
                  <p className="text-destructive font-medium">Ces commandes <strong>PEUVENT SUPPRIMER DES DONN&Eacute;ES</strong> si le sch&eacute;ma a chang&eacute;</p>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card className="bg-blue-50 dark:bg-blue-950/30 border-blue-200 dark:border-blue-800">
          <CardContent className="p-4">
            <p className="text-sm">
              <strong>Workflow:</strong> Copiez chaque prompt dans le chat Replit Agent avant d&eacute;ploiement. Les <strong>trois audits</strong> doivent passer (GO) avant de cliquer sur &quot;Publish&quot;.
            </p>
            <p className="text-sm mt-2" data-testid="text-chat-commands">
              <strong>Raccourcis chat Agent:</strong>{" "}
              <code className="px-1 rounded bg-muted text-xs font-mono">{PRE_PUBLISH_COMMAND}</code> (gate automatis&eacute;),{" "}
              <code className="px-1 rounded bg-muted text-xs font-mono">run database audit</code>,{" "}
              <code className="px-1 rounded bg-muted text-xs font-mono">run application audit</code>,{" "}
              <code className="px-1 rounded bg-muted text-xs font-mono">run data persistence audit</code>,{" "}
              <code className="px-1 rounded bg-muted text-xs font-mono">run pre-deployment audits</code> (les trois),{" "}
              <code className="px-1 rounded bg-muted text-xs font-mono">update audit prompts</code>
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-4">
            <div className="flex items-center justify-between gap-4 flex-wrap">
              <div className="flex items-center gap-3">
                <RefreshCw className="h-5 w-5 text-muted-foreground" />
                <div>
                  <h3 className="font-semibold text-sm">Mettre &agrave; jour les Prompts d&apos;Audit</h3>
                  <p className="text-xs text-muted-foreground">Demander &agrave; l&apos;Agent IA de r&eacute;g&eacute;n&eacute;rer les prompts selon l&apos;&eacute;tat actuel de l&apos;application</p>
                </div>
              </div>
              <Button
                variant="outline"
                onClick={handleRegenCopy}
                data-testid="button-copy-regen-instruction"
              >
                {regenCopied ? <Check className="h-4 w-4 mr-2" /> : <Copy className="h-4 w-4 mr-2" />}
                {regenCopied ? "Copied" : "Copy Instruction"}
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card className="border-primary/40">
          <CardContent className="p-5 space-y-4">
            <div className="flex items-center justify-between gap-4 flex-wrap">
              <div className="flex items-center gap-3">
                <div className="p-1.5 rounded bg-primary/10">
                  <ListChecks className="h-5 w-5 text-primary" />
                </div>
                <div>
                  <h3 className="font-bold" data-testid="text-pre-publish-gate">0. Pre-Publish Gate (automatis&eacute;)</h3>
                  <p className="text-xs text-muted-foreground uppercase tracking-wide">Tests &amp; scans avant chaque publication</p>
                </div>
              </div>
              <CopyButton text={PRE_PUBLISH_COMMAND} label="Pre-Publish Gate" />
            </div>
            <div className="bg-muted/50 rounded-md p-3 space-y-2">
              <p className="text-sm text-muted-foreground font-mono">
                Ex&eacute;cute dans l&apos;ordre: TypeScript, lint (promesses non g&eacute;r&eacute;es, r&egrave;gles React, donn&eacute;es personnelles dans les logs), aper&ccedil;u des changements de base de donn&eacute;es (NO-GO si suppression ou changement de type non confirm&eacute;), build de production, tests serveur, tests navigateur complets (serveur de test d&eacute;di&eacute;, jamais la production), puis scans d&eacute;pendances, s&eacute;curit&eacute; du code et donn&eacute;es personnelles.
              </p>
              <p className="text-sm text-muted-foreground font-mono">
                S&apos;arr&ecirc;te au premier &eacute;chec et donne un verdict GO / NO-GO. Script: <code className="px-1 rounded bg-muted text-xs">./scripts/pre-publish-check.sh</code>
              </p>
              <p className="text-sm text-muted-foreground font-mono">
                Apr&egrave;s publication: v&eacute;rifier que l&apos;application et sa base r&eacute;pondent (<code className="px-1 rounded bg-muted text-xs">npx tsx scripts/check-readiness.ts &lt;URL publi&eacute;e&gt;</code>) puis contr&ocirc;ler les logs de production.
              </p>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-5 space-y-4">
            <div className="flex items-center justify-between gap-4 flex-wrap">
              <div className="flex items-center gap-3">
                <div className="p-1.5 rounded bg-primary/10">
                  <Database className="h-5 w-5 text-primary" />
                </div>
                <div>
                  <h3 className="font-bold" data-testid="text-audit-database">1. Database Audit</h3>
                  <p className="text-xs text-muted-foreground uppercase tracking-wide">V&eacute;rification base de donn&eacute;es &amp; migrations</p>
                </div>
              </div>
              <CopyButton text={DATABASE_AUDIT_PROMPT} label="Database Audit" />
            </div>
            <div className="bg-muted/50 rounded-md p-3">
              <p className="text-sm text-muted-foreground font-mono">
                V&eacute;rifie: Sch&eacute;ma dev vs prod, Enums, Cl&eacute;s &eacute;trang&egrave;res, Index &amp; unicit&eacute;, Donn&eacute;es orphelines, Webhooks bloqu&eacute;s, Changements destructifs...
              </p>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-5 space-y-4">
            <div className="flex items-center justify-between gap-4 flex-wrap">
              <div className="flex items-center gap-3">
                <div className="p-1.5 rounded bg-green-500/10">
                  <Shield className="h-5 w-5 text-green-600 dark:text-green-400" />
                </div>
                <div>
                  <h3 className="font-bold" data-testid="text-audit-application">2. Application Audit</h3>
                  <p className="text-xs text-muted-foreground uppercase tracking-wide">V&eacute;rification code, s&eacute;curit&eacute; &amp; build</p>
                </div>
              </div>
              <CopyButton text={APPLICATION_AUDIT_PROMPT} label="Application Audit" />
            </div>
            <div className="bg-muted/50 rounded-md p-3">
              <p className="text-sm text-muted-foreground font-mono">
                V&eacute;rifie: Build &amp; tests, D&eacute;marrage, Routes, Authentification Google, S&eacute;curit&eacute; signataires, SSRF &amp; webhooks, Gmail, PDF &amp; champs, Continuations, Donn&eacute;es personnelles dans les logs...
              </p>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-5 space-y-4">
            <div className="flex items-center justify-between gap-4 flex-wrap">
              <div className="flex items-center gap-3">
                <div className="p-1.5 rounded bg-orange-500/10">
                  <Link2 className="h-5 w-5 text-orange-600 dark:text-orange-400" />
                </div>
                <div>
                  <h3 className="font-bold" data-testid="text-audit-persistence">3. Data Persistence Audit</h3>
                  <p className="text-xs text-muted-foreground uppercase tracking-wide">V&eacute;rification sauvegarde des donn&eacute;es</p>
                </div>
              </div>
              <CopyButton text={DATA_PERSISTENCE_AUDIT_PROMPT} label="Data Persistence Audit" />
            </div>
            <div className="bg-muted/50 rounded-md p-3">
              <p className="text-sm text-muted-foreground font-mono">
                V&eacute;rifie: Cycle de vie enveloppes &amp; signataires, Sauvegarde des champs, Continuations, Contacts, Registre webhooks, Object Storage, Sauvegardes &amp; restauration, Piste d&apos;audit...
              </p>
            </div>
          </CardContent>
        </Card>

        <Card className="bg-green-50 dark:bg-green-950/20 border-green-200 dark:border-green-800">
          <CardContent className="p-5">
            <div className="flex items-start gap-3">
              <CheckCircle2 className="h-5 w-5 text-green-600 dark:text-green-400 mt-0.5 shrink-0" />
              <div className="space-y-2">
                <h3 className="font-semibold" data-testid="text-deployment-criteria">Crit&egrave;res de d&eacute;ploiement</h3>
                <ul className="text-sm space-y-1.5">
                  <li>Le <strong>Pre-Publish Gate</strong> doit afficher &quot;GO&quot; (aucun test en &eacute;chec, aucune faille critique ou haute)</li>
                  <li>Les <strong>trois audits</strong> doivent afficher &quot;GO&quot; ou &quot;READY FOR DEPLOYMENT&quot;</li>
                  <li>Aucun <strong>CRITICAL BLOCKER</strong> ou <strong>SILENT DATA LOSS</strong> ne doit &ecirc;tre pr&eacute;sent</li>
                  <li><strong>DATA PROTECTION</strong>: Backup r&eacute;cent (&lt;24h), soft-delete fonctionnel, endpoints recovery OK</li>
                  <li>Les <strong>WARN</strong> sont acceptables mais doivent &ecirc;tre document&eacute;s</li>
                </ul>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-5">
            <div className="flex items-start gap-3">
              <CalendarClock className="h-5 w-5 text-primary mt-0.5 shrink-0" />
              <div className="space-y-3 text-sm">
                <h3 className="font-semibold" data-testid="text-release-checklist">Checklist de publication &amp; contr&ocirc;les r&eacute;currents</h3>
                <div>
                  <p className="font-medium">&Agrave; chaque publication</p>
                  <ol className="list-decimal pl-5 space-y-1" data-testid="list-release-checklist">
                    <li>Note de changement : ce qui change et pourquoi</li>
                    <li>Niveau de risque : faible (texte/UI), moyen (comportement), &eacute;lev&eacute; (sch&eacute;ma, signature, tampon PDF, API partenaires, authentification)</li>
                    <li>Pre-Publish Gate GO ; risque &eacute;lev&eacute; : les trois audits en plus</li>
                    <li>Point de retour : noter le checkpoint et prendre un snapshot de la base</li>
                    <li>Apr&egrave;s publication : contr&ocirc;le de disponibilit&eacute;, puis surveiller les logs 15&ndash;30 minutes et les e-mails d&apos;alerte</li>
                  </ol>
                </div>
                <div>
                  <p className="font-medium">Automatique</p>
                  <ul className="list-disc pl-5 space-y-1">
                    <li>Alertes e-mail aux administrateurs (max. une par type et par heure) : &eacute;chec du contr&ocirc;le d&apos;int&eacute;grit&eacute; nocturne, webhooks abandonn&eacute;s apr&egrave;s toutes les tentatives, e-mails signataires non envoy&eacute;s</li>
                    <li>Analyse hebdomadaire des d&eacute;pendances sur GitHub (lundi) : ouvre un ticket <code className="px-1 rounded bg-muted text-xs font-mono">dependency-audit</code> en cas de faille haute ou critique</li>
                  </ul>
                </div>
                <div>
                  <p className="font-medium">Chaque mois</p>
                  <p>
                    Exercice de restauration : <code className="px-1 rounded bg-muted text-xs font-mono">npx tsx scripts/backup-restore-drill.ts --fresh</code>{" "}
                    restaure la derni&egrave;re sauvegarde dans une base jetable et v&eacute;rifie les comptes et les empreintes des documents sign&eacute;s. R&eacute;sultat attendu : PASS.
                  </p>
                </div>
                <div>
                  <p className="font-medium">Chaque trimestre</p>
                  <ul className="list-disc pl-5 space-y-1" data-testid="list-quarterly-review">
                    <li>Mettre &agrave; jour le mod&egrave;le de menaces</li>
                    <li>Revoir les acc&egrave;s du personnel et des partenaires</li>
                    <li>Renouveler les secrets (session, webhooks, URL sign&eacute;es, cl&eacute;s API partenaires)</li>
                    <li>Test de charge : gros PDF et longues cha&icirc;nes de continuation</li>
                  </ul>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
