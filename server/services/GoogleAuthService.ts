import * as client from "openid-client";
import {
  Strategy,
  type AuthenticateOptions,
  type StrategyOptions,
  type VerifyFunction,
} from "openid-client/passport";
import passport from "passport";
import session from "express-session";
import type { Express, Request, RequestHandler } from "express";
import memoize from "memoizee";
import connectPg from "connect-pg-simple";

import { authStorage } from "../replit_integrations/auth/storage";
import { storage } from "../storage";

const GOOGLE_ISSUER = new URL("https://accounts.google.com");
const STRATEGY_PREFIX = "google";

function requiredEnv(name: string): string {
  const v = process.env[name];
  if (!v) {
    throw new Error(`Missing required env var: ${name}`);
  }
  return v;
}

function allowedDomain(): string {
  return (process.env.ARCHISIGN_ALLOWED_EMAIL_DOMAIN ?? "renosud.com")
    .trim()
    .toLowerCase()
    .replace(/^@/, "");
}

const getGoogleConfig = memoize(
  async () => {
    return await client.discovery(
      GOOGLE_ISSUER,
      requiredEnv("GOOGLE_OAUTH_CLIENT_ID"),
      requiredEnv("GOOGLE_OAUTH_CLIENT_SECRET"),
    );
  },
  { maxAge: 3600 * 1000 },
);

export function getSession() {
  const sessionTtl = 7 * 24 * 60 * 60 * 1000; // 1 week
  const pgStore = connectPg(session);
  const sessionStore = new pgStore({
    conString: process.env.DATABASE_URL,
    createTableIfMissing: false,
    ttl: sessionTtl,
    tableName: "sessions",
  });
  return session({
    secret: process.env.SESSION_SECRET!,
    store: sessionStore,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      maxAge: sessionTtl,
    },
  });
}

export interface ProjectedClaims {
  sub: string;
  email: string | null;
  email_verified: boolean;
  first_name: string | null;
  last_name: string | null;
  profile_image_url: string | null;
  hd: string | null;
  exp: number | undefined;
}

function projectClaims(raw: Record<string, unknown>): ProjectedClaims {
  return {
    sub: String(raw.sub),
    email: typeof raw.email === "string" ? raw.email : null,
    email_verified: raw.email_verified === true,
    first_name: typeof raw.given_name === "string" ? raw.given_name : null,
    last_name: typeof raw.family_name === "string" ? raw.family_name : null,
    profile_image_url: typeof raw.picture === "string" ? raw.picture : null,
    hd: typeof raw.hd === "string" ? raw.hd : null,
    exp: typeof raw.exp === "number" ? raw.exp : undefined,
  };
}

/**
 * Server-side verification that the Google identity belongs to the configured
 * Workspace domain. The `hd` ID-token claim is the authoritative signal —
 * it is set by Google only for Workspace accounts and is signed as part of
 * the ID token, so it can't be forged or injected via the auth URL. Personal
 * Gmail accounts never carry `hd`, so requiring it (and not falling back to
 * email-suffix matching) is what blocks an attacker who registers a
 * `renosud.com` lookalike at a free webmail provider. The email-domain
 * suffix is still required as an extra sanity check.
 *
 * Exported for unit testing.
 */
export function isDomainAuthorised(
  claims: ProjectedClaims,
  domain: string,
): boolean {
  if (!claims.email_verified) return false;
  if (!claims.hd || claims.hd.toLowerCase() !== domain) return false;
  const emailDomain = (claims.email ?? "").toLowerCase().split("@")[1] ?? "";
  if (emailDomain !== domain) return false;
  return true;
}

/**
 * Subclass that injects Google's `hd` parameter on the authorization request
 * so the account chooser is restricted to the Workspace domain. The `hd`
 * claim returned in the ID token is still re-verified server-side — the URL
 * parameter alone is not a security boundary.
 */
class GoogleHostedDomainStrategy extends Strategy {
  private readonly hd: string;

  constructor(options: StrategyOptions, verify: VerifyFunction, hd: string) {
    super(options, verify);
    this.hd = hd;
  }

  authorizationRequestParams<TOptions extends AuthenticateOptions>(
    req: Request,
    options: TOptions,
  ): URLSearchParams | Record<string, string> | undefined {
    const base = super.authorizationRequestParams(req, options);
    if (base instanceof URLSearchParams) {
      base.set("hd", this.hd);
      return base;
    }
    return { ...((base as Record<string, string>) ?? {}), hd: this.hd };
  }
}

function callbackUrl(hostname: string): string {
  return `https://${hostname}/api/auth/google/callback`;
}

export type AuthFailureReason =
  | "email_unverified"
  | "hd_mismatch"
  | "email_domain_mismatch"
  | "missing_claims"
  | "oauth_error";

export interface SignInRejectionInfo {
  email?: string | null;
  hd?: string | null;
}

export interface RejectionAuditSink {
  createAuditEvent: (event: {
    envelopeId: number | null;
    eventType: string;
    actorEmail: string;
    ipAddress: string | null;
    metadata: string;
  }) => Promise<unknown>;
}

/**
 * Write an `audit_events` row for a rejected Google sign-in. Mirrors the
 * shape the admin guard uses for unauthorised admin access attempts so the
 * security audit log has a single, consistent format for "someone tried to
 * get in and was refused". Never throws — best-effort logging must not
 * affect the user-facing redirect.
 */
export function buildRecordSignInRejection(sink: RejectionAuditSink) {
  return async function recordSignInRejection(
    req: Request,
    reason: AuthFailureReason,
    info: SignInRejectionInfo | null,
  ): Promise<void> {
    try {
      await sink.createAuditEvent({
        envelopeId: null,
        eventType: "Unauthorized admin sign-in attempt",
        actorEmail: info?.email || "unknown",
        ipAddress: req.ip || null,
        metadata: JSON.stringify({
          path: req.path,
          method: req.method,
          reason,
          hd: info?.hd ?? null,
          provider: "google",
        }),
      });
    } catch (err) {
      console.warn(
        `[AUTH] Failed to write audit event for rejected sign-in (${reason}): ${err}`,
      );
    }
  };
}

async function defaultUpsertUser(claims: ProjectedClaims): Promise<void> {
  await authStorage.upsertUser({
    id: claims.sub,
    email: claims.email,
    firstName: claims.first_name,
    lastName: claims.last_name,
    profileImageUrl: claims.profile_image_url,
  });
}

/**
 * Build the passport verify callback that enforces Workspace-domain `hd`
 * verification, upserts the user, and surfaces a structured failure reason
 * to the callback handler. Exported so integration tests can drive it
 * without standing up a real Google OIDC client.
 */
export function buildGoogleVerify(
  domain: string,
  upsertUser: (c: ProjectedClaims) => Promise<void> = defaultUpsertUser,
): VerifyFunction {
  return async (tokens, verified) => {
    try {
      const raw = (tokens as client.TokenEndpointResponse &
        client.TokenEndpointResponseHelpers).claims();
      if (!raw) {
        return verified(null, false, {
          message: "missing_claims",
          email: null,
          hd: null,
        } as any);
      }
      const projected = projectClaims(raw as Record<string, unknown>);

      if (!isDomainAuthorised(projected, domain)) {
        const reason: AuthFailureReason = !projected.email_verified
          ? "email_unverified"
          : !projected.hd || projected.hd.toLowerCase() !== domain
            ? "hd_mismatch"
            : "email_domain_mismatch";
        console.warn(
          `[AUTH] Google sign-in rejected (reason=${reason})`,
        );
        return verified(null, false, {
          message: reason,
          email: projected.email,
          hd: projected.hd,
        } as any);
      }

      await upsertUser(projected);
      const user = {
        claims: projected,
        access_token: (tokens as any).access_token,
        refresh_token: (tokens as any).refresh_token,
        expires_at: projected.exp,
      };
      verified(null, user);
    } catch (err) {
      verified(err as Error);
    }
  };
}

export interface GoogleCallbackHandlerOpts {
  passportInstance: passport.Authenticator;
  resolveStrategyName: (req: Request) => string | Promise<string>;
  recordRejection: (
    req: Request,
    reason: AuthFailureReason,
    info: SignInRejectionInfo | null,
  ) => Promise<void>;
}

/**
 * Build the `/api/auth/google/callback` handler. Centralises the
 * authenticate → audit-on-fail → login → redirect flow so it can be
 * exercised by integration tests without a live Google round-trip.
 */
export function buildGoogleCallbackHandler(
  opts: GoogleCallbackHandlerOpts,
): RequestHandler {
  return async (req, res, next) => {
    let name: string;
    try {
      name = await opts.resolveStrategyName(req);
    } catch (err: any) {
      void opts.recordRejection(req, "oauth_error", null);
      console.warn(`[AUTH] Failed to resolve Google strategy: ${err?.message || err}`);
      return res.redirect("/login?error=auth_failed");
    }
    opts.passportInstance.authenticate(
      name,
      (
        err: Error | null,
        user: Express.User | false,
        info: { message?: string; email?: string | null; hd?: string | null } | null,
      ) => {
        if (err) {
          void opts.recordRejection(req, "oauth_error", {
            email: info?.email ?? null,
            hd: info?.hd ?? null,
          });
          console.warn(`[AUTH] Google callback error: ${err.message}`);
          return res.redirect("/login?error=auth_failed");
        }
        if (!user) {
          const reason = (info?.message as AuthFailureReason) ?? "oauth_error";
          void opts.recordRejection(req, reason, info);
          return res.redirect("/login?error=auth_failed");
        }
        req.logIn(user, (loginErr) => {
          if (loginErr) {
            void opts.recordRejection(req, "oauth_error", {
              email: (user as any)?.claims?.email ?? null,
              hd: (user as any)?.claims?.hd ?? null,
            });
            console.warn(`[AUTH] req.logIn failed: ${loginErr.message}`);
            return res.redirect("/login?error=auth_failed");
          }
          res.redirect("/");
        });
      },
    )(req, res, next);
  };
}

export async function setupAuth(app: Express): Promise<void> {
  app.set("trust proxy", 1);
  app.use(getSession());
  app.use(passport.initialize());
  app.use(passport.session());

  const domain = allowedDomain();

  const verify = buildGoogleVerify(domain);
  const recordSignInRejection = buildRecordSignInRejection(storage);

  // Per-hostname strategy registration so a single OAuth client serves both
  // the Replit dev domain and the production .replit.app domain, provided
  // both redirect URIs are listed in Google Cloud Console.
  //
  // Cold-start note: Google OIDC discovery is a network round-trip, so it is
  // deliberately NOT awaited at boot. It runs lazily on the first /api/login
  // or /api/auth/google/callback request (memoized for 1h thereafter), which
  // keeps the port-bind path free of external network dependencies.
  // Single-flight per hostname: concurrent first logins share one in-flight
  // registration promise, so a strategy is never registered twice; a failed
  // attempt is cleared so the next request retries discovery.
  const registrations = new Map<string, Promise<string>>();
  const ensureStrategy = (hostname: string): Promise<string> => {
    const name = `${STRATEGY_PREFIX}:${hostname}`;
    let inflight = registrations.get(name);
    if (!inflight) {
      inflight = (async () => {
        const config = await getGoogleConfig();
        passport.use(
          name,
          new GoogleHostedDomainStrategy(
            {
              name,
              config,
              scope: "openid email profile",
              callbackURL: callbackUrl(hostname),
            },
            verify,
            domain,
          ),
        );
        return name;
      })();
      inflight.catch(() => registrations.delete(name));
      registrations.set(name, inflight);
    }
    return inflight;
  };

  passport.serializeUser((user: Express.User, cb) => cb(null, user));
  passport.deserializeUser((user: Express.User, cb) => cb(null, user));

  app.get("/api/login", async (req, res, next) => {
    let name: string;
    try {
      name = await ensureStrategy(req.hostname);
    } catch (err: any) {
      console.warn(`[AUTH] Failed to initialise Google strategy: ${err?.message || err}`);
      return res.redirect("/login?error=auth_failed");
    }
    passport.authenticate(name, {
      scope: ["openid", "email", "profile"],
      prompt: "select_account",
    } as any)(req, res, next);
  });

  // Use the custom-callback form so we can write an audit row on failure
  // BEFORE redirecting. The standard `failureRedirect` option would lose
  // the failure-info payload from the verify callback.
  app.get(
    "/api/auth/google/callback",
    buildGoogleCallbackHandler({
      passportInstance: passport,
      resolveStrategyName: (req) => ensureStrategy(req.hostname),
      recordRejection: recordSignInRejection,
    }),
  );

  app.get("/api/logout", (req, res) => {
    const finish = () => {
      res.clearCookie("connect.sid", { path: "/" });
      res.redirect("/login");
    };
    const logout = (req as any).logout as ((cb: (err: unknown) => void) => void) | undefined;
    if (!logout) {
      finish();
      return;
    }
    logout.call(req, (err: unknown) => {
      if (err) {
        console.warn(`[AUTH] req.logout failed during /api/logout: ${err}`);
      }
      const sess = (req as any).session;
      if (sess?.destroy) {
        sess.destroy(() => finish());
      } else {
        finish();
      }
    });
  });
}

export const isAuthenticated: RequestHandler = (req, res, next) => {
  const user = req.user as { claims?: { sub?: string } } | undefined;
  if (!req.isAuthenticated || !req.isAuthenticated() || !user?.claims?.sub) {
    return res.status(401).json({ message: "Unauthorized" });
  }
  return next();
};
