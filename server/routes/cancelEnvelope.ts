import { z } from "zod";
import { asyncHandler } from "../middleware/asyncHandler";
import { cancelEnvelope } from "../services/EnvelopeCancellation";

const confirmation = z.object({ reason: z.string().trim().min(1).max(500), confirmed: z.literal(true) }).strict();

// Mounted only under the admin guard. Actor and partner destination are never
// supplied by the browser.
export function buildCancelHandler(dispatch?: Parameters<typeof cancelEnvelope>[1]) {
  return asyncHandler(async (req, res) => {
    const actorEmail = (req.user as { claims?: { email?: string } } | undefined)?.claims?.email?.trim();
    if (!actorEmail) return res.status(403).json({ message: "Administrator sign-in required" });
    const parsed = confirmation.safeParse(req.body);
    const id = Number(req.params.id);
    if (!/^\d+$/.test(req.params.id) || !Number.isSafeInteger(id) || id < 1 || id > 2147483647 || !parsed.success) {
      return res.status(400).json({ message: "Confirm cancellation and give a reason (1–500 characters)." });
    }
    const result = await cancelEnvelope({ id, reason: parsed.data.reason, actorEmail, ipAddress: req.ip ?? null }, dispatch);
    return res.json(result);
  });
}
