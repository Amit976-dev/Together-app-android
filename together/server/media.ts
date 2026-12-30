import { spawn } from "node:child_process";
import { createHmac, timingSafeEqual } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import { mkdir, rm, truncate, writeFile } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import type { Media } from "../shared/types.ts";
import { need, partnerOf } from "./auth.ts";
import { config } from "./config.ts";
import { all, get, newId, run, type Row } from "./db.ts";
import { HttpError, json, limit, readBody, route, send, sendFile, str } from "./http.ts";
import { sendUser } from "./presence.ts";

const dir = (id: string) => path.join(config.dataDir, "media", id);
const HALF = 12 * 3600_000;
const sign = (id: string, exp: string) => createHmac("sha256", config.secret).update(`${id}.${exp}`).digest("base64url").slice(0, 32);
/** Signed address with no cookie needed, identical for both viewers for 12 hours, so a CDN can cache it. */
function signed(id: string, file: string) {
  const exp = String((Math.floor(Date.now() / HALF) + 2) * HALF);
  return `${config.mediaBase}/m/${exp}/${sign(id, exp)}/${id}/${file}`;
}
export function toMedia(r: Row, viewer: string): Media {
  const sources: Media["sources"] = [];
  if (r.kind === "upload") {
    if (r.has_hls) sources.push({ type: "hls", url: signed(r.id, "hls/master.m3u8") });
    if (r.original_ok) sources.push({ type: "file", url: signed(r.id, "original" + r.ext) });
  } else sources.push({ type: r.kind === "url" ? "file" : r.kind, url: r.url });
  return {
    id: r.id, ownerId: r.owner_id, kind: r.kind, title: r.title, series: r.series, season: r.season, episode: r.episode,
    genre: r.genre, duration: r.duration, status: r.status, progress: r.progress, error: r.error, createdAt: r.created_at, sources,
    poster: r.has_poster ? signed(r.id, "poster.jpg") : r.kind === "youtube" ? `https://i.ytimg.com/vi/${r.url}/hqdefault.jpg` : null,
    favourite: !!get("SELECT 1 x FROM favourites WHERE user_id=? AND media_id=?", viewer, r.id),
  };
}
export const mediaRow = (id: string) => get("SELECT * FROM media WHERE id=?", id);
export const canUse = (r: Row, userId: string) => r.owner_id === userId || partnerOf(userId)?.id === r.owner_id;

function tell(id: string) {
  const r = mediaRow(id);
  if (!r) return;
  for (const u of [r.owner_id, partnerOf(r.owner_id)?.id]) if (u) sendUser(u, { t: "media", media: toMedia(r, u) });
  onChange(r);
}
let onChange: (r: Row) => void = () => {};
export const onMediaChange = (f: typeof onChange) => { onChange = f; };

function details(b: Record<string, any>, title: string) {
  const n = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 && (v as number) < 10000 ? (v as number) : null);
  const s = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 120) : null);
  return { title: str(b.title || title, "Title", 200), series: s(b.series), season: n(b.season), episode: n(b.episode), genre: s(b.genre) };
}

route("GET", "/api/media", (c) => {
  const u = need(c), p = partnerOf(u.id);
  const rows = all("SELECT * FROM media WHERE owner_id IN (?,?) AND status<>'uploading' ORDER BY series IS NULL, series, season, episode, created_at DESC", u.id, p?.id ?? "");
  send(c.res, 200, { media: rows.map((r) => toMedia(r, u.id)) });
});

function youtubeId(u: URL) {
  const h = u.hostname.replace(/^(www|m)\./, "");
  const id = h === "youtu.be" ? u.pathname.slice(1) : h === "youtube.com" ? u.searchParams.get("v") || /^\/(?:embed|shorts|live)\/([^/]+)/.exec(u.pathname)?.[1] : null;
  return id && /^[\w-]{11}$/.test(id) ? id : null;
}
const DRM = /(^|\.)(netflix|primevideo|disneyplus|hotstar|jiohotstar|hulu|max|hbomax|apple)\.com$/;
route("POST", "/api/media/url", async (c) => {
  const u = need(c), b = await json(c);
  let url: URL;
  try { url = new URL(str(b.url, "Link", 2000)); } catch { throw new HttpError(400, "Paste the full link, starting with https://"); }
  if (!/^https?:$/.test(url.protocol)) throw new HttpError(400, "Links need to start with https://");
  if (DRM.test(url.hostname)) throw new HttpError(400, "This service protects its videos, so a link can't play here. You can each open it in your own account, or try sharing a browser tab.");
  const yt = youtubeId(url), kind = yt ? "youtube" : /\.m3u8$/i.test(url.pathname) ? "hls" : "url";
  if (kind === "url" && !/\.(mp4|m4v|webm|mov|ogv)$/i.test(url.pathname)) throw new HttpError(400, "Use a direct video link (.mp4, .webm or .m3u8) or a YouTube link.");
  const d = details(b, yt ? "YouTube video" : decodeURIComponent(url.pathname.split("/").pop() || "Video").replace(/\.\w+$/, ""));
  const id = newId();
  run("INSERT INTO media (id,owner_id,kind,title,series,season,episode,genre,url,status,progress,created_at) VALUES (?,?,?,?,?,?,?,?,?,'ready',1,?)",
    id, u.id, kind, d.title, d.series, d.season, d.episode, d.genre, yt || url.href, Date.now());
  tell(id);
  send(c.res, 201, { media: toMedia(mediaRow(id)!, u.id) });
});

/* Uploads go up in chunks, so a dropped connection resumes instead of restarting. */
const EXT = [".mp4", ".m4v", ".mov", ".webm", ".mkv", ".avi", ".ts", ".flv", ".ogv"];
const CHUNK = 8 * 1024 * 1024;
route("POST", "/api/uploads", async (c) => {
  const u = need(c), b = await json(c);
  const ext = path.extname(String(b.filename || "")).toLowerCase(), size = Number(b.size);
  if (!EXT.includes(ext)) throw new HttpError(400, "That isn't a video type we can read. Try MP4, MOV, MKV or WebM.");
  if (!Number.isSafeInteger(size) || size <= 0) throw new HttpError(400, "That file is empty.");
  if (size > config.maxUpload) throw new HttpError(413, `Videos can be up to ${config.maxUpload / 1024 ** 3} GB.`);
  if (get("SELECT COALESCE(SUM(size),0) n FROM media WHERE owner_id=?", u.id)!.n + size > config.quota) throw new HttpError(413, "Your library is full. Delete a video to make room.");
  const d = details(b, path.basename(String(b.filename), path.extname(String(b.filename)))), id = newId();
  await mkdir(dir(id), { recursive: true });
  await writeFile(path.join(dir(id), "original" + ext), "");
  run("INSERT INTO media (id,owner_id,kind,title,series,season,episode,genre,ext,size,status,created_at) VALUES (?,?,'upload',?,?,?,?,?,?,?,'uploading',?)",
    id, u.id, d.title, d.series, d.season, d.episode, d.genre, ext, size, Date.now());
  send(c.res, 201, { id, chunk: CHUNK });
});
const upload = (id: string, u: Row) => {
  const r = get("SELECT * FROM media WHERE id=? AND owner_id=? AND status='uploading'", id, u.id);
  if (!r) throw new HttpError(404, "That upload no longer exists. Start it again.");
  return r;
};
route("GET", "/api/uploads/:id", (c) => send(c.res, 200, { received: upload(c.params.id, need(c)).received }));
const writing = new Set<string>();
route("PUT", "/api/uploads/:id", async (c) => {
  const r = upload(c.params.id, need(c)), at = Number(c.url.searchParams.get("offset"));
  if (at !== r.received || writing.has(r.id)) return send(c.res, 409, { error: "Out of step", received: r.received });
  const file = path.join(dir(r.id), "original" + r.ext);
  writing.add(r.id);
  try {
    let n = 0;
    await pipeline(c.req, async function* (src) {
      for await (const b of src) {
        n += b.length;
        if (n > CHUNK || at + n > r.size) throw new HttpError(413, "Too much data.");
        yield b;
      }
    }, createWriteStream(file, { flags: "r+", start: at }));
    const received = at + n;
    run("UPDATE media SET received=? WHERE id=?", received, r.id);
    if (received === r.size) { run("UPDATE media SET status='processing' WHERE id=?", r.id); enqueue(r.id); }
    send(c.res, 200, { received });
  } catch (e) {
    await truncate(file, at).catch(() => {});
    throw e;
  } finally { writing.delete(r.id); }
});

route("PATCH", "/api/media/:id", async (c) => {
  const u = need(c), r = mediaRow(c.params.id);
  if (!r || r.owner_id !== u.id) throw new HttpError(404, "Video not found.");
  const d = details(await json(c), r.title);
  run("UPDATE media SET title=?,series=?,season=?,episode=?,genre=? WHERE id=?", d.title, d.series, d.season, d.episode, d.genre, r.id);
  tell(r.id);
  send(c.res, 200, { media: toMedia(mediaRow(r.id)!, u.id) });
});
/** The browser reports length once it has opened a linked video. */
route("POST", "/api/media/:id/duration", async (c) => {
  const u = need(c), r = mediaRow(c.params.id), d = Number((await json(c)).duration);
  if (r && !r.duration && d > 0 && d < 1e6 && canUse(r, u.id)) run("UPDATE media SET duration=? WHERE id=?", d, r.id);
  send(c.res, 200, {});
});
route("DELETE", "/api/media/:id", async (c) => {
  const u = need(c), r = mediaRow(c.params.id);
  if (!r || r.owner_id !== u.id) throw new HttpError(404, "Video not found.");
  run("DELETE FROM media WHERE id=?", r.id);
  if (active?.id === r.id) active!.kill();
  await rm(dir(r.id), { recursive: true, force: true });
  send(c.res, 200, {});
});
export async function deleteFilesOf(userId: string) {
  for (const r of all("SELECT id FROM media WHERE owner_id=? AND kind='upload'", userId)) {
    if (active?.id === r.id) active!.kill();
    await rm(dir(r.id), { recursive: true, force: true });
  }
}
route("POST", "/api/media/:id/favourite", async (c) => {
  const u = need(c), r = mediaRow(c.params.id), on = !!(await json(c)).on;
  if (!r) throw new HttpError(404, "Video not found.");
  if (on) run("INSERT OR IGNORE INTO favourites VALUES (?,?)", u.id, r.id);
  else run("DELETE FROM favourites WHERE user_id=? AND media_id=?", u.id, r.id);
  send(c.res, 200, {});
});

route("GET", "/m/:exp/:sig/:id/(?<file>original\\.\\w+|poster\\.jpg|hls/[\\w./]+)", async (c) => {
  const { exp, sig, id } = c.params, file = c.url.pathname.split("/").slice(5).join("/");
  const want = Buffer.from(sign(id, exp)), got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got) || Number(exp) < Date.now() || file.includes("..")) throw new HttpError(403, "This video link has expired. Refresh the page.");
  if (!(await sendFile(c, path.join(dir(id), file), {
    "Cache-Control": `public, max-age=${file.endsWith(".jpg") ? 3600 : 43200}`, "Access-Control-Allow-Origin": "*",
  }))) throw new HttpError(404, "Video not found.");
});

/* Images for chat, profiles and room backgrounds. */
function sniff(b: Buffer) {
  if (b.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) return ".png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return ".jpg";
  if (/^GIF8[79]a/.test(b.toString("latin1", 0, 6))) return ".gif";
  if (b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return ".webp";
  return null;
}
route("POST", "/api/images", async (c) => {
  const u = need(c);
  limit("img:" + u.id, 120, 3600_000);
  const b = await readBody(c.req, 10 * 1024 * 1024), ext = sniff(b);
  if (!ext) throw new HttpError(400, "Use a JPG, PNG, GIF or WebP image.");
  const name = newId() + ext;
  await writeFile(path.join(config.dataDir, "images", name), b);
  send(c.res, 201, { url: "/i/" + name });
});
export const isImage = (s: unknown): s is string => typeof s === "string" && /^\/i\/[\w-]{22}\.(png|jpg|gif|webp)$/.test(s) && existsSync(path.join(config.dataDir, "images", s.slice(3)));
route("GET", "/i/:name", async (c) => {
  if (!/^[\w-]{22}\.(png|jpg|gif|webp)$/.test(c.params.name) || !(await sendFile(c, path.join(config.dataDir, "images", c.params.name), { "Cache-Control": "private, max-age=31536000, immutable" }))) throw new HttpError(404, "Image not found.");
});

/* Processing: one video at a time, so a transcode never starves live rooms. */
const FORMATS = "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,mpegts,flv,ogg";
// Uploads are untrusted: only plain containers, and only local files, may be opened.
const SAFE = ["-protocol_whitelist", "file", "-format_whitelist", FORMATS];
const queue: string[] = [];
let active: { id: string; kill: () => void } | null = null;
function enqueue(id: string) { queue.push(id); void next(); }
async function next() {
  if (active || !queue.length) return;
  const id = queue.shift()!;
  active = { id, kill: () => {} };
  try { if (mediaRow(id)) await processVideo(id); }
  catch (e) {
    console.error("Processing failed", id, String(e).slice(0, 600));
    const ok = mediaRow(id)?.original_ok;
    run("UPDATE media SET status=?, error=? WHERE id=?", ok ? "ready" : "failed", ok ? null : "This file couldn't be read as a video. Try exporting it as MP4.", id);
    tell(id);
  }
  active = null;
  void next();
}
function exec(cmd: string, args: string[], cwd: string, onLine?: (l: string) => void): Promise<string> {
  return new Promise((ok, fail) => {
    const p = spawn(cmd, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    if (active) active.kill = () => p.kill("SIGKILL");
    let out = "", err = "";
    p.stdout.on("data", (d) => { if (onLine) String(d).split("\n").forEach(onLine); else out += d; });
    p.stderr.on("data", (d) => { err = (err + d).slice(-3000); });
    p.on("error", fail);
    p.on("close", (code) => (code === 0 ? ok(out) : fail(new Error(`${cmd} ${code}: ${err}`))));
  });
}
async function processVideo(id: string) {
  const r = mediaRow(id)!, cwd = dir(id), input = "original" + r.ext;
  const info = JSON.parse(await exec("ffprobe", ["-v", "error", ...SAFE, "-show_format", "-show_streams", "-of", "json", input], cwd));
  const v = info.streams.find((s: any) => s.codec_type === "video" && !s.disposition?.attached_pic), a = info.streams.find((s: any) => s.codec_type === "audio");
  if (!v) throw new Error("no video stream");
  const duration = Number(info.format.duration) || 0;
  const mp4 = [".mp4", ".m4v", ".mov"].includes(r.ext);
  const plays = (mp4 && v.codec_name === "h264" && /^yuvj?420p$/.test(v.pix_fmt || "") && (!a || ["aac", "mp3"].includes(a.codec_name))) ||
    (r.ext === ".webm" && ["vp8", "vp9", "av1"].includes(v.codec_name) && (!a || ["opus", "vorbis"].includes(a.codec_name)));
  run("UPDATE media SET duration=?, original_ok=? WHERE id=?", duration, plays ? 1 : 0, id);
  tell(id); // Watchable from the original straight away when the format allows.

  await exec("ffmpeg", ["-v", "error", "-y", ...SAFE, "-ss", String(duration * 0.15), "-i", input, "-frames:v", "1", "-vf", "scale=640:-2", "-q:v", "4", "poster.jpg"], cwd)
    .then(() => run("UPDATE media SET has_poster=1 WHERE id=?", id), () => {});
  tell(id);

  const turned = Math.abs(Number(v.side_data_list?.find((s: any) => s.rotation)?.rotation || 0)) % 180 === 90;
  const height = turned ? v.width : v.height;
  const all4 = [[1080, 5000], [720, 2800], [480, 1200], [270, 450]];
  const rungs = all4.filter(([h]) => h <= height + 40);
  if (!rungs.length) rungs.push([height - (height % 2), 450]);
  await mkdir(path.join(cwd, "hls"), { recursive: true });
  const args = ["-v", "error", "-y", "-nostats", "-progress", "pipe:1", ...SAFE, "-i", input];
  const split = `[0:${v.index}]split=${rungs.length}${rungs.map((_, i) => `[s${i}]`).join("")};` + rungs.map(([h], i) => `[s${i}]scale=-2:${h},format=yuv420p[v${i}]`).join(";");
  args.push("-filter_complex", split);
  rungs.forEach(([, k], i) => {
    args.push("-map", `[v${i}]`, `-c:v:${i}`, "libx264", `-b:v:${i}`, `${k}k`, `-maxrate:v:${i}`, `${Math.round(k * 1.2)}k`, `-bufsize:v:${i}`, `${k * 2}k`);
    if (a) args.push("-map", `0:${a.index}`, `-c:a:${i}`, "aac", `-b:a:${i}`, k > 1000 ? "160k" : "96k");
  });
  // Keyframes every 4 s in every version, so quality switches are seamless and seeks land fast.
  args.push("-preset", "veryfast", "-ac", "2", "-sc_threshold", "0", "-force_key_frames", "expr:gte(t,n_forced*4)",
    "-f", "hls", "-hls_time", "4", "-hls_playlist_type", "vod", "-hls_segment_type", "fmp4", "-hls_flags", "independent_segments",
    "-master_pl_name", "master.m3u8", "-hls_segment_filename", "hls/v%v/s%05d.m4s", "-hls_fmp4_init_filename", "init.mp4",
    "-var_stream_map", rungs.map((_, i) => (a ? `v:${i},a:${i}` : `v:${i}`)).join(" "), "hls/v%v/index.m3u8");
  let last = 0;
  await exec("ffmpeg", args, cwd, (l) => {
    const m = /^out_time_us=(\d+)/.exec(l);
    if (!m || !duration || Date.now() - last < 1000) return;
    last = Date.now();
    run("UPDATE media SET progress=? WHERE id=?", Math.min(0.99, Number(m[1]) / 1e6 / duration), id);
    tell(id);
  });
  if (!mediaRow(id)) return;
  run("UPDATE media SET status='ready', progress=1, has_hls=1 WHERE id=?", id);
  tell(id);
}
export async function resumeProcessing() {
  for (const r of all("SELECT id FROM media WHERE status='processing'")) enqueue(r.id);
  for (const r of all("SELECT id FROM media WHERE status='uploading' AND created_at<?", Date.now() - 3 * 86400_000)) {
    run("DELETE FROM media WHERE id=?", r.id);
    await rm(dir(r.id), { recursive: true, force: true });
  }
}
