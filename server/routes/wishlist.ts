import type { Express } from "express";
import { storage } from "../storage";
import { wishlistCreateRequestSchema, wishlistUpdateRequestSchema } from "@shared/schema";
import { asyncHandler } from "../middleware/asyncHandler";
import { validateId } from "../middleware/validators";

/**
 * Admin wishlist: list, create, update, delete.
 * Moved word for word from server/routes.ts. Registered directly on `app`
 * at the same point in registerRoutes, after the admin guard, so route
 * order and protection are unchanged (check with scripts/route-table.ts).
 */
export function registerWishlistRoutes(app: Express): void {
  app.get("/api/wishlist", asyncHandler(async (_req, res) => {
    res.json(await storage.getWishlistItems());
  }));
  app.post("/api/wishlist", asyncHandler(async (req, res) => {
    const parsed = wishlistCreateRequestSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Invalid data", errors: parsed.error.flatten() });
    const created = await storage.createWishlistItem({
      title: parsed.data.title,
      description: parsed.data.description ?? null,
      kind: parsed.data.kind,
      createdBy: (req.user as any)?.email ?? null,
    });
    res.status(201).json(created);
  }));
  app.patch("/api/wishlist/:id", validateId, asyncHandler(async (req, res) => {
    const id = (req as any).validatedId;
    const parsed = wishlistUpdateRequestSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Invalid data", errors: parsed.error.flatten() });
    const updated = await storage.updateWishlistItem(id, parsed.data as any);
    if (!updated) return res.status(404).json({ message: "Wishlist item not found" });
    res.json(updated);
  }));
  app.delete("/api/wishlist/:id", validateId, asyncHandler(async (req, res) => {
    await storage.deleteWishlistItem((req as any).validatedId);
    res.json({ success: true });
  }));
}
