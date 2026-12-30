import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
if (existsSync(path.join(root, ".env"))) process.loadEnvFile(path.join(root, ".env"));
const e = process.env;
const dataDir = path.resolve(root, e.DATA_DIR || "data");
for (const d of ["", "media", "images"]) mkdirSync(path.join(dataDir, d), { recursive: true });

function secret() {
  if (e.APP_SECRET) return e.APP_SECRET;
  const f = path.join(dataDir, "secret");
  if (!existsSync(f)) writeFileSync(f, randomBytes(32).toString("hex"), { mode: 0o600 });
  return readFileSync(f, "utf8");
}
const publicUrl = (e.PUBLIC_URL || `http://localhost:${e.PORT || 3000}`).replace(/\/$/, "");

export const config = {
  root, dataDir, publicUrl,
  port: Number(e.PORT || 3000),
  secret: secret(),
  secure: publicUrl.startsWith("https:"),
  trustProxy: e.TRUST_PROXY === "1",
  maxUpload: Number(e.MAX_UPLOAD_GB || 8) * 1024 ** 3,
  quota: Number(e.QUOTA_GB || 40) * 1024 ** 3,
  mediaBase: (e.MEDIA_BASE_URL || "").replace(/\/$/, ""),
  google: e.GOOGLE_CLIENT_ID && e.GOOGLE_CLIENT_SECRET ? { id: e.GOOGLE_CLIENT_ID, secret: e.GOOGLE_CLIENT_SECRET } : null,
  resend: e.RESEND_API_KEY || null,
  mailFrom: e.MAIL_FROM || "Together <onboarding@resend.dev>",
  giphy: e.GIPHY_API_KEY || null,
  stun: (e.STUN_URLS ?? "stun:stun.l.google.com:19302").split(",").filter(Boolean),
  turn: e.TURN_URLS && e.TURN_SECRET ? { urls: e.TURN_URLS.split(","), secret: e.TURN_SECRET } : null,
};
