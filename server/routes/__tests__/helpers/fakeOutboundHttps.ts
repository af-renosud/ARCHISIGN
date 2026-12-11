/**
 * Intercepts outbound HTTPS requests made through `safeFetch` (which calls
 * `https.request` at request time) so contract tests can capture the exact
 * webhook bytes and headers Archisign puts on the wire, and serve partner
 * PDFs for `pdfFetchUrl`, without any network access.
 */
import https from "node:https";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

export interface CapturedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}

export interface FakeResponse {
  status: number;
  headers?: Record<string, string>;
  body?: Buffer | string;
}

type Responder = (req: CapturedRequest) => FakeResponse;

const originalRequest = https.request;

export function installFakeHttps(responder: Responder): { captured: CapturedRequest[]; restore: () => void } {
  const captured: CapturedRequest[] = [];
  (https as any).request = (url: string | URL, options: any, callback: (res: any) => void) => {
    const chunks: Buffer[] = [];
    const req = new EventEmitter() as any;
    req.write = (chunk: string | Buffer) => { chunks.push(Buffer.from(chunk)); return true; };
    req.destroy = (err?: Error) => { if (err) setImmediate(() => req.emit("error", err)); };
    req.end = () => {
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(options?.headers ?? {})) headers[k.toLowerCase()] = String(v);
      const request: CapturedRequest = {
        url: String(url),
        method: options?.method ?? "GET",
        headers,
        body: Buffer.concat(chunks).toString("utf8"),
      };
      captured.push(request);
      const reply = responder(request);
      const res = new PassThrough() as any;
      res.statusCode = reply.status;
      res.statusMessage = reply.status < 300 ? "OK" : "Error";
      res.headers = Object.fromEntries(Object.entries(reply.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
      setImmediate(() => {
        callback(res);
        res.end(reply.body ?? "");
      });
    };
    return req;
  };
  return { captured, restore: () => { (https as any).request = originalRequest; } };
}
