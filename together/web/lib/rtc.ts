import { adapt, initialAdapt, LADDER, type AdaptState } from "../../shared/adapt.ts";

export type NetStats = {
  rtt: number; loss: number; jitter: number; availKbps: number | null; relayed: boolean;
  inHeight: number; inFps: number; inKbps: number; inDropped: number;
  outHeight: number; outFps: number; outKbps: number; limited: string; codec: string;
};
export type Caps = { maxHeight: number; callKbps: number };
type Kind = "call" | "screen";
type Hooks = { signal: (d: object) => void; remote: (k: Kind, s: MediaStream) => void; stats: (s: NetStats) => void; state: (s: string) => void };

/** Puts the codec this device can encode in hardware first, for smooth film at low CPU. */
let codecs: Promise<string[]> | null = null;
const preferredCodecs = () => (codecs ??= findCodecs());
async function findCodecs(): Promise<string[]> {
  const efficient = async (contentType: string) => {
    try { return (await navigator.mediaCapabilities.encodingInfo({ type: "webrtc", video: { contentType, width: 1920, height: 1080, bitrate: 6e6, framerate: 30 } })).powerEfficient; } catch { return false; }
  };
  if (await efficient("video/H264;profile-level-id=42e01f;packetization-mode=1")) return ["video/H264", "video/VP9", "video/VP8"];
  if ((await efficient("video/VP9")) || (navigator.hardwareConcurrency || 4) >= 8) return ["video/VP9", "video/H264", "video/VP8"];
  return ["video/H264", "video/VP8", "video/VP9"]; // cheapest to encode in software
}

/** The four channels, in the order the host lists them. */
const SLOTS = ["mic", "cam", "screen", "sound"] as const;
type Slot = (typeof SLOTS)[number];

/**
 * Direct browser-to-browser connection to the other seat. With two people a direct link is
 * the lowest-latency route; an SFU would only add a hop. TURN relays when a network blocks it.
 *
 * All four channels are agreed once, up front, and only the host ever makes an offer. Turning
 * on a camera or sharing a screen plugs a track into a waiting channel. That is instant, and two
 * people pressing buttons at the same moment can't collide in negotiation.
 */
export class Peer {
  private pc: RTCPeerConnection;
  private host: boolean; private hooks: Hooks; private caps: Caps;
  private closed = false;
  private work: Promise<unknown> = Promise.resolve();
  private channels: Partial<Record<Slot, RTCRtpTransceiver>> = {};
  private tracks: Partial<Record<Slot, MediaStreamTrack | null>> = {};
  private ad: AdaptState = initialAdapt(Date.now());
  private last = { at: 0, inB: 0, outB: 0, lost: 0, got: 0 };
  private timer: number; private healing = 0;

  constructor(ice: RTCIceServer[], host: boolean, caps: Caps, hooks: Hooks) {
    this.host = host; this.hooks = hooks; this.caps = caps;
    const pc = (this.pc = new RTCPeerConnection({ iceServers: ice, bundlePolicy: "max-bundle" }));
    pc.onicecandidate = (e) => { if (e.candidate) hooks.signal({ candidate: e.candidate.toJSON() }); };
    pc.onconnectionstatechange = () => {
      hooks.state(pc.connectionState);
      clearTimeout(this.healing);
      if (pc.connectionState === "failed") this.heal();
      if (pc.connectionState === "disconnected") this.healing = window.setTimeout(() => this.heal(), 3000);
      if (pc.connectionState === "connected") this.apply();
    };
    this.timer = window.setInterval(() => void this.measure(), 2000);
    if (host) {
      const add = (kind: string) => pc.addTransceiver(kind, { direction: "sendrecv" });
      this.queue(async () => { await this.open([add("audio"), add("video"), add("video"), add("audio")]); await this.offer(); });
    }
  }
  private queue(f: () => Promise<void>) { this.work = this.work.then(() => (this.closed ? undefined : f())).catch((e) => { if (!this.closed) console.warn("call set-up", e); }); }
  private async open(list: RTCRtpTransceiver[]) {
    const order = await preferredCodecs(), all = RTCRtpReceiver.getCapabilities?.("video")?.codecs;
    if (this.closed) return;
    SLOTS.forEach((k, i) => { this.channels[k] = list[i]; list[i].direction = "sendrecv"; });
    if (all && "setCodecPreferences" in this.channels.screen!) {
      const rank = (m: string) => { const i = order.indexOf(m); return i < 0 ? 9 : i; };
      try { this.channels.screen!.setCodecPreferences([...all].sort((x, y) => rank(x.mimeType) - rank(y.mimeType))); } catch {}
    }
    await Promise.all(SLOTS.map((k) => this.channels[k]!.sender.replaceTrack(this.tracks[k] ?? null)));
    this.hooks.remote("call", this.remote("mic", "cam"));
    this.hooks.remote("screen", this.remote("screen", "sound"));
  }
  private remote(...k: Slot[]) { return new MediaStream(k.map((x) => this.channels[x]!.receiver.track)); }
  /** A fresh stream per share, so the picture area starts empty instead of on the last frame. */
  remoteScreen() { return this.channels.screen ? this.remote("screen", "sound") : null; }
  private async offer(o?: RTCOfferOptions) { await this.pc.setLocalDescription(await this.pc.createOffer(o)); this.describe(); }
  private describe() { this.hooks.signal({ description: this.pc.localDescription!.toJSON() }); }
  /** Re-establish the route after a network change, keeping every track in place. */
  heal() {
    if (this.closed || this.pc.connectionState === "connected") return;
    if (!this.host) return this.hooks.signal({ restart: true });
    this.queue(async () => { if (this.pc.signalingState === "have-local-offer") this.describe(); else await this.offer({ iceRestart: true }); });
  }
  receive(d: any) {
    this.queue(async () => {
      const pc = this.pc;
      if (d.restart) { if (this.host) this.heal(); return; }
      if (d.candidate) return void (await pc.addIceCandidate(d.candidate).catch(() => {})); // may belong to a route already replaced
      if (!d.description || (d.description.type === "offer") === this.host || (this.host && pc.signalingState !== "have-local-offer")) return;
      // Ask for stereo at film quality; WebRTC defaults to mono speech.
      const sdp = d.description.sdp.replace(/(a=fmtp:\d+ [^\r\n]*useinbandfec=1)(?![^\r\n]*stereo)/g, "$1;stereo=1;maxaveragebitrate=192000");
      await pc.setRemoteDescription({ type: d.description.type, sdp });
      if (!this.host) {
        if (!this.channels.mic) await this.open(pc.getTransceivers());
        await pc.setLocalDescription(await pc.createAnswer()); this.describe();
      }
      this.apply();
    });
  }
  private plug(k: Slot, t: MediaStreamTrack | null) {
    this.tracks[k] = t;
    this.channels[k]?.sender.replaceTrack(t).then(() => this.apply(), (e) => console.warn("track", e));
  }
  setCall(kind: "mic" | "cam", track: MediaStreamTrack | null) { this.plug(kind, track); }
  setScreen(stream: MediaStream | null) {
    if (stream) this.ad = initialAdapt(Date.now());
    this.plug("screen", stream?.getVideoTracks()[0] ?? null); this.plug("sound", stream?.getAudioTracks()[0] ?? null);
  }
  setCaps(c: Caps) { this.caps = c; this.ad = { ...this.ad, wait: 2000 }; this.apply(); }

  /** Separate limits for film and faces, so one can be turned down without touching the other. */
  private apply() {
    const set = (k: Slot, f: (e: any, t: MediaStreamTrack) => void, extra?: (p: any) => void) => {
      const s = this.channels[k]?.sender;
      if (!s?.track) return;
      const p = s.getParameters();
      if (!p.encodings?.length) return;
      f(p.encodings[0], s.track); extra?.(p);
      s.setParameters(p).catch(() => {});
    };
    const r = LADDER[this.ad.rung], callKbps = this.tracks.screen ? this.ad.callKbps : this.caps.callKbps;
    set("screen", (e, t) => {
      e.maxBitrate = r.kbps * 1000; e.maxFramerate = r.fps; e.priority = "high"; e.networkPriority = "high";
      e.scaleResolutionDownBy = Math.max(1, (t.getSettings().height || r.height) / r.height);
    }, (p) => { p.degradationPreference = "maintain-framerate"; });
    set("cam", (e) => { e.active = callKbps > 0; e.maxBitrate = Math.max(80, callKbps) * 1000; e.priority = "low"; e.networkPriority = "low"; });
    set("mic", (e) => { e.maxBitrate = 40_000; e.priority = "high"; });
    set("sound", (e) => { e.maxBitrate = 160_000; e.priority = "high"; });
  }
  private async measure() {
    if (this.pc.connectionState !== "connected") return;
    const reports = await this.pc.getStats().catch(() => null);
    if (!reports || this.closed) return;
    const s: NetStats = { rtt: 0, loss: 0, jitter: 0, availKbps: null, relayed: false, inHeight: 0, inFps: 0, inKbps: 0, inDropped: 0, outHeight: 0, outFps: 0, outKbps: 0, limited: "none", codec: "" };
    let inB = 0, outB = 0, lost = 0, got = 0, pairId = "";
    reports.forEach((r: any) => { if (r.type === "transport") pairId = r.selectedCandidatePairId; });
    reports.forEach((r: any) => {
      if (r.type === "candidate-pair" && (pairId ? r.id === pairId : r.nominated && r.state === "succeeded")) {
        s.rtt = (r.currentRoundTripTime || 0) * 1000;
        if (r.availableOutgoingBitrate) s.availKbps = r.availableOutgoingBitrate / 1000;
        s.relayed = (reports as any).get(r.localCandidateId)?.candidateType === "relay";
      }
      if (r.type === "remote-inbound-rtp") s.loss = Math.max(s.loss, r.fractionLost || 0);
      if (r.type === "inbound-rtp") {
        inB += r.bytesReceived || 0; lost += r.packetsLost || 0; got += r.packetsReceived || 0;
        s.jitter = Math.max(s.jitter, (r.jitter || 0) * 1000);
        if (r.kind === "video" && r.framesPerSecond && (r.frameHeight || 0) >= s.inHeight) { s.inHeight = r.frameHeight || 0; s.inFps = r.framesPerSecond || 0; s.inDropped = r.framesDropped || 0; }
      }
      if (r.type === "outbound-rtp") {
        outB += r.bytesSent || 0;
        if (r.kind === "video" && r.framesPerSecond && (r.frameHeight || 0) >= s.outHeight) { s.outHeight = r.frameHeight || 0; s.outFps = r.framesPerSecond || 0; s.limited = r.qualityLimitationReason || "none"; s.codec = (reports as any).get(r.codecId)?.mimeType?.slice(6) || ""; }
      }
    });
    const now = performance.now(), dt = (now - this.last.at) / 1000;
    if (this.last.at) {
      s.inKbps = Math.max(0, ((inB - this.last.inB) * 8) / 1000 / dt); s.outKbps = Math.max(0, ((outB - this.last.outB) * 8) / 1000 / dt);
      const dl = lost - this.last.lost, dg = got - this.last.got;
      if (dl > 0 && dg + dl > 20) s.loss = Math.max(s.loss, dl / (dl + dg));
    }
    this.last = { at: now, inB, outB, lost, got };
    const next = adapt(this.ad, s, this.caps, Date.now());
    const changed = next.rung !== this.ad.rung || Math.abs(next.callKbps - this.ad.callKbps) > 40;
    this.ad = changed ? next : { ...next, callKbps: this.ad.callKbps };
    if (changed) this.apply();
    this.hooks.stats(s);
  }
  close() { this.closed = true; clearInterval(this.timer); clearTimeout(this.healing); this.pc.close(); }
}
