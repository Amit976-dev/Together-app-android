import type { IncomingMessage } from "node:http";
import { createHmac } from "node:crypto";
import type { WebSocket } from "ws";
import { positionAt } from "../shared/sync.ts";
import type { Member, Message, Perms, Playback, RoomSnapshot } from "../shared/types.ts";
import { need, partnerOf, pub, sessionHash } from "./auth.ts";
import { config } from "./config.ts";
import { all, get, newCode, newId, run, tx, type Row } from "./db.ts";
import { HttpError, json, limit, route, send, str } from "./http.ts";
import { canUse, isImage, mediaRow, onMediaChange, toMedia } from "./media.ts";
import * as presence from "./presence.ts";
import { pushTo } from "./push.ts";
import type { Conn } from "./presence.ts";

type Room = {
  id: string; name: string; hostId: string; theme: string; background: string | null; perms: Perms;
  members: Map<string, Member>; conns: Map<string, Conn>; pb: Playback; sharing: string | null;
  countdownAt: number | null; countdownTimer?: NodeJS.Timeout; holds: Map<string, NodeJS.Timeout>; holdBan: Map<string, number>;
  dirty: boolean; tickAt: number; pushedAt: number;
};
const rooms = new Map<string, Room>();
export const THEMES = ["velvet", "rooftop", "candle", "snow"];
const LEAD = 200;            // start both players this many ms ahead, so the slower link isn't late
const MAX_HOLD = 15_000;     // longest one person's buffering may pause the other
const emptyPlayback = (): Playback => ({ mediaId: null, playing: false, position: 0, rate: 1, at: Date.now(), seq: 0, by: null, waitingFor: [] });

function load(id: string): Room | null {
  const live = rooms.get(id);
  if (live) return live;
  const r = get("SELECT * FROM rooms WHERE id=? AND ended_at IS NULL", id);
  if (!r) return null;
  const room: Room = {
    id, name: r.name, hostId: r.host_id, theme: r.theme, background: r.background,
    perms: { partnerControl: !!r.partner_control, partnerShare: !!r.partner_share },
    members: new Map(), conns: new Map(), pb: { ...JSON.parse(r.playback), playing: false, waitingFor: [], at: Date.now() },
    sharing: null, countdownAt: null, holds: new Map(), holdBan: new Map(), dirty: false, tickAt: Date.now(), pushedAt: 0,
  };
  for (const m of all("SELECT u.* FROM room_members m JOIN users u ON u.id=m.user_id WHERE m.room_id=? AND m.removed=0", id)) addMember(room, m);
  rooms.set(id, room);
  return room;
}
function addMember(room: Room, u: Row) {
  room.members.set(u.id, { id: u.id, name: u.name, avatar: u.avatar, host: u.id === room.hostId, connected: false, tab: null, mic: false, cam: false });
}
function save(room: Room) {
  const p = { ...room.pb, position: positionAt(room.pb, Date.now()), at: Date.now(), waitingFor: [] };
  run("UPDATE rooms SET playback=? WHERE id=?", JSON.stringify(p), room.id);
  room.dirty = false;
}
function cast(room: Room, m: object, except?: string) { for (const [id, c] of room.conns) if (id !== except) presence.sendTo(c, m); }
const castMembers = (room: Room) => cast(room, { t: "members", members: [...room.members.values()] });
const toMessage = (r: Row): Message => ({ id: r.id, userId: r.user_id, kind: r.kind, body: r.body, at: r.at, reactions: JSON.parse(r.reactions) });

function snapshot(room: Room, userId: string): RoomSnapshot {
  const m = room.pb.mediaId ? mediaRow(room.pb.mediaId) : null;
  return {
    id: room.id, name: room.name, hostId: room.hostId, theme: room.theme, background: room.background, perms: room.perms,
    members: [...room.members.values()], playback: room.pb, media: m ? toMedia(m, userId) : null, sharing: room.sharing, countdownAt: room.countdownAt,
    messages: all("SELECT * FROM (SELECT * FROM messages WHERE room_id=? ORDER BY at DESC LIMIT 200) ORDER BY at", room.id).map(toMessage),
    reads: Object.fromEntries(all("SELECT user_id, last_read FROM room_members WHERE room_id=? AND last_read IS NOT NULL", room.id).map((r) => [r.user_id, r.last_read])),
  };
}

/** Every playback change goes through here: re-anchor the clock, bump the sequence, tell everyone. */
function setPlayback(room: Room, by: string | null, change: Partial<Playback>, type: string, lead = 0) {
  const now = Date.now();
  room.pb = { ...room.pb, position: positionAt(room.pb, now), ...change, at: now + lead, seq: room.pb.seq + 1, by };
  room.dirty = true;
  cast(room, { t: "pb", type, playback: room.pb });
}
function clearHolds(room: Room) { for (const t of room.holds.values()) clearTimeout(t); room.holds.clear(); }
function release(room: Room, userId: string) {
  const t = room.holds.get(userId);
  if (!t) return;
  clearTimeout(t); room.holds.delete(userId);
  setPlayback(room, null, { waitingFor: [...room.holds.keys()] }, "resume", room.holds.size ? 0 : LEAD);
}
function hold(room: Room, userId: string) {
  if (!room.pb.playing || room.holds.has(userId) || (room.holdBan.get(userId) || 0) > Date.now()) return;
  room.holds.set(userId, setTimeout(() => {
    room.holdBan.set(userId, Date.now() + 60_000); // Stop waiting; they'll catch up when their connection does.
    release(room, userId);
  }, MAX_HOLD));
  setPlayback(room, null, { waitingFor: [...room.holds.keys()] }, "hold");
}
function setMedia(room: Room, by: string, mediaId: string | null) {
  clearHolds(room);
  setPlayback(room, by, { mediaId, playing: false, position: 0, rate: 1, waitingFor: [] }, "load");
  const r = mediaId ? mediaRow(mediaId) : null;
  for (const [id, c] of room.conns) presence.sendTo(c, { t: "media-set", media: r ? toMedia(r, id) : null });
}
function endRoom(room: Room) {
  save(room);
  run("UPDATE rooms SET ended_at=? WHERE id=?", Date.now(), room.id);
  clearHolds(room); clearTimeout(room.countdownTimer);
  cast(room, { t: "ended" });
  for (const c of room.conns.values()) c.roomId = null;
  rooms.delete(room.id);
}
/** Someone's connection went away. The room, their seat and the playback position all stay. */
function disconnect(c: Conn) {
  const room = c.roomId && rooms.get(c.roomId);
  c.roomId = null;
  if (!room || room.conns.get(c.userId) !== c) return;
  room.conns.delete(c.userId);
  const m = room.members.get(c.userId);
  if (m) Object.assign(m, { connected: false, mic: false, cam: false });
  if (room.holds.has(c.userId)) release(room, c.userId);
  if (room.sharing === c.userId) {
    // A blip in the socket doesn't stop the peer-to-peer picture, so give it time to come back.
    setTimeout(() => { if (room.sharing === c.userId && !room.conns.has(c.userId)) { room.sharing = null; cast(room, { t: "share", userId: null }); } }, 12_000);
  }
  if (!room.conns.size) {
    if (room.pb.playing) setPlayback(room, null, { playing: false }, "pause");
    save(room);
  }
  castMembers(room);
}

function record(room: Room, seconds: number) {
  const now = Date.now(), here = [...room.conns.keys()], both = here.length === 2;
  const m = room.pb.playing && !room.pb.waitingFor.length && room.pb.mediaId ? mediaRow(room.pb.mediaId) : null;
  const item = room.sharing && both ? { id: "screen", title: `Screen share in ${room.name}`, genre: null, duration: null, position: 0 }
    : m ? { id: m.id, title: m.series ? `${m.series}: ${m.title}` : m.title, genre: m.genre, duration: m.duration, position: positionAt(room.pb, now) } : null;
  if (!item) return;
  for (const u of here) {
    run(`INSERT INTO history (user_id,room_id,item,title,genre,duration,position,seconds,together,partner_id,at) VALUES (?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT DO UPDATE SET title=excluded.title, genre=excluded.genre, duration=excluded.duration, position=excluded.position,
      seconds=seconds+excluded.seconds, together=together+excluded.together, partner_id=COALESCE(excluded.partner_id,partner_id), at=excluded.at`,
      u, room.id, item.id, item.title, item.genre, item.duration, item.position, seconds, both ? seconds : 0, here.find((x) => x !== u) ?? null, now);
  }
}
setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    record(room, Math.min(15, (now - room.tickAt) / 1000));
    room.tickAt = now;
    if (room.dirty || room.pb.playing) save(room);
    if (!room.conns.size && !room.pb.playing) rooms.delete(room.id);
  }
}, 5000).unref();
export function saveAll() { for (const r of rooms.values()) save(r); }
onMediaChange((r) => {
  for (const room of rooms.values()) if (room.pb.mediaId === r.id) for (const [id, c] of room.conns) presence.sendTo(c, { t: "media-update", media: toMedia(r, id) });
});

function join(c: Conn, id: string, tab: string) {
  const room = load(id), fail = (code: string, message: string) => presence.sendTo(c, { t: "join-error", code, message });
  if (!room) return fail("gone", "This watch party has ended, or the code is wrong.");
  if (c.roomId && c.roomId !== id) disconnect(c);
  const u = get("SELECT * FROM users WHERE id=?", c.userId)!;
  if (!room.members.has(u.id)) {
    if (get("SELECT 1 x FROM room_members WHERE room_id=? AND user_id=? AND removed=1", id, u.id)) return fail("removed", "The host removed you from this party.");
    if (room.members.size >= 2) return fail("full", "This room has two seats and both are taken.");
    run("INSERT INTO room_members (room_id,user_id,joined_at) VALUES (?,?,?)", id, u.id, Date.now());
    addMember(room, u);
  }
  const old = room.conns.get(u.id);
  if (old && old !== c) { old.roomId = null; if (old.tab !== tab) presence.sendTo(old, { t: "replaced" }); }
  room.conns.set(u.id, c);
  c.roomId = id; c.tab = tab;
  Object.assign(room.members.get(u.id)!, { connected: true, tab, name: u.name, avatar: u.avatar });
  room.holdBan.delete(u.id);
  presence.sendTo(c, { t: "room", room: snapshot(room, u.id), now: Date.now() });
  castMembers(room);
}

export function handle(c: Conn, m: any) {
  const now = Date.now();
  if (m.t === "ping") return presence.sendTo(c, { t: "pong", c: m.c, s: now });
  if (m.t === "join") return join(c, String(m.room).toUpperCase(), String(m.tab).slice(0, 40));
  const room = c.roomId ? rooms.get(c.roomId) : null, me = room?.members.get(c.userId);
  if (!room || !me) return;
  const host = me.host, other = [...room.members.keys()].find((x) => x !== c.userId);
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  switch (m.t) {
    case "leave": return disconnect(c);
    case "pb": {
      if (!host && !room.perms.partnerControl) return presence.sendTo(c, { t: "pb", type: "denied", playback: room.pb });
      if (m.roomId !== room.id || m.userId !== c.userId || !(m.seq > c.seq)) return; // stale or misaddressed
      c.seq = m.seq;
      if (m.type === "load") {
        const r = m.mediaId ? mediaRow(String(m.mediaId)) : null;
        if (m.mediaId && !(r && (room.members.has(r.owner_id) || canUse(r, c.userId)))) return;
        return setMedia(room, c.userId, r?.id ?? null);
      }
      if (!room.pb.mediaId) return;
      const pos = Math.max(0, Math.min(num(m.position) ?? 0, 1e6));
      if (m.type === "play" && !room.pb.playing) { room.holdBan.clear(); setPlayback(room, c.userId, { playing: true }, "play", LEAD); }
      if (m.type === "pause" && room.pb.playing) { clearHolds(room); setPlayback(room, c.userId, { playing: false, waitingFor: [] }, "pause"); }
      if (m.type === "seek") { clearHolds(room); setPlayback(room, c.userId, { position: pos, waitingFor: [] }, "seek"); }
      if (m.type === "rate" && [0.5, 0.75, 1, 1.25, 1.5, 2].includes(m.rate)) setPlayback(room, c.userId, { rate: m.rate }, "rate");
      return;
    }
    case "status": {
      if (m.seq === room.pb.seq || !m.buffering) m.buffering ? hold(room, c.userId) : release(room, c.userId);
      return cast(room, { t: "status", userId: c.userId, position: num(m.position) ?? 0, buffering: !!m.buffering, rtt: num(m.rtt) ?? 0 }, c.userId);
    }
    case "ended": // film finished: settle both players at the end
      if (room.pb.playing && m.seq === room.pb.seq) { clearHolds(room); setPlayback(room, null, { playing: false, waitingFor: [] }, "pause"); }
      return;
    case "countdown": {
      if ((!host && !room.perms.partnerControl) || room.countdownAt || room.pb.playing || !room.pb.mediaId) return;
      room.countdownAt = now + 3500;
      cast(room, { t: "countdown", at: room.countdownAt });
      room.countdownTimer = setTimeout(() => { room.countdownAt = null; if (!room.pb.playing) setPlayback(room, c.userId, { playing: true }, "play"); }, 3500);
      return;
    }
    case "chat": {
      const kind = m.kind, ok = kind === "text" ? typeof m.body === "string" && m.body.trim() && m.body.length <= 2000
        : kind === "image" ? isImage(m.body) : kind === "gif" ? isImage(m.body) || /^https:\/\/media\d*\.giphy\.com\/[\w./?=&%-]+$/.test(m.body) : false;
      if (!ok) return;
      const id = newId();
      run("INSERT INTO messages (id,room_id,user_id,kind,body,at) VALUES (?,?,?,?,?,?)", id, room.id, c.userId, kind, m.body, now);
      run("UPDATE room_members SET last_read=? WHERE room_id=? AND user_id=?", id, room.id, c.userId);
      if (other && !room.conns.has(other) && now - room.pushedAt > 60_000) {
        room.pushedAt = now;
        void pushTo(other, { title: me.name, body: kind === "text" ? m.body.slice(0, 160) : "Sent a picture", url: `/room/${room.id}`, tag: room.id });
      }
      return cast(room, { t: "chat", message: { id, userId: c.userId, kind, body: m.body, at: now, reactions: {}, cid: String(m.cid || "").slice(0, 40) } });
    }
    case "react": {
      const r = get("SELECT * FROM messages WHERE id=? AND room_id=?", String(m.id), room.id), e = String(m.emoji);
      if (!r || !e || e.length > 12) return;
      const x: Record<string, string[]> = JSON.parse(r.reactions), had = x[e]?.includes(c.userId);
      // One reaction per person per message; choosing it again removes it.
      for (const k of Object.keys(x)) { x[k] = x[k].filter((u) => u !== c.userId); if (!x[k].length) delete x[k]; }
      if (!had) x[e] = [...(x[e] || []), c.userId];
      run("UPDATE messages SET reactions=? WHERE id=?", JSON.stringify(x), r.id);
      return cast(room, { t: "react", id: r.id, reactions: x });
    }
    case "read":
      if (!get("SELECT 1 x FROM messages WHERE id=? AND room_id=?", String(m.id), room.id)) return;
      run("UPDATE room_members SET last_read=? WHERE room_id=? AND user_id=?", m.id, room.id, c.userId);
      return cast(room, { t: "read", userId: c.userId, id: m.id }, c.userId);
    case "typing": return cast(room, { t: "typing", userId: c.userId, on: !!m.on }, c.userId);
    case "emoji": return typeof m.e === "string" && m.e.length <= 12 ? cast(room, { t: "emoji", userId: c.userId, e: m.e }, c.userId) : undefined;
    case "call":
      Object.assign(me, { mic: !!m.mic, cam: !!m.cam });
      return castMembers(room);
    case "signal": {
      const peer = other && room.conns.get(other);
      if (peer && peer.tab === m.to) presence.sendTo(peer, { t: "signal", from: c.tab, data: m.data });
      return;
    }
    case "share":
      if (m.on) {
        if (!host && !room.perms.partnerShare) return presence.sendTo(c, { t: "share", userId: room.sharing, denied: true });
        if (room.sharing && room.sharing !== c.userId) return presence.sendTo(c, { t: "share", userId: room.sharing, denied: true });
        room.sharing = c.userId;
        clearHolds(room);
        if (room.pb.playing) setPlayback(room, c.userId, { playing: false, waitingFor: [] }, "pause");
      } else if (room.sharing === c.userId || host) room.sharing = null;
      return cast(room, { t: "share", userId: room.sharing });
    case "theme":
      if (!host) return;
      if (THEMES.includes(m.theme)) room.theme = m.theme;
      if (m.background === null || isImage(m.background)) room.background = m.background;
      run("UPDATE rooms SET theme=?, background=? WHERE id=?", room.theme, room.background, room.id);
      return cast(room, { t: "theme", theme: room.theme, background: room.background });
    case "perms":
      if (!host) return;
      room.perms = { partnerControl: !!m.partnerControl, partnerShare: !!m.partnerShare };
      run("UPDATE rooms SET partner_control=?, partner_share=? WHERE id=?", +room.perms.partnerControl, +room.perms.partnerShare, room.id);
      if (!room.perms.partnerShare && room.sharing && room.sharing !== room.hostId) { room.sharing = null; cast(room, { t: "share", userId: null }); }
      return cast(room, { t: "perms", perms: room.perms });
    case "remove": {
      if (!host || !other) return;
      const pc = room.conns.get(other);
      run("UPDATE room_members SET removed=1 WHERE room_id=? AND user_id=?", room.id, other);
      if (pc) { presence.sendTo(pc, { t: "removed" }); disconnect(pc); }
      if (room.sharing === other) { room.sharing = null; cast(room, { t: "share", userId: null }); }
      room.members.delete(other);
      return castMembers(room);
    }
    case "end": return host ? endRoom(room) : undefined;
  }
}

function notifyPartner(userId: string, online: boolean) {
  const p = partnerOf(userId);
  if (p) presence.sendUser(p.id, { t: "presence", userId, online });
}
export function connect(ws: WebSocket, req: IncomingMessage, user: Row) {
  const c: Conn = { ws, userId: user.id, session: sessionHash(req), roomId: null, tab: "", alive: Date.now(), tokens: 200, seq: 0 };
  if (presence.add(c)) notifyPartner(user.id, true);
  ws.on("message", (raw, binary) => {
    const now = Date.now();
    c.tokens = Math.min(200, c.tokens + ((now - c.alive) / 1000) * 50);
    c.alive = now;
    if (binary || --c.tokens < 0) return;
    let m: any;
    try { m = JSON.parse(String(raw)); } catch { return; }
    if (m && typeof m === "object") try { handle(c, m); } catch (e) { console.error("ws", m.t, e); }
  });
  ws.on("error", () => {});
  ws.on("close", () => { disconnect(c); if (presence.remove(c)) notifyPartner(user.id, false); });
  // Browsers ping every few seconds; silence means the line is dead even if TCP hasn't noticed.
  const t = setInterval(() => { if (Date.now() - c.alive > 25_000) ws.terminate(); }, 5000);
  ws.on("close", () => clearInterval(t));
}

/* HTTP side of rooms */
route("POST", "/api/rooms", async (c) => {
  const u = need(c), b = await json(c);
  limit("room:" + u.id, 60, 3600_000);
  const m = b.mediaId ? mediaRow(String(b.mediaId)) : null;
  if (b.mediaId && (!m || !canUse(m, u.id))) throw new HttpError(404, "Video not found.");
  let id = newCode(6);
  while (get("SELECT 1 x FROM rooms WHERE id=?", id)) id = newCode(6);
  const name = str(b.name || `${u.name}'s movie night`, "Room name", 60), p = partnerOf(u.id);
  const start = m && Number(b.position) > 0 ? Number(b.position) : 0;
  tx(() => {
    run("INSERT INTO rooms (id,name,host_id,theme,playback,created_at) VALUES (?,?,?,?,?,?)", id, name, u.id, THEMES.includes(b.theme) ? b.theme : "velvet", JSON.stringify({ ...emptyPlayback(), mediaId: m?.id ?? null, position: start }), Date.now());
    run("INSERT INTO room_members (room_id,user_id,joined_at) VALUES (?,?,?)", id, u.id, Date.now());
    if (b.notify && p) run("INSERT INTO notifications (id,user_id,text,room_id,at) VALUES (?,?,?,?,?)", newId(), p.id, `${u.name} saved you a seat for ${name}.`, id, Date.now());
  });
  if (b.notify && p) void pushTo(p.id, { title: "It's movie night", body: `${u.name} saved you a seat for ${name}.`, url: `/room/${id}`, tag: id });
  if (b.notify && p) presence.sendUser(p.id, { t: "notify", text: `${u.name} saved you a seat for ${name}.`, roomId: id });
  send(c.res, 201, { id });
});
route("GET", "/api/rooms/:id", (c) => {
  const u = need(c);
  limit("code:" + u.id, 60, 600_000); // slows down guessing codes
  const r = get("SELECT * FROM rooms WHERE id=? AND ended_at IS NULL", c.params.id.toUpperCase());
  if (!r) throw new HttpError(404, "No open watch party has that code. Check it with your partner.");
  const members = all("SELECT u.* , m.removed FROM room_members m JOIN users u ON u.id=m.user_id WHERE m.room_id=?", r.id);
  const mine = members.find((m) => m.id === u.id), seated = members.filter((m) => !m.removed);
  if (mine?.removed) throw new HttpError(403, "The host removed you from this party.");
  if (!mine && seated.length >= 2) throw new HttpError(403, "This room has two seats and both are taken.");
  send(c.res, 200, { room: { id: r.id, name: r.name, theme: r.theme, host: pub(seated.find((m) => m.id === r.host_id)!) } });
});
/** Other episodes of what's playing, for whichever of the two people is choosing. */
route("GET", "/api/rooms/:id/episodes", (c) => {
  const u = need(c), room = rooms.get(c.params.id), r = room?.members.has(u.id) && room.pb.mediaId ? mediaRow(room.pb.mediaId) : null;
  const rows = r?.series ? all("SELECT * FROM media WHERE owner_id=? AND series=? AND status IN ('ready','processing') ORDER BY season, episode, created_at", r.owner_id, r.series) : [];
  send(c.res, 200, { episodes: rows.map((x) => toMedia(x, u.id)) });
});
route("GET", "/api/ice", (c) => {
  const u = need(c), ice: object[] = config.stun.length ? [{ urls: config.stun }] : [];
  if (config.turn) {
    // Short-lived TURN login (coturn "use-auth-secret"), so the shared secret never reaches a browser.
    const username = `${Math.floor(Date.now() / 1000) + 12 * 3600}:${u.id}`;
    ice.push({ urls: config.turn.urls, username, credential: createHmac("sha1", config.turn.secret).update(username).digest("base64") });
  }
  send(c.res, 200, { iceServers: ice });
});
