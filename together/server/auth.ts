import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { promisify } from "node:util";
import type { User } from "../shared/types.ts";
import { config } from "./config.ts";
import { get, newId, run, type Row } from "./db.ts";
import { HttpError, json, limit, route, send, str, type Ctx } from "./http.ts";
import { closeSockets, isOnline } from "./presence.ts";

const scrypt = promisify(scryptCb) as (p: string, s: Buffer, n: number, o: object) => Promise<Buffer>;
const COST = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const DAY = 86400_000;

export async function hashPassword(p: string) {
  const salt = randomBytes(16);
  return `${salt.toString("hex")}:${(await scrypt(p, salt, 32, COST)).toString("hex")}`;
}
export async function checkPassword(p: string, stored: string | null) {
  const [salt, hash] = (stored || `${"0".repeat(32)}:${"0".repeat(64)}`).split(":");
  const h = await scrypt(p, Buffer.from(salt, "hex"), 32, COST);
  return timingSafeEqual(h, Buffer.from(hash, "hex")) && !!stored;
}
function cookies(req: IncomingMessage): Record<string, string> {
  return Object.fromEntries((req.headers.cookie || "").split(/; */).filter(Boolean).map((p) => {
    const i = p.indexOf("="); return [p.slice(0, i), p.slice(i + 1)];
  }));
}
function setCookie(res: ServerResponse, name: string, value: string, seconds: number) {
  const prev = (res.getHeader("Set-Cookie") as string[]) || [];
  res.setHeader("Set-Cookie", [...prev, `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}${config.secure ? "; Secure" : ""}`]);
}
function startSession(res: ServerResponse, userId: string) {
  const token = randomBytes(32).toString("base64url");
  run("INSERT INTO sessions VALUES (?,?,?)", sha(token), userId, Date.now() + 60 * DAY);
  setCookie(res, "sid", token, 60 * 86400);
}
export function userFrom(req: IncomingMessage): Row | null {
  const t = cookies(req).sid;
  return (t && get("SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.hash=? AND s.expires_at>?", sha(t), Date.now())) || null;
}
export function need(c: Ctx): Row {
  const u = userFrom(c.req);
  if (!u) throw new HttpError(401, "Log in to continue.");
  return u;
}
export const pub = (u: Row): User => ({ id: u.id, name: u.name, avatar: u.avatar, online: isOnline(u.id) });
export const self = (u: Row): User => ({ ...pub(u), email: u.email, hasPassword: !!u.password, online: true });
export function partnerOf(id: string): Row | null {
  return get("SELECT u.*, c.since FROM couples c JOIN users u ON u.id=c.partner_id WHERE c.user_id=?", id) || null;
}
const email = (v: unknown) => {
  const s = str(v, "Email", 200).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) throw new HttpError(400, "Enter a full email address, like name@example.com.");
  return s;
};
const password = (v: unknown) => {
  if (typeof v !== "string" || v.length < 8) throw new HttpError(400, "Use at least 8 characters for your password.");
  if (v.length > 200) throw new HttpError(400, "Use at most 200 characters for your password.");
  return v;
};

route("POST", "/api/auth/register", async (c) => {
  limit("reg:" + c.ip, 20, 3600_000);
  const b = await json(c);
  const name = str(b.name, "Name", 40), mail = email(b.email), hash = await hashPassword(password(b.password));
  if (get("SELECT 1 x FROM users WHERE email=?", mail)) throw new HttpError(409, "That email already has an account. Log in instead.");
  const id = newId();
  run("INSERT INTO users (id,email,name,password,created_at) VALUES (?,?,?,?,?)", id, mail, name, hash, Date.now());
  startSession(c.res, id);
  send(c.res, 201, { user: self(get("SELECT * FROM users WHERE id=?", id)!) });
});
route("POST", "/api/auth/login", async (c) => {
  const b = await json(c), mail = email(b.email);
  limit("login:" + c.ip, 40, 900_000); limit("login:" + mail, 10, 900_000);
  const u = get("SELECT * FROM users WHERE email=?", mail);
  if (!(await checkPassword(String(b.password || ""), u?.password ?? null))) throw new HttpError(401, "That email and password don't match.");
  startSession(c.res, u!.id);
  send(c.res, 200, { user: self(u!) });
});
route("POST", "/api/auth/logout", (c) => {
  const t = cookies(c.req).sid, u = userFrom(c.req);
  if (t) run("DELETE FROM sessions WHERE hash=?", sha(t));
  if (u) closeSockets(u.id, t ? sha(t) : undefined);
  setCookie(c.res, "sid", "", 0);
  send(c.res, 200, {});
});
export const sessionHash = (req: IncomingMessage) => sha(cookies(req).sid || "");

async function mail(to: string, subject: string, text: string) {
  if (!config.resend) { console.log(`\n[mail not configured] To: ${to}\n${subject}\n${text}\n`); return; }
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST", headers: { Authorization: `Bearer ${config.resend}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: config.mailFrom, to, subject, text }),
  });
  if (!r.ok) console.error("Email failed:", r.status, await r.text());
}
route("POST", "/api/auth/forgot", async (c) => {
  const m = email((await json(c)).email);
  limit("forgot:" + c.ip, 10, 3600_000); limit("forgot:" + m, 3, 3600_000);
  const u = get("SELECT * FROM users WHERE email=?", m);
  if (u) {
    const t = randomBytes(32).toString("base64url");
    run("DELETE FROM resets WHERE user_id=?", u.id);
    run("INSERT INTO resets VALUES (?,?,?)", sha(t), u.id, Date.now() + 3600_000);
    // Not awaited, so response time doesn't reveal whether the account exists.
    mail(m, "Reset your Together password", `Hi ${u.name},\n\nChoose a new password here. The link works for one hour:\n${config.publicUrl}/reset?token=${t}\n\nIf you didn't ask for this, ignore this email.`).catch(console.error);
  }
  send(c.res, 200, {});
});
route("POST", "/api/auth/reset", async (c) => {
  limit("reset:" + c.ip, 20, 3600_000);
  const b = await json(c), h = await hashPassword(password(b.password));
  const r = get("DELETE FROM resets WHERE hash=? AND expires_at>? RETURNING user_id", sha(String(b.token || "")), Date.now());
  if (!r) throw new HttpError(400, "This link has expired. Ask for a new one.");
  run("UPDATE users SET password=? WHERE id=?", h, r.user_id);
  run("DELETE FROM sessions WHERE user_id=?", r.user_id);
  closeSockets(r.user_id);
  startSession(c.res, r.user_id);
  send(c.res, 200, { user: self(get("SELECT * FROM users WHERE id=?", r.user_id)!) });
});
route("POST", "/api/auth/password", async (c) => {
  const u = need(c), b = await json(c);
  limit("pw:" + u.id, 10, 900_000);
  if (u.password && !(await checkPassword(String(b.current || ""), u.password))) throw new HttpError(400, "Your current password isn't right.");
  run("UPDATE users SET password=? WHERE id=?", await hashPassword(password(b.password)), u.id);
  run("DELETE FROM sessions WHERE user_id=? AND hash<>?", u.id, sessionHash(c.req));
  send(c.res, 200, {});
});

/* Google sign-in: authorization code flow with PKCE and state. */
const redirect = (c: Ctx, to: string) => { c.res.writeHead(302, { Location: to }); c.res.end(); };
const callback = config.publicUrl + "/api/auth/google/callback";
route("GET", "/api/auth/google", (c) => {
  if (!config.google) throw new HttpError(404, "Google sign-in isn't set up.");
  const state = randomBytes(16).toString("base64url"), verifier = randomBytes(32).toString("base64url");
  const next = c.url.searchParams.get("next") || "/";
  setCookie(c.res, "goauth", `${state}.${verifier}.${Buffer.from(/^\/(?![/\\])/.test(next) ? next : "/").toString("base64url")}`, 600);
  redirect(c, "https://accounts.google.com/o/oauth2/v2/auth?" + new URLSearchParams({
    client_id: config.google.id, redirect_uri: callback, response_type: "code", scope: "openid email profile",
    state, code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
  }));
});
route("GET", "/api/auth/google/callback", async (c) => {
  const [state, verifier, next] = (cookies(c.req).goauth || "").split(".");
  setCookie(c.res, "goauth", "", 0);
  const code = c.url.searchParams.get("code");
  if (!config.google || !code || !state || c.url.searchParams.get("state") !== state) return redirect(c, "/login?error=google");
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({ code, client_id: config.google.id, client_secret: config.google.secret, redirect_uri: callback, grant_type: "authorization_code", code_verifier: verifier }),
  });
  if (!r.ok) return redirect(c, "/login?error=google");
  // The token comes straight from Google over TLS, so its signature needn't be re-checked.
  const p = JSON.parse(Buffer.from(((await r.json()) as any).id_token.split(".")[1], "base64url").toString());
  if (p.aud !== config.google.id || !p.email_verified) return redirect(c, "/login?error=google");
  const mailAddr = String(p.email).toLowerCase();
  let u = get("SELECT * FROM users WHERE google_id=?", p.sub);
  if (!u && (u = get("SELECT * FROM users WHERE email=?", mailAddr))) {
    // Google proves who owns this address; whoever set the old password never did. Drop their access.
    run("UPDATE users SET google_id=?, password=NULL WHERE id=?", p.sub, u.id);
    run("DELETE FROM sessions WHERE user_id=?", u.id);
    closeSockets(u.id);
  }
  if (!u) {
    u = { id: newId() };
    run("INSERT INTO users (id,email,name,google_id,created_at) VALUES (?,?,?,?,?)", u.id, mailAddr, String(p.given_name || p.name || "You").slice(0, 40), p.sub, Date.now());
  }
  startSession(c.res, u.id);
  redirect(c, Buffer.from(next, "base64url").toString());
});

setInterval(() => {
  const t = Date.now();
  for (const x of ["sessions", "resets", "invites"]) run(`DELETE FROM ${x} WHERE expires_at<?`, t);
}, 3600_000).unref();
