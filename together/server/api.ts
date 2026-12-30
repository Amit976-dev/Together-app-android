import { checkPassword, need, partnerOf, pub, self, userFrom } from "./auth.ts";
import { config } from "./config.ts";
import { all, get, newCode, newId, run, tx } from "./db.ts";
import { HttpError, json, limit, route, send, str } from "./http.ts";
import { deleteFilesOf, isImage, mediaRow, toMedia, canUse } from "./media.ts";
import { closeSockets, sendUser } from "./presence.ts";

const features = { google: !!config.google, gifs: !!config.giphy, email: !!config.resend };
route("GET", "/api/me", (c) => {
  const u = userFrom(c.req), p = u && partnerOf(u.id);
  send(c.res, 200, {
    user: u ? self(u) : null, partner: p ? { ...pub(p), since: p.since } : null, features,
    notifications: u ? all("SELECT id, text, room_id roomId, seen, at FROM notifications WHERE user_id=? ORDER BY at DESC LIMIT 20", u.id) : [],
  });
});
route("PATCH", "/api/me", async (c) => {
  const u = need(c), b = await json(c);
  if (b.name !== undefined) run("UPDATE users SET name=? WHERE id=?", str(b.name, "Name", 40), u.id);
  if (b.avatar !== undefined) {
    if (b.avatar !== null && !isImage(b.avatar)) throw new HttpError(400, "Upload the picture first.");
    run("UPDATE users SET avatar=? WHERE id=?", b.avatar, u.id);
  }
  const p = partnerOf(u.id);
  if (p) sendUser(p.id, { t: "couple" });
  send(c.res, 200, { user: self(get("SELECT * FROM users WHERE id=?", u.id)!) });
});
route("DELETE", "/api/me", async (c) => {
  const u = need(c), b = await json(c);
  limit("del:" + u.id, 5, 900_000);
  if (u.password ? !(await checkPassword(String(b.password || ""), u.password)) : b.email !== u.email) throw new HttpError(400, u.password ? "That password isn't right." : "Type your email address to confirm.");
  const p = partnerOf(u.id);
  await deleteFilesOf(u.id);
  closeSockets(u.id);
  run("DELETE FROM users WHERE id=?", u.id);
  if (p) sendUser(p.id, { t: "couple" });
  send(c.res, 200, {});
});
route("POST", "/api/notifications/seen", (c) => { run("UPDATE notifications SET seen=1 WHERE user_id=?", need(c).id); send(c.res, 200, {}); });

/* Couples */
route("POST", "/api/invite", (c) => {
  const u = need(c);
  if (partnerOf(u.id)) throw new HttpError(409, "You're already connected with a partner.");
  let r = get("SELECT * FROM invites WHERE user_id=? AND expires_at>?", u.id, Date.now() + 86400_000);
  if (!r) {
    r = { code: newCode(8), expires_at: Date.now() + 7 * 86400_000 };
    run("INSERT INTO invites VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET code=excluded.code, expires_at=excluded.expires_at", r.code, u.id, r.expires_at);
  }
  send(c.res, 200, { code: r.code, expiresAt: r.expires_at });
});
const invite = (code: string) => {
  const r = get("SELECT u.* FROM invites i JOIN users u ON u.id=i.user_id WHERE i.code=? AND i.expires_at>?", code.toUpperCase().replace(/[^A-Z0-9]/g, ""), Date.now());
  if (!r) throw new HttpError(404, "That invitation has expired or was already used. Ask for a new one.");
  return r;
};
route("GET", "/api/invite/:code", (c) => { limit("inv:" + need(c).id, 30, 600_000); send(c.res, 200, { from: pub(invite(c.params.code)) }); });
route("POST", "/api/invite/:code/accept", (c) => {
  const u = need(c);
  limit("inv:" + u.id, 30, 600_000);
  const from = invite(c.params.code);
  if (from.id === u.id) throw new HttpError(400, "That's your own invitation. Send it to your partner.");
  tx(() => {
    if (partnerOf(u.id) || partnerOf(from.id)) throw new HttpError(409, "One of you is already connected with a partner.");
    const t = Date.now();
    run("INSERT INTO couples VALUES (?,?,?),(?,?,?)", u.id, from.id, t, from.id, u.id, t);
    run("DELETE FROM invites WHERE user_id IN (?,?)", u.id, from.id);
  });
  for (const x of [u.id, from.id]) sendUser(x, { t: "couple" });
  send(c.res, 200, { partner: pub(from) });
});
route("DELETE", "/api/partner", (c) => {
  const u = need(c), p = partnerOf(u.id);
  if (p) { run("DELETE FROM couples WHERE user_id IN (?,?)", u.id, p.id); sendUser(p.id, { t: "couple" }); }
  send(c.res, 200, {});
});

/* Watchlist, history, stats */
const pair = (id: string) => [id, partnerOf(id)?.id ?? ""] as const;
route("GET", "/api/watchlist", (c) => send(c.res, 200, { items: all("SELECT id, user_id userId, title, done FROM watchlist WHERE user_id IN (?,?) ORDER BY done, created_at DESC", ...pair(need(c).id)) }));
route("POST", "/api/watchlist", async (c) => {
  const u = need(c), title = str((await json(c)).title, "Title", 120), id = newId();
  run("INSERT INTO watchlist (id,user_id,title,created_at) VALUES (?,?,?,?)", id, u.id, title, Date.now());
  send(c.res, 201, { item: { id, userId: u.id, title, done: 0 } });
});
route("PATCH", "/api/watchlist/:id", async (c) => { const u = need(c), d = !!(await json(c)).done; run("UPDATE watchlist SET done=? WHERE id=? AND user_id IN (?,?)", +d, c.params.id, ...pair(u.id)); send(c.res, 200, {}); });
route("DELETE", "/api/watchlist/:id", (c) => { run("DELETE FROM watchlist WHERE id=? AND user_id IN (?,?)", c.params.id, ...pair(need(c).id)); send(c.res, 200, {}); });

function history(userId: string, n: number) {
  return all(`SELECT room_id roomId, item, title, genre, duration, position, seconds, together, at FROM history WHERE user_id=? AND seconds>=5 ORDER BY at DESC LIMIT ?`, userId, n).map((h) => {
    const m = h.item !== "screen" ? mediaRow(h.item) : null;
    return { ...h, media: m && canUse(m, userId) ? toMedia(m, userId) : null };
  });
}
route("GET", "/api/history", (c) => send(c.res, 200, { history: history(need(c).id, 200) }));
route("DELETE", "/api/history", (c) => { run("DELETE FROM history WHERE user_id=?", need(c).id); send(c.res, 200, {}); });

route("GET", "/api/dashboard", (c) => {
  const u = need(c), p = partnerOf(u.id), pid = p?.id ?? "";
  const t = get("SELECT COALESCE(SUM(together),0) s FROM history WHERE user_id=? AND partner_id=?", u.id, pid)!;
  // A title counts once you've shared half of it, or ten minutes if it's long.
  const titles = all("SELECT item, title, genre, SUM(together) s, MAX(duration) d, MAX(at) at FROM history WHERE user_id=? AND partner_id=? AND item<>'screen' GROUP BY item HAVING s>=MIN(600, COALESCE(d,1200)/2) ORDER BY at DESC", u.id, pid);
  const genre = get("SELECT genre, SUM(together) s FROM history WHERE user_id=? AND partner_id=? AND genre IS NOT NULL GROUP BY genre ORDER BY s DESC LIMIT 1", u.id, pid);
  const seen = new Set<string>();
  send(c.res, 200, {
    recent: history(u.id, 30).filter((h: any) => !seen.has(h.item) && seen.add(h.item)).slice(0, 8),
    favourites: all("SELECT m.*, COUNT(*) n FROM favourites f JOIN media m ON m.id=f.media_id WHERE f.user_id IN (?,?) GROUP BY m.id ORDER BY n DESC, m.title LIMIT 12", u.id, pid).filter((m) => canUse(m, u.id)).map((m) => ({ media: toMedia(m, u.id), both: m.n === 2 })),
    rooms: all("SELECT r.id, r.name, r.theme, r.created_at createdAt, r.host_id=? mine FROM rooms r JOIN room_members m ON m.room_id=r.id WHERE m.user_id=? AND m.removed=0 AND r.ended_at IS NULL ORDER BY r.created_at DESC LIMIT 5", u.id, u.id),
    stats: { titles: titles.length, seconds: t.s, genre: genre?.genre ?? null, recent: titles.slice(0, 3).map((x) => x.title) },
  });
});

route("GET", "/api/gifs", async (c) => {
  const u = need(c);
  if (!config.giphy) throw new HttpError(404, "GIF search isn't set up.");
  limit("gif:" + u.id, 100, 3600_000);
  const q = (c.url.searchParams.get("q") || "").slice(0, 50);
  const r = await fetch(`https://api.giphy.com/v1/gifs/${q ? "search" : "trending"}?` + new URLSearchParams({ api_key: config.giphy, q, limit: "18", rating: "pg-13" }));
  if (!r.ok) throw new HttpError(502, "GIF search isn't answering. Try again soon.");
  const d = (await r.json()) as any;
  send(c.res, 200, { gifs: d.data.map((g: any) => ({ url: g.images.fixed_height.url, alt: g.title })) });
});
