import type { Media } from "../../shared/types.ts";

/** What the sync engine needs from a player, whatever is underneath. */
export interface Player {
  readonly canNudge: boolean;
  time(): number; duration(): number; paused(): boolean; seeking(): boolean; ended(): boolean;
  /** True when it can't show the next moment of film yet. */
  starved(): boolean;
  /** Seconds loaded ahead of the playhead. */
  ahead(): number;
  dropped(): number;
  play(): Promise<void>; pause(): void; seek(t: number): void; setRate(r: number): void; setVolume(v: number): void;
  levels(): number[]; setLevel(height: number | null): void;
  destroy(): void;
}
type Events = { ready: () => void; error: (m: string) => void };

export class HtmlPlayer implements Player {
  readonly canNudge = true;
  private hls: any = null;
  private off = new AbortController();
  private v: HTMLVideoElement;
  constructor(v: HTMLVideoElement, media: Media, ev: Events) {
    this.v = v;
    const list = [...media.sources];
    v.preload = "auto"; (v as any).preservesPitch = true;
    const on = (n: string, f: () => void) => v.addEventListener(n, f, { signal: this.off.signal });
    on("loadedmetadata", ev.ready);
    const next = async () => {
      const s = list.shift();
      if (this.off.signal.aborted) return;
      if (!s) return ev.error("This video can't play in your browser. If it's a link, the site may be blocking it.");
      this.hls?.destroy(); this.hls = null;
      if (s.type === "hls") {
        const Hls: any = (await import("hls.js").catch(() => ({ default: null }))).default;
        if (this.off.signal.aborted) return;
        if (Hls?.isSupported()) {
          const h = (this.hls = new Hls({ capLevelToPlayerSize: true, maxBufferLength: 40, maxMaxBufferLength: 90, backBufferLength: 30, startLevel: -1 }));
          let healed = 0;
          h.on(Hls.Events.ERROR, (_: unknown, d: any) => {
            if (!d.fatal) return;
            if (d.type === Hls.ErrorTypes.NETWORK_ERROR && healed++ < 8) setTimeout(() => h.startLoad(), 1000);
            else if (d.type === Hls.ErrorTypes.MEDIA_ERROR && healed++ < 8) h.recoverMediaError();
            else void next();
          });
          h.loadSource(s.url); h.attachMedia(v);
          return;
        }
        if (!v.canPlayType("application/vnd.apple.mpegurl")) return next();
      }
      v.src = s.url; v.load();
    };
    let netRetries = 0;
    on("error", () => {
      if (this.hls) return;
      // A dropped connection mid-film: reopen the same address at the same spot.
      if (v.error?.code === 2 && netRetries++ < 10) { const t = v.currentTime, src = v.src; setTimeout(() => { if (!this.off.signal.aborted) { v.src = src; v.currentTime = t; } }, 1500); }
      else void next();
    });
    void next();
  }
  time() { return this.v.currentTime; }
  duration() { return Number.isFinite(this.v.duration) ? this.v.duration : 0; }
  paused() { return this.v.paused; }
  seeking() { return this.v.seeking; }
  ended() { return this.v.ended; }
  starved() { return this.v.seeking || (this.v.readyState < 3 && !this.v.ended); }
  ahead() {
    const b = this.v.buffered, t = this.v.currentTime;
    for (let i = 0; i < b.length; i++) if (b.start(i) <= t + 0.1 && b.end(i) >= t) return b.end(i) - t;
    return 0;
  }
  dropped() { return this.v.getVideoPlaybackQuality?.().droppedVideoFrames ?? 0; }
  play() { return this.v.play(); }
  pause() { this.v.pause(); }
  seek(t: number) { this.v.currentTime = t; }
  setRate(r: number) { if (Math.abs(this.v.playbackRate - r) > 0.001) this.v.playbackRate = r; }
  setVolume(x: number) { this.v.volume = x; this.v.muted = x === 0; }
  levels() { return this.hls ? [...new Set<number>(this.hls.levels.map((l: any) => l.height))].sort((a, b) => b - a) : []; }
  setLevel(h: number | null) { if (this.hls) this.hls.nextLevel = h === null ? -1 : this.hls.levels.findIndex((l: any) => l.height === h); }
  destroy() { this.off.abort(); this.hls?.destroy(); this.v.pause(); this.v.removeAttribute("src"); this.v.load(); }
}

let ytApi: Promise<any> | null = null;
const loadYouTube = () => (ytApi ??= new Promise((ok, fail) => {
  (window as any).onYouTubeIframeAPIReady = () => ok((window as any).YT);
  const s = document.createElement("script");
  s.src = "https://www.youtube.com/iframe_api"; s.onerror = () => { ytApi = null; fail(new Error()); };
  document.head.append(s);
}));
/** YouTube's official embedded player. It only offers fixed speeds, so sync there relies on seeking. */
export class YouTubePlayer implements Player {
  readonly canNudge = false;
  private yt: any = null; private gone = false;
  constructor(host: HTMLElement, id: string, ev: Events) {
    const slot = document.createElement("div"); host.replaceChildren(slot);
    loadYouTube().then((YT) => {
      if (this.gone) return;
      const p = new YT.Player(slot, {
        videoId: id, width: "100%", height: "100%", playerVars: { controls: 0, disablekb: 1, playsinline: 1, rel: 0, origin: location.origin },
        events: { onReady: () => { this.yt = p; ev.ready(); }, onError: () => ev.error("The owner of this YouTube video doesn't allow it to play on other sites.") },
      });
    }, () => ev.error("YouTube didn't load. Check your connection or ad blocker."));
  }
  private state() { return this.yt?.getPlayerState?.() ?? -1; }
  time() { return this.yt?.getCurrentTime?.() ?? 0; }
  duration() { return this.yt?.getDuration?.() ?? 0; }
  paused() { return ![1, 3].includes(this.state()); }
  seeking() { return false; }
  ended() { return this.state() === 0; }
  starved() { return this.state() === 3; }
  ahead() { return Math.max(0, (this.yt?.getVideoLoadedFraction?.() ?? 0) * this.duration() - this.time()); }
  dropped() { return 0; }
  async play() { this.yt?.playVideo(); await new Promise((r) => setTimeout(r, 1500)); if (!this.gone && [-1, 5].includes(this.state())) throw new DOMException("", "NotAllowedError"); }
  pause() { this.yt?.pauseVideo(); }
  seek(t: number) { this.yt?.seekTo(t, true); }
  setRate(r: number) { if (this.yt && this.yt.getPlaybackRate() !== r) this.yt.setPlaybackRate(r); }
  setVolume(v: number) { this.yt?.setVolume(v * 100); }
  levels() { return []; }
  setLevel() {}
  destroy() { this.gone = true; this.yt?.destroy(); }
}
