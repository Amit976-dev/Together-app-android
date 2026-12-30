import { Clock } from "../../shared/sync.ts";

type Listener = (m: any) => void;
/** One WebSocket for the whole app: presence, notifications, sync, chat and call set-up. */
class Socket {
  clock = new Clock();
  open = false;
  private ws: WebSocket | null = null;
  private listeners = new Set<Listener>();
  private wanted = false;
  private tries = 0;
  private lastPong = 0;
  private retry = 0;
  private beat = 0;

  on(f: Listener) { this.listeners.add(f); return () => { this.listeners.delete(f); }; }
  private emit(m: any) { for (const f of [...this.listeners]) f(m); }
  send(m: object) { if (this.ws?.readyState === 1) { this.ws.send(JSON.stringify(m)); return true; } return false; }
  start() {
    if (this.wanted) return;
    this.wanted = true;
    addEventListener("online", this.now); addEventListener("offline", this.drop);
    document.addEventListener("visibilitychange", this.now);
    this.connect();
  }
  stop() {
    this.wanted = false;
    removeEventListener("online", this.now); removeEventListener("offline", this.drop);
    document.removeEventListener("visibilitychange", this.now);
    clearTimeout(this.retry); this.ws?.close();
  }
  private now = () => { if (this.wanted && !this.open && document.visibilityState === "visible") { this.tries = 0; this.connect(); } };
  private drop = () => this.lost(this.ws);
  private lost(ws: WebSocket | null) {
    if (!ws || ws !== this.ws) return;
    this.ws = null;
    clearInterval(this.beat);
    ws.onclose = ws.onmessage = ws.onopen = null; ws.close();
    if (this.open) { this.open = false; this.emit({ t: "offline" }); }
    if (!this.wanted) return;
    // Back off with some randomness, so both people don't retry in lockstep.
    clearTimeout(this.retry);
    this.retry = window.setTimeout(() => this.connect(), Math.min(8000, 250 * 2 ** this.tries++) * (0.7 + Math.random() * 0.6));
  }
  private connect() {
    clearTimeout(this.retry);
    if (this.ws) return;
    const ws = (this.ws = new WebSocket(location.origin.replace(/^http/, "ws") + "/ws"));
    const giveUp = setTimeout(() => { if (ws.readyState === 0) this.lost(ws); }, 8000);
    ws.onopen = () => {
      clearTimeout(giveUp);
      this.open = true; this.tries = 0; this.lastPong = Date.now(); this.clock.reset();
      let n = 0;
      const ping = () => {
        if (Date.now() - this.lastPong > 11_000) return this.lost(ws);
        // Five quick pings to settle the clock, then one every 3 s as a heartbeat.
        if (n++ < 5 || n % 6 === 0) this.send({ t: "ping", c: Date.now() });
      };
      ping(); this.beat = window.setInterval(ping, 500);
      this.emit({ t: "online" });
    };
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.t === "pong") { this.lastPong = Date.now(); this.clock.add(m.c, m.s, Date.now()); return; }
      this.emit(m);
    };
    ws.onclose = (e) => {
      clearTimeout(giveUp);
      if (e.code === 4401) { this.wanted = false; this.open = false; this.ws = null; clearInterval(this.beat); this.emit({ t: "signed-out" }); }
      else this.lost(ws);
    };
  }
}
export const socket = new Socket();
