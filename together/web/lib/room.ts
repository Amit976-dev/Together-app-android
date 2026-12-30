import { positionAt, correct } from "../../shared/sync.ts";
import type { Media, Member, Message, Playback, PlaybackEvent, RoomSnapshot } from "../../shared/types.ts";
import { api } from "./api.ts";
import { HtmlPlayer, YouTubePlayer, type Player } from "./player.ts";
import { Peer, type NetStats } from "./rtc.ts";
import { prefs } from "./prefs.ts";
import { socket } from "./socket.ts";

export type RoomState = {
  phase: "joining" | "in" | "out"; out: string; room: RoomSnapshot | null; offline: boolean;
  media: Media | null; mediaError: string; playerReady: boolean; needsTap: boolean;
  typing: boolean; partnerStatus: { position: number; buffering: boolean; rtt: number; at: number } | null;
  mic: boolean; cam: boolean; localCall: MediaStream; localScreen: MediaStream | null;
  remoteCall: MediaStream | null; remoteScreen: MediaStream | null; streamRev: number;
  net: NetStats | null; peer: string; countdownAt: number | null; toast: { text: string; id: number } | null;
};
let eventSeq = Date.now(); // increases across the whole page, so the server can drop stale events

/** Everything that happens in a room, kept outside React so re-renders never touch playback. */
export class RoomClient {
  state: RoomState = {
    phase: "joining", out: "", room: null, offline: false, media: null, mediaError: "", playerReady: false, needsTap: false, typing: false, partnerStatus: null,
    mic: false, cam: false, localCall: new MediaStream(), localScreen: null, remoteCall: null, remoteScreen: null, streamRev: 0, net: null, peer: "new", countdownAt: null, toast: null,
  };
  player: Player | null = null;
  readonly me: string; readonly id: string;
  private tab = Math.random().toString(36).slice(2);
  private subs = new Set<() => void>(); private bursts = new Set<(e: string, mine: boolean) => void>();
  private peer: Peer | null = null; private peerTab = ""; private early: any[] = []; private ice: RTCIceServer[] = [];
  private offs: (() => void)[] = []; private tickTimer = 0; private startTimer = 0; private closed = false;
  private seekAt = 0; private seekCost = 0.1; private nudging = false; private stallFrom = 0; private said = false; private statusAt = 0; private starting = false;
  private slots: { video: HTMLVideoElement; yt: HTMLElement } | null = null; private loaded = "";
  private typingTimer = 0; private facing: "user" | "environment" = "user";

  constructor(id: string, me: string) { this.id = id; this.me = me; }
  subscribe = (f: () => void) => { this.subs.add(f); return () => { this.subs.delete(f); }; };
  get = () => this.state;
  set(p: Partial<RoomState>) { this.state = { ...this.state, ...p }; for (const f of this.subs) f(); }
  onBurst = (f: (e: string, mine: boolean) => void) => { this.bursts.add(f); return () => { this.bursts.delete(f); }; };
  say(text: string) { this.set({ toast: { text, id: Date.now() } }); }
  private patch(p: Partial<RoomSnapshot>) { if (this.state.room) this.set({ room: { ...this.state.room, ...p } }); }
  get partner(): Member | undefined { return this.state.room?.members.find((m) => m.id !== this.me); }
  get isHost() { return this.state.room?.hostId === this.me; }
  get canControl() { return this.isHost || !!this.state.room?.perms.partnerControl; }
  get canShare() { return this.isHost || !!this.state.room?.perms.partnerShare; }
  /** Where the film should be right now, by the server's clock. */
  target() { return this.state.room ? positionAt(this.state.room.playback, socket.clock.now()) : 0; }

  async start() {
    this.offs.push(socket.on((m) => this.receive(m)));
    this.ice = (await api("GET", "/api/ice").catch(() => ({ iceServers: [] }))).iceServers;
    if (this.closed) return;
    if (socket.open) this.join();
    this.tickTimer = window.setInterval(() => this.tick(), 250);
    const wake = () => this.tick();
    document.addEventListener("visibilitychange", wake);
    this.offs.push(() => document.removeEventListener("visibilitychange", wake), prefs.subscribe(() => this.usePrefs()));
  }
  private join() { socket.send({ t: "join", room: this.id, tab: this.tab }); }
  leave() {
    this.closed = true;
    socket.send({ t: "leave" });
    this.shut();
  }
  private shut() {
    for (const f of this.offs) f();
    this.offs = [];
    clearInterval(this.tickTimer); clearTimeout(this.startTimer);
    this.peer?.close(); this.peer = null; this.player?.destroy(); this.player = null;
    for (const s of [this.state.localCall, this.state.localScreen]) s?.getTracks().forEach((t) => t.stop());
    navigator.mediaSession?.setActionHandler?.("play", null);
  }
  private out(why: string) { this.closed = true; this.shut(); this.set({ phase: "out", out: why }); }

  private receive(m: any) {
    const s = this.state;
    switch (m.t) {
      case "online": return this.join();
      case "offline": return this.set({ offline: true });
      case "signed-out": return this.out("You've been signed out.");
      case "join-error": return this.out(m.message);
      case "ended": return this.out("The host ended this watch party.");
      case "removed": return this.out("The host removed you from this party.");
      case "replaced": return this.out("You opened this room somewhere else, so it closed here.");
      case "room": {
        const back = s.phase === "in";
        this.set({ phase: "in", room: m.room, media: m.room.media, offline: false, countdownAt: m.room.countdownAt });
        socket.send({ t: "call", mic: s.mic, cam: s.cam });
        if (back && s.localScreen && m.room.sharing !== this.me) socket.send({ t: "share", on: true });
        this.said = false;
        this.syncPeer(); this.openMedia(); this.apply();
        if (back) { this.peer?.heal(); this.say("You're back in sync."); }
        return;
      }
      case "members": {
        const before = this.partner;
        this.patch({ members: m.members });
        const p = this.partner;
        if (p?.connected && !before?.connected) this.say(`${p.name} is here.`);
        if (before?.connected && !p?.connected) this.say(`${before.name} lost connection. Their seat is saved.`);
        if (!p?.connected) this.set({ partnerStatus: null, typing: false });
        return this.syncPeer();
      }
      case "signal":
        if (m.from !== this.peerTab) { this.early.push(m); return; }
        return this.peer?.receive(m.data);
      case "pb": {
        if (!s.room || m.playback.seq < s.room.playback.seq) return; // arrived out of order
        this.patch({ playback: m.playback });
        if (m.type === "denied") this.say("The host has kept the controls for this one.");
        else if (m.playback.by && m.playback.by !== this.me) {
          const n = this.partner?.name || "Your partner";
          if (m.type === "pause") this.say(`${n} paused.`);
          if (m.type === "rate") this.say(`${n} set the speed to ${m.playback.rate}×.`);
        }
        return this.apply(m.type);
      }
      case "media-set": this.set({ media: m.media, mediaError: "" }); return this.openMedia();
      case "media-update": this.set({ media: { ...m.media, favourite: s.media?.favourite ?? m.media.favourite } }); return this.openMedia();
      case "status": return this.set({ partnerStatus: { position: m.position, buffering: m.buffering, rtt: m.rtt, at: performance.now() } });
      case "countdown": return this.set({ countdownAt: m.at });
      case "share":
        this.patch({ sharing: m.userId });
        if (m.userId && m.userId !== this.me) this.set({ remoteScreen: this.peer?.remoteScreen() ?? null });
        if (m.denied) { this.dropScreen(); this.say("Screen sharing isn't available to you right now."); }
        else if (m.userId !== this.me && s.localScreen) { this.dropScreen(); this.say("The host stopped your screen share."); }
        return;
      case "chat": {
        const list = s.room!.messages, i = m.message.cid ? list.findIndex((x) => x.id === m.message.cid) : -1;
        this.patch({ messages: i >= 0 ? list.with(i, m.message) : [...list, m.message] });
        if (m.message.userId !== this.me) this.set({ typing: false });
        return;
      }
      case "react": return this.patch({ messages: s.room!.messages.map((x) => (x.id === m.id ? { ...x, reactions: m.reactions } : x)) });
      case "read": return this.patch({ reads: { ...s.room!.reads, [m.userId]: m.id } });
      case "typing":
        clearTimeout(this.typingTimer);
        if (m.on) this.typingTimer = window.setTimeout(() => this.set({ typing: false }), 5000);
        return this.set({ typing: m.on });
      case "emoji": for (const f of this.bursts) f(m.e, false); return;
      case "theme": return this.patch({ theme: m.theme, background: m.background });
      case "perms":
        this.patch({ perms: m.perms });
        if (!this.isHost) this.say(m.perms.partnerControl ? "You can control the film now." : "The host is controlling the film now.");
        return;
    }
  }

  /* ---- Film ---- */
  attach(video: HTMLVideoElement, yt: HTMLElement) { this.slots = { video, yt }; this.openMedia(); }
  private openMedia() {
    const m = this.state.media;
    if (!this.slots || !this.state.room) return;
    if (this.loaded && this.loaded !== m?.id) { this.player?.destroy(); this.player = null; this.loaded = ""; this.set({ playerReady: false, needsTap: false }); }
    if (!m || this.loaded === m.id || !m.sources.length) return;
    this.loaded = m.id;
    const ev = {
      ready: () => {
        if (this.loaded !== m.id) return;
        this.player?.setVolume(prefs.get().volume);
        this.set({ playerReady: true });
        const d = this.player?.duration();
        if (d && !m.duration) api("POST", `/api/media/${m.id}/duration`, { duration: d }).catch(() => {});
        this.apply();
      },
      error: (mediaError: string) => { if (this.loaded === m.id) this.set({ mediaError }); },
    };
    this.player = m.kind === "youtube" ? new YouTubePlayer(this.slots.yt, m.sources[0].url, ev) : new HtmlPlayer(this.slots.video, m, ev);
  }
  /** A change from the server: act on it at once instead of waiting for the next tick. */
  private apply(type?: string) {
    const pb = this.state.room?.playback;
    if (!pb) return;
    if (pb.playing) this.set({ countdownAt: null });
    this.nudging = false; this.player?.setRate(pb.rate);
    if (type === "seek") this.seekAt = 0;
    clearTimeout(this.startTimer);
    const wait = pb.at - socket.clock.now();
    if (pb.playing && !pb.waitingFor.length && wait > 0) this.startTimer = window.setTimeout(() => this.tick(), wait);
    this.tick();
  }
  private jump(t: number) {
    const p = this.player!, from = performance.now();
    this.seekAt = from; this.nudging = false;
    p.seek(Math.max(0, t));
    const watch = () => { if (this.player !== p) return; if (p.starved()) return void setTimeout(watch, 30); this.seekCost = Math.min(1, (this.seekCost + (performance.now() - from) / 1000) / 2); };
    setTimeout(watch, 30);
  }
  /** The sync loop. Runs four times a second and compares this player with the server's timeline. */
  private tick() {
    const p = this.player, room = this.state.room;
    if (!p || !room || !this.state.playerReady) return;
    const pb = room.playback, now = socket.clock.now(), want = positionAt(pb, now), d = p.duration();
    const since = performance.now() - this.seekAt, run = pb.playing && !pb.waitingFor.length && now >= pb.at - 15;
    const overEnd = d > 0 && want >= d - 0.05;

    if (!run || this.state.needsTap) {
      if (!p.paused()) p.pause();
      if (!p.seeking() && Math.abs(p.time() - Math.min(want, d || want)) > 0.12 && (since > 1000 || this.seekAt === 0)) this.jump(want);
    } else if (overEnd || p.ended()) {
      if (pb.playing && want >= d - 0.05) socket.send({ t: "ended", seq: pb.seq });
    } else {
      if (p.paused() && !this.starting) {
        this.starting = true;
        p.play().catch((e) => { if (e?.name === "NotAllowedError") this.set({ needsTap: true }); }).finally(() => { this.starting = false; });
      }
      if (!p.starved()) {
        const c = correct(p.time() - want, { rate: pb.rate, nudging: this.nudging, sinceSeek: since, canNudge: p.canNudge });
        // Aim slightly ahead, by however long recent jumps have taken to land.
        if (c.action === "seek") this.jump(want + this.seekCost * pb.rate);
        else { this.nudging = c.action === "rate"; p.setRate(c.action === "rate" ? c.rate : pb.rate); }
      }
    }
    // Tell the server when this side can't keep up, so both people pause together and nobody misses a scene.
    const stalled = pb.playing && !this.state.needsTap && !overEnd && !p.ended() && p.starved();
    if (!stalled) this.stallFrom = 0; else this.stallFrom ||= performance.now();
    const buffering = stalled && performance.now() - this.stallFrom > 450;
    if (buffering !== this.said || performance.now() - this.statusAt > (pb.playing ? 1000 : 4000)) {
      this.said = buffering; this.statusAt = performance.now();
      socket.send({ t: "status", seq: pb.seq, position: p.time(), buffering, rtt: Math.round(socket.clock.rtt) });
    }
  }
  control(type: PlaybackEvent["type"], x: { position?: number; rate?: number; mediaId?: string | null } = {}) {
    const room = this.state.room;
    if (!room) return;
    if (!this.canControl) return this.say("The host has kept the controls for this one.");
    if (type === "pause") this.player?.pause(); // feels instant; the server confirms a moment later
    const ev: PlaybackEvent = { t: "pb", roomId: room.id, userId: this.me, type, position: x.position ?? this.target(), playing: type === "play" || (type !== "pause" && room.playback.playing), rate: x.rate, mediaId: x.mediaId, eventTs: Math.round(socket.clock.now()), seq: ++eventSeq };
    if (!socket.send(ev)) this.say("You're offline. Reconnecting…");
  }
  toggle() { this.control(this.state.room?.playback.playing ? "pause" : "play"); }
  tapToJoin() { this.set({ needsTap: false }); this.player?.play().catch(() => {}); this.tick(); }
  countdown() { socket.send({ t: "countdown" }); }

  /* ---- Screen, voice and video ---- */
  private usePrefs() {
    const p = prefs.get();
    this.player?.setVolume(p.volume); this.player?.setLevel(p.filmHeight || null);
    this.peer?.setCaps({ maxHeight: p.shareHeight, callKbps: p.callKbps });
  }
  /** One connection per browser tab on the other side. A reload over there gets a fresh one here. */
  private syncPeer() {
    const p = this.partner;
    if (!p) { this.peer?.close(); this.peer = null; this.peerTab = ""; return this.set({ remoteCall: null, remoteScreen: null, net: null, peer: "new" }); }
    if (!p.connected || !p.tab || p.tab === this.peerTab) return;
    this.peer?.close();
    this.peerTab = p.tab;
    const tab = p.tab, pr = prefs.get();
    this.set({ remoteCall: null, remoteScreen: null, net: null, peer: "new" });
    const peer = (this.peer = new Peer(this.ice, this.isHost, { maxHeight: pr.shareHeight, callKbps: pr.callKbps }, {
      signal: (data) => socket.send({ t: "signal", to: tab, data }),
      remote: (k, s) => { if (this.peer === peer) this.set({ [k === "call" ? "remoteCall" : "remoteScreen"]: s, streamRev: this.state.streamRev + 1 }); },
      stats: (net) => { if (this.peer === peer) this.set({ net }); },
      state: (st) => { if (this.peer === peer) this.set({ peer: st }); },
    }));
    const [a] = this.state.localCall.getAudioTracks(), [v] = this.state.localCall.getVideoTracks();
    if (a) peer.setCall("mic", a);
    if (v) peer.setCall("cam", v);
    if (this.state.localScreen) peer.setScreen(this.state.localScreen);
    for (const m of this.early) if (m.from === tab) peer.receive(m.data);
    this.early = [];
  }
  private announce() { socket.send({ t: "call", mic: this.state.mic, cam: this.state.cam }); }
  private explain(e: any, what: string) {
    if (!navigator.mediaDevices) return `Your browser only allows the ${what} on secure (https) pages.`;
    if (e?.name === "NotAllowedError") return `Allow the ${what} in your browser's site settings, then try again.`;
    if (e?.name === "NotFoundError") return `No ${what} found on this device.`;
    return `Another app may be using your ${what}. Close it and try again.`;
  }
  async setMic(on: boolean) {
    const s = this.state.localCall;
    let [t] = s.getAudioTracks();
    if (on && !t) {
      try { t = (await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })).getAudioTracks()[0]; }
      catch (e) { return this.say(this.explain(e, "microphone")); }
      if (this.closed) return t.stop();
      s.addTrack(t); this.peer?.setCall("mic", t);
    }
    if (t) t.enabled = on; // muting keeps the track, so unmuting is instant
    this.set({ mic: on }); this.announce();
  }
  async setCam(on: boolean) {
    const s = this.state.localCall;
    for (const t of s.getVideoTracks()) { t.stop(); s.removeTrack(t); }
    if (!on) this.peer?.setCall("cam", null);
    else {
      let t: MediaStreamTrack;
      try { t = (await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 24, max: 30 }, facingMode: this.facing, ...(this.device ? { deviceId: { exact: this.device } } : {}) } })).getVideoTracks()[0]; }
      catch (e) { this.set({ cam: false }); this.peer?.setCall("cam", null); this.announce(); return this.say(this.explain(e, "camera")); }
      if (this.closed) return t.stop();
      s.addTrack(t); this.peer?.setCall("cam", t);
    }
    this.set({ cam: on, streamRev: this.state.streamRev + 1 }); this.announce();
  }
  private device = "";
  /** Phones flip between front and back; computers step through the connected cameras. */
  async switchCamera() {
    const cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput");
    if (cams.length < 2) return this.say("This device has only one camera.");
    if (matchMedia("(pointer: coarse)").matches) { this.facing = this.facing === "user" ? "environment" : "user"; this.device = ""; }
    else {
      const cur = this.state.localCall.getVideoTracks()[0]?.getSettings().deviceId;
      this.device = cams[(cams.findIndex((c) => c.deviceId === cur) + 1) % cams.length].deviceId;
    }
    await this.setCam(true);
  }
  static canCapture = !!navigator.mediaDevices?.getDisplayMedia && !/Android|iPhone|iPad/i.test(navigator.userAgent);
  async shareScreen() {
    if (!this.canShare) return this.say("The host has turned off screen sharing for you.");
    if (this.state.room?.sharing === this.partner?.id && this.partner) return this.say(`${this.partner.name} is sharing. Ask them to stop first.`);
    const max = prefs.get().shareHeight;
    let s: MediaStream;
    try {
      s = await navigator.mediaDevices.getDisplayMedia({
        video: { height: { max }, width: { max: Math.round((max * 16) / 9) }, frameRate: { ideal: 30, max: 30 } },
        // Speech clean-up would mangle music and effects.
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2 },
        systemAudio: "include", surfaceSwitching: "include", selfBrowserSurface: "exclude",
      } as any);
    } catch (e: any) { return e?.name === "NotAllowedError" ? undefined : this.say("Your browser couldn't share the screen. Try again or pick a different window."); }
    if (this.closed) return s.getTracks().forEach((t) => t.stop());
    const [v] = s.getVideoTracks();
    v.contentHint = "motion";
    v.onended = () => this.stopScreen(); // the browser's own "Stop sharing" bar
    this.set({ localScreen: s });
    socket.send({ t: "share", on: true });
    if (!s.getAudioTracks().length) this.say("Sharing without sound. To include it, share a browser tab and tick “Also share tab audio”.");
    this.peer?.setScreen(s);
  }
  private dropScreen() {
    this.state.localScreen?.getTracks().forEach((t) => { t.onended = null; t.stop(); });
    this.peer?.setScreen(null);
    this.set({ localScreen: null });
  }
  stopScreen() { this.dropScreen(); socket.send({ t: "share", on: false }); }

  /* ---- Chat and small things ---- */
  chat(kind: Message["kind"], body: string) {
    const cid = "c" + Math.random().toString(36).slice(2), room = this.state.room!;
    if (!socket.send({ t: "chat", kind, body, cid })) { this.say("You're offline. Your message wasn't sent."); return false; }
    this.patch({ messages: [...room.messages, { id: cid, userId: this.me, kind, body, at: Math.round(socket.clock.now()), reactions: {} }] });
    return true;
  }
  burst(e: string) { socket.send({ t: "emoji", e }); for (const f of this.bursts) f(e, true); }
  send(m: object) { socket.send(m); }
}
