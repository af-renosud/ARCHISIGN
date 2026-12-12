import type { Express } from "express";
import { createServer, type Server } from "http";
import { storage } from "./storage";
import { pool } from "./db";
import { buildReadinessHandler } from "./routes/readiness";
import { setupAuth, registerAuthRoutes, isAuthenticated } from "./replit_integrations/auth";
import { insertBackupSchema, createApiEnvelopeRequestSchema } from "@shared/schema";
import fs from "fs";
import { streamFileToResponse, fileExists, deleteFile } from "./fileStorage";
import { buildSigningLink } from "./services/SecurityService";
import { asyncHandler } from "./middleware/asyncHandler";
import { buildAdminGuard } from "./middleware/adminGuard";
import { buildV1EnvelopesRouter, buildSignedPdfFetchHandler } from "./routes/v1Envelopes";
import { buildV1ContactsRouter } from "./routes/v1Contacts";
import { buildContactsRouter } from "./routes/contacts";
import { registerSettingsRoutes } from "./routes/settings";
import { registerWishlistRoutes } from "./routes/wishlist";
import { registerEnvelopeDeletionRoutes } from "./routes/envelopeDeletion";
import { registerEnvelopeAdminRoutes } from "./routes/envelopeAdmin";
import { registerSignerAccessRoutes } from "./routes/signerAccess";
import { registerSigningRoutes } from "./routes/signing";
import { registerRollbackVersionRoutes } from "./routes/rollbackVersions";
import { registerBackupRoutes } from "./routes/backups";

export async function registerRoutes(
  httpServer: Server,
  app: Express
): Promise<Server> {
  // Non-public database readiness check (token-gated; /health stays DB-free).
  app.get("/ready", buildReadinessHandler({
    secret: () => process.env.SESSION_SECRET,
    ping: async () => { await pool.query("SELECT 1"); },
  }));

  await setupAuth(app);
  // NOTE: `registerAuthRoutes(app)` is intentionally deferred until *after*
  // the admin guard is mounted below, so /api/auth/user is also subject to
  // the domain + allowlist check. Without that ordering, a non-renosud user
  // with a valid OIDC session could still receive their profile JSON and
  // the frontend would render the admin shell.

  if (process.env.ARCHISIGN_TEST_SANDBOX === "1") {
    const { isTestSandbox } = await import("./testSandbox");
    console.warn(isTestSandbox()
      ? "[SANDBOX] ARCHISIGN_TEST_SANDBOX is enabled — files stay on local disk and emails are recorded, not sent. Test use only."
      : "[SANDBOX] ARCHISIGN_TEST_SANDBOX ignored outside development/test.");
  }

  // E2E auth bypass — gated by env var, refuses to engage in production.
  // When set, every request looks authenticated as a synthetic admin user so
  // Playwright can drive admin-only routes without an OIDC round-trip.
  if (
    process.env.E2E_AUTH_BYPASS === "1" &&
    (process.env.NODE_ENV === "development" || process.env.NODE_ENV === "test")
  ) {
    console.warn(
      "[AUTH] E2E_AUTH_BYPASS is enabled — every request is treated as a synthetic admin user. Do not use in production.",
    );
    const { authStorage } = await import("./replit_integrations/auth/storage");
    let upserted = false;
    const E2E_USER_ID = "e2e-admin";
    const E2E_USER_EMAIL = "e2e@archisign.test";
    app.use(async (req, _res, next) => {
      if (!upserted) {
        try {
          await authStorage.upsertUser({
            id: E2E_USER_ID,
            email: E2E_USER_EMAIL,
            firstName: "E2E",
            lastName: "Admin",
            profileImageUrl: null,
          });
          upserted = true;
        } catch {
          // Best-effort; subsequent requests will retry.
        }
      }
      (req as any).user = {
        claims: {
          sub: E2E_USER_ID,
          email: E2E_USER_EMAIL,
          first_name: "E2E",
          last_name: "Admin",
        },
        access_token: "e2e",
        refresh_token: "e2e",
        expires_at: Math.floor(Date.now() / 1000) + 3600,
      };
      (req as any).isAuthenticated = () => true;
      next();
    });
  }

  // Archisign is a single-organisation app: only verified emails on the
  // configured domain (default renosud.com) may reach the admin API. The
  // optional ADMIN_EMAILS allowlist still applies as a further narrowing
  // filter on top of the domain rule. The guard is implemented in
  // ./middleware/adminGuard so it can be unit-tested in isolation.
  app.use(
    buildAdminGuard({
      isAuthenticated,
      createAuditEvent: (event) => storage.createAuditEvent(event),
    }),
  );

  // Mounted AFTER the admin guard so /api/auth/user is also subject to
  // the domain + allowlist check (see note above).
  registerAuthRoutes(app);

  registerEnvelopeAdminRoutes(app);

  registerSignerAccessRoutes(app);

  registerSigningRoutes(app);

  // /api/v1/* — Inter-App Contract v1.0 routes.
  // The signed-pdf-fetch endpoint is mounted before the API-key-protected
  // router because its URL signature is the auth.
  app.get("/api/v1/envelopes/:envelopeId/signed-pdf-fetch", buildSignedPdfFetchHandler());
  app.use("/api/v1", buildV1EnvelopesRouter());
  app.use("/api/v1", buildV1ContactsRouter());
  app.use("/api/contacts", buildContactsRouter());

  app.use("/uploads", asyncHandler(async (req, res) => {
    const fileName = req.path.replace(/^\/+/, "");
    if (!fileName || fileName.includes("..") || fileName.includes("/")) {
      return res.status(403).json({ message: "Access denied" });
    }
    const streamed = await streamFileToResponse(`/uploads/${fileName}`, res);
    if (!streamed) {
      return res.status(404).json({ message: "File not found" });
    }
  }));

  registerSettingsRoutes(app);

  registerWishlistRoutes(app);

  registerEnvelopeDeletionRoutes(app);

  registerRollbackVersionRoutes(app);

  registerBackupRoutes(app);

  return httpServer;
}
