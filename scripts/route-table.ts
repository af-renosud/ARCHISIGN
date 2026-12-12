/**
 * Prints the server's route table in registration order: every route with
 * its method, path and route-level middleware, plus every app/router-level
 * middleware layer (so a route's position relative to the admin guard,
 * API-key check, etc. is visible). Used to prove that moving code between
 * files changed nothing:
 *
 *   npx tsx scripts/route-table.ts > /tmp/routes-before.txt
 *   ... move code ...
 *   npx tsx scripts/route-table.ts > /tmp/routes-after.txt
 *   diff /tmp/routes-before.txt /tmp/routes-after.txt   # must be empty
 *
 * Does not listen on a port, run schedulers or call external services.
 */
import express from "express";
import { createServer } from "node:http";
import { registerRoutes } from "../server/routes";

interface Layer {
  name?: string;
  handle?: { stack?: Layer[]; length?: number };
  route?: { path: string; methods: Record<string, boolean>; stack: Layer[] };
}

function layerName(l: Layer): string {
  return l.name && l.name !== "<anonymous>" ? l.name : "anonymous";
}

function dump(layers: Layer[], depth: number, out: string[]): void {
  const indent = "  ".repeat(depth);
  for (const l of layers) {
    if (l.route) {
      const methods = Object.keys(l.route.methods).map((m) => m.toUpperCase()).join(",");
      const chain = l.route.stack.map(layerName).join(" > ");
      out.push(`${indent}ROUTE ${methods} ${l.route.path} [${chain}]`);
    } else if (l.handle?.stack) {
      out.push(`${indent}ROUTER`);
      dump(l.handle.stack, depth + 1, out);
    } else {
      out.push(`${indent}USE ${layerName(l)}${l.handle?.length === 4 ? " (error handler)" : ""}`);
    }
  }
}

const app = express();
await registerRoutes(createServer(app), app);
const out: string[] = [];
dump((app as unknown as { router: { stack: Layer[] } }).router.stack, 0, out);
console.log(out.join("\n"));
process.exit(0);
