import express, { type Express } from "express";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * Starts a bare Express app with only one route area registered, for tests of
 * areas moved out of server/routes.ts. Protection (admin guard) is applied by
 * registerRoutes, not by the area, so it is checked with scripts/route-table.ts.
 */
export async function startAreaApp(register: (app: Express) => void): Promise<{ app: Express; baseUrl: string; close: () => Promise<void> }> {
  const app = express();
  app.use(express.json());
  register(app);
  app.use((err: { status?: number; statusCode?: number; message?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(err.status || err.statusCode || 500).json({ message: err.message });
  });
  const server: Server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { app, baseUrl, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

/** "METHOD /path" for every route registered on the app, in order. */
export function listRoutes(app: Express): string[] {
  const stack = (app as unknown as { router: { stack: Array<{ route?: { path: string; methods: Record<string, boolean> } }> } }).router.stack;
  return stack
    .filter((l) => l.route)
    .map((l) => `${Object.keys(l.route!.methods).join(",").toUpperCase()} ${l.route!.path}`);
}

export async function closeDbPool(): Promise<void> {
  const { pool } = await import("../../../db");
  await pool.end().catch(() => undefined);
}
