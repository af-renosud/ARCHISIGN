/**
 * Email of the signed-in admin, as stored by Google sign-in (req.user.claims).
 * Moved word for word from server/routes.ts (now exported).
 */
export function actorEmail(req: any): string | null {
  return req.user?.claims?.email || null;
}
