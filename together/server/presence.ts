import type { WebSocket } from "ws";

export type Conn = { ws: WebSocket; userId: string; session: string; roomId: string | null; tab: string; alive: number; tokens: number; seq: number };
const byUser = new Map<string, Set<Conn>>();

export const isOnline = (id: string) => !!byUser.get(id)?.size;
export function sendTo(c: Conn, m: object) { if (c.ws.readyState === 1) c.ws.send(JSON.stringify(m)); }
export function sendUser(id: string, m: object) { for (const c of byUser.get(id) || []) sendTo(c, m); }
/** Returns true if this is the person's first open connection. */
export function add(c: Conn) {
  let s = byUser.get(c.userId);
  if (!s) byUser.set(c.userId, (s = new Set()));
  s.add(c);
  return s.size === 1;
}
export function remove(c: Conn) {
  const s = byUser.get(c.userId);
  s?.delete(c);
  if (s && !s.size) { byUser.delete(c.userId); return true; }
  return false;
}
export function closeSockets(id: string, session?: string) {
  for (const c of [...(byUser.get(id) || [])]) if (!session || c.session === session) c.ws.close(4401, "signed out");
}
