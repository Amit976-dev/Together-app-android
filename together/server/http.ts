import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { config } from "./config.ts";

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
export type Ctx = { req: IncomingMessage; res: ServerResponse; url: URL; params: Record<string, string>; ip: string };
type Handler = (c: Ctx) => unknown;
const routes: { method: string; re: RegExp; keys: string[]; h: Handler }[] = [];

export function route(method: string, pattern: string, h: Handler) {
  const keys: string[] = [];
  const re = new RegExp("^" + pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), "([^/]+)")) + "$");
  routes.push({ method, re, keys, h });
}
export function match(method: string, p: string) {
  for (const r of routes) {
    const m = r.method === method && r.re.exec(p);
    if (m) return { h: r.h, params: Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])])) };
  }
  return null;
}
export async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const parts: Buffer[] = [];
  let n = 0;
  for await (const c of req) {
    n += c.length;
    if (n > limit) throw new HttpError(413, "That file is too large.");
    parts.push(c as Buffer);
  }
  return Buffer.concat(parts);
}
export async function json(c: Ctx): Promise<Record<string, any>> {
  try {
    const v = JSON.parse((await readBody(c.req, 100_000)).toString() || "{}");
    if (v && typeof v === "object" && !Array.isArray(v)) return v;
  } catch (e) { if (e instanceof HttpError) throw e; }
  throw new HttpError(400, "That request wasn't understood.");
}
export function str(v: unknown, label: string, max: number, min = 1): string {
  const s = typeof v === "string" ? v.trim() : "";
  if (s.length < min) throw new HttpError(400, min > 1 ? `${label} needs at least ${min} characters.` : `${label} is required.`);
  if (s.length > max) throw new HttpError(400, `${label} can be at most ${max} characters.`);
  return s;
}
export function send(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(data));
}

const hits = new Map<string, { n: number; reset: number }>();
setInterval(() => { const t = Date.now(); for (const [k, v] of hits) if (v.reset < t) hits.delete(k); }, 60_000).unref();
export function limit(key: string, max: number, windowMs: number) {
  const t = Date.now();
  let h = hits.get(key);
  if (!h || h.reset < t) hits.set(key, (h = { n: 0, reset: t + windowMs }));
  if (++h.n > max) throw new HttpError(429, "Too many attempts. Wait a few minutes and try again.");
}

export function clientIp(req: IncomingMessage) {
  const f = config.trustProxy && String(req.headers["x-forwarded-for"] || "").split(",").pop()!.trim();
  return f || req.socket.remoteAddress || "";
}
/** Blocks other websites from acting with a visitor's cookie. */
export function sameOrigin(req: IncomingMessage) {
  const o = req.headers.origin;
  if (!o) return req.headers["sec-fetch-site"] === undefined || req.headers["sec-fetch-site"] === "same-origin";
  try { const h = new URL(o).host; return h === req.headers.host || h === new URL(config.publicUrl).host; } catch { return false; }
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml", ".woff": "font/woff", ".png": "image/png", ".jpg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
  ".webmanifest": "application/manifest+json", ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/mp4", ".webm": "video/webm", ".mkv": "video/x-matroska",
  ".m3u8": "application/vnd.apple.mpegurl", ".m4s": "video/iso.segment", ".ts": "video/mp2t",
};
export async function sendFile(c: Ctx, file: string, headers: Record<string, string> = {}): Promise<boolean> {
  const st = await stat(file).catch(() => null);
  if (!st?.isFile()) return false;
  const h: Record<string, string | number> = {
    "Content-Type": TYPES[path.extname(file)] || "application/octet-stream", "Accept-Ranges": "bytes",
    "Last-Modified": st.mtime.toUTCString(), ...headers,
  };
  let start = 0, end = st.size - 1, status = 200;
  const m = /^bytes=(\d*)-(\d*)$/.exec(c.req.headers.range || "");
  if (m && (m[1] || m[2])) {
    if (m[1]) { start = Number(m[1]); if (m[2]) end = Math.min(end, Number(m[2])); }
    else start = Math.max(0, st.size - Number(m[2]));
    if (start > end) { c.res.writeHead(416, { "Content-Range": `bytes */${st.size}` }); c.res.end(); return true; }
    status = 206; h["Content-Range"] = `bytes ${start}-${end}/${st.size}`;
  }
  h["Content-Length"] = st.size ? end - start + 1 : 0;
  c.res.writeHead(status, h);
  if (c.req.method === "HEAD" || !st.size) { c.res.end(); return true; }
  // The viewer closing the connection mid-file is normal when seeking.
  await pipeline(createReadStream(file, { start, end, highWaterMark: 256 * 1024 }), c.res).catch(() => {});
  return true;
}
