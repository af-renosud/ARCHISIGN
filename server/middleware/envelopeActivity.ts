import { asyncHandler } from "./asyncHandler";
import { duringEnvelopeActivity } from "../services/EnvelopeActivity";
import { storage } from "../storage";

export function envelopeAction(fn: Parameters<typeof asyncHandler>[0]) {
  return asyncHandler((req, res, next) => {
    const id = req.params.envelopeId !== undefined
      ? Number.parseInt(req.params.envelopeId, 10) : parseInt(req.params.id);
    return duringEnvelopeActivity(id, () => fn(req, res, next));
  });
}

// Resolve the envelope before entering the activity fence, then look up
// the token again inside the route so stale lookups never grant access.
export function signerAction(fn: Parameters<typeof asyncHandler>[0]) {
  return asyncHandler(async (req, res, next) => {
    const signer = await storage.getSignerByToken(req.params.token);
    if (!signer) return res.status(404).json({ message: "Invalid link" });
    return duringEnvelopeActivity(signer.envelopeId, () => fn(req, res, next));
  });
}
