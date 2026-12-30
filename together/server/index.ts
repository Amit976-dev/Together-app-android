import { createServer } from "node:http";
import { existsSync } from "node:fs";
import path from "node:path";
import { WebSocketServer } from "ws";
import { userFrom } from "./auth.ts";
import { config } from "./config.ts";
import { clientIp, HttpError, match, sameOrigin, send, sendFile, type Ctx } from "./http.ts";
import { resumeProcessing } from "./media.ts";
import { connect, saveAll } from "./rooms.ts";
import "./api.ts";

const dist = path.join(config.root, "dist");
const CSP = [
  "default-src 'self'", "script-src 'self' https://www.youtube.com", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob: https:",
  "media-src 'self' blob: data: https: http:", "connect-src 'self' https: ws: wss:", "worker-src 'self' blob:",
  "frame-src https://www.youtube.com https://www.youtube-nocookie.com", "object-src 'none'", "base-uri 'self'", "frame-ancestors 'none'",
].join("; ");

const server = createServer(async (req, res) => {
  const c: Ctx = { req, res, url: new URL(req.url || "/", "http://x"), params: {}, ip: clientIp(req) };
  const p = c.url.pathname, method = req.method === "HEAD" ? "GET" : req.method || "GET";
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  try {
    if (method !== "GET" && !sameOrigin(req)) throw new HttpError(403, "That request came from another site.");
    if (p === "/health") return send(res, 200, { ok: true });
    const r = match(method, p);
    if (r) { c.params = r.params; return await r.h(c); }
    if (/^\/(api|m|i)\//.test(p) || method !== "GET") throw new HttpError(404, "Not found.");
    // Static files. Hashed assets are cached for good and served pre-compressed.
    const file = path.join(dist, path.normalize(decodeURIComponent(p)));
    if (p !== "/" && file.startsWith(dist + path.sep)) {
      const h: Record<string, string> = { "Cache-Control": p.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache" };
      if (/\bbr\b/.test(String(req.headers["accept-encoding"])) && existsSync(file + ".br") && !req.headers.range) {
        const type = file.endsWith(".js") ? "text/javascript; charset=utf-8" : "text/css; charset=utf-8";
        if (await sendFile(c, file + ".br", { ...h, "Content-Encoding": "br", Vary: "Accept-Encoding", "Content-Type": type })) return;
      }
      if (await sendFile(c, file, h)) return;
      if (path.extname(p)) throw new HttpError(404, "Not found.");
    }
    await sendFile(c, path.join(dist, "index.html"), { "Cache-Control": "no-cache", "Content-Security-Policy": CSP });
  } catch (e) {
    if (res.headersSent) return void res.destroy();
    if (e instanceof HttpError) { if (!req.complete) res.setHeader("Connection", "close"); return send(res, e.status, { error: e.message }); }
    if (e instanceof URIError) return send(res, 400, { error: "Bad address." });
    if ((e as any)?.code === "ERR_STREAM_PREMATURE_CLOSE" || (e as any)?.code === "ECONNRESET") return void res.destroy();
    console.error(e);
    send(res, 500, { error: "Something broke on our side. Try again." });
  }
});
server.requestTimeout = 0; // slow phones may take minutes per upload chunk
const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
server.on("upgrade", (req, socket, head) => {
  const user = req.url === "/ws" && sameOrigin(req) ? userFrom(req) : null;
  if (!user) return void socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
  wss.handleUpgrade(req, socket, head, (ws) => connect(ws, req, user));
});
server.listen(config.port, () => { console.log(`Together is running at ${config.publicUrl}`); void resumeProcessing(); });
for (const s of ["SIGINT", "SIGTERM"] as const) process.on(s, () => { saveAll(); process.exit(0); });
