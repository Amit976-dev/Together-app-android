import { createCipheriv, createECDH, createHmac, createPrivateKey, generateKeyPairSync, hkdfSync, randomBytes, sign } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { need } from "./auth.ts";
import { config } from "./config.ts";
import { all, run } from "./db.ts";
import { HttpError, json, limit, route, send } from "./http.ts";

/** Phone notifications through the browser's own push service (Web Push: RFC 8291, 8188 and 8292). */
const file = path.join(config.dataDir, "vapid.json");
if (!existsSync(file)) writeFileSync(file, JSON.stringify(generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" })), { mode: 0o600 });
const jwk: { x: string; y: string } = JSON.parse(readFileSync(file, "utf8")), key = createPrivateKey({ key: jwk as object, format: "jwk" });
const b64 = (s: string) => Buffer.from(s, "base64url");
export const publicKey = Buffer.concat([Buffer.from([4]), b64(jwk.x), b64(jwk.y)]).toString("base64url");

/** Encrypts so that only the subscribed browser can read it, not the push service in between. */
export function encrypt(text: string, p256dh: string, auth: string): Buffer {
  const ecdh = createECDH("prime256v1"), mine = ecdh.generateKeys(), theirs = b64(p256dh), salt = randomBytes(16);
  const ikm = Buffer.from(hkdfSync("sha256", ecdh.computeSecret(theirs), b64(auth), Buffer.concat([Buffer.from("WebPush: info\0"), theirs, mine]), 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, "Content-Encoding: aes128gcm\0", 16)), nonce = Buffer.from(hkdfSync("sha256", ikm, salt, "Content-Encoding: nonce\0", 12));
  const c = createCipheriv("aes-128-gcm", cek, nonce), size = Buffer.alloc(4);
  size.writeUInt32BE(4096);
  return Buffer.concat([salt, size, Buffer.from([mine.length]), mine, c.update(Buffer.concat([Buffer.from(text), Buffer.from([2])])), c.final(), c.getAuthTag()]);
}
export function vapid(endpoint: string): string {
  const part = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const body = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: config.publicUrl.startsWith("https") ? config.publicUrl : "mailto:admin@example.com" })}`;
  return `vapid t=${body}.${sign("sha256", Buffer.from(body), { key, dsaEncoding: "ieee-p1363" }).toString("base64url")}, k=${publicKey}`;
}
export async function pushTo(userId: string, m: { title: string; body: string; url: string; tag: string }) {
  await Promise.all(all("SELECT * FROM push_subs WHERE user_id=?", userId).map(async (s) => {
    try {
      const r = await fetch(s.endpoint, { method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000), body: new Uint8Array(encrypt(JSON.stringify(m), s.p256dh, s.auth)), headers: { Authorization: vapid(s.endpoint), TTL: "14400", Urgency: "high", "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream" } });
      if (r.status === 404 || r.status === 410) run("DELETE FROM push_subs WHERE endpoint=?", s.endpoint); // app removed or permission withdrawn
      else if (!r.ok) console.error("Push failed:", r.status);
    } catch (e) { console.error("Push failed:", String(e)); }
  }));
}
// The server posts to this address, so only real push services are accepted.
const SERVICE = /^(fcm\.googleapis\.com|([\w-]+\.)+push\.services\.mozilla\.com|([\w-]+\.)*push\.apple\.com|([\w-]+\.)+notify\.windows\.com)$/;
route("GET", "/api/push", (c) => { need(c); send(c.res, 200, { key: publicKey }); });
route("POST", "/api/push", async (c) => {
  const u = need(c), b = await json(c);
  limit("push:" + u.id, 30, 3600_000);
  let url: URL | null = null;
  try { url = new URL(String(b.endpoint)); } catch {}
  const p = String(b.keys?.p256dh || ""), a = String(b.keys?.auth || "");
  if (url?.protocol !== "https:" || url.port || !SERVICE.test(url.hostname) || url.href.length > 1000 || b64(p).length !== 65 || b64(a).length !== 16) throw new HttpError(400, "This browser's notifications aren't supported.");
  run("INSERT INTO push_subs VALUES (?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET user_id=excluded.user_id, p256dh=excluded.p256dh, auth=excluded.auth", url.href, u.id, p, a);
  send(c.res, 201, {});
});
route("DELETE", "/api/push", async (c) => { const u = need(c); run("DELETE FROM push_subs WHERE user_id=? AND endpoint=?", u.id, String((await json(c)).endpoint)); send(c.res, 200, {}); });
