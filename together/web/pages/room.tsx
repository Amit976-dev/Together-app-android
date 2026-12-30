import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { LuCheck, LuChevronDown, LuClapperboard, LuCopy, LuDoorOpen, LuEllipsis, LuGauge, LuHeart, LuImage, LuListVideo, LuMaximize, LuMessageCircle, LuMic, LuMicOff, LuMinimize, LuMonitorUp, LuMonitorX, LuPalette, LuPause, LuPictureInPicture2, LuPlay, LuPlus, LuPopcorn, LuRotateCcw, LuRotateCw, LuSend, LuSkipForward, LuSmile, LuSwitchCamera, LuTimer, LuUserX, LuVideo, LuVideoOff, LuVolume2, LuVolumeX } from "react-icons/lu";
import { grade } from "../../shared/adapt.ts";
import type { Media, Message } from "../../shared/types.ts";
import { api, uploadImage } from "../lib/api.ts";
import { prefs } from "../lib/prefs.ts";
import { RoomClient, type RoomState } from "../lib/room.ts";
import { socket } from "../lib/socket.ts";
import { Avatar, clock, Confirm, type Ctx, Dialog, epName, Err, go, Link, Poster, shareLink, usePrefs } from "../ui.tsx";
import { AddVideo, freshRoom, mediaState, THEMES, UploadRows, useLibrary } from "./home.tsx";

export function RoomPage(ctx: Ctx & { id: string }) {
  const [seated, setSeated] = useState(freshRoom === ctx.id), [info, setInfo] = useState<any>(null), [err, setErr] = useState("");
  useEffect(() => { if (!seated) api("GET", `/api/rooms/${ctx.id}`).then((r) => setInfo(r.room), (e) => setErr(e.message)); }, [ctx.id]);
  if (seated) return <Room {...ctx} />;
  // Asking for a click first also lets the browser play sound straight away.
  return (
    <main className="lobby" data-theme={info?.theme || "velvet"}>
      {err ? <><h1>Can't open this room</h1><p className="muted">{err}</p><Link to="/" className="btn">Go to home</Link></> : info && <>
        <Avatar user={info.host} size={104} dot={info.host.online} /><h1>{info.name}</h1>
        <p className="muted">{info.host.id === ctx.me.user.id ? "Your room is just as you left it." : `${info.host.name} is hosting.`}</p>
        <button className="btn primary big" onClick={() => setSeated(true)} autoFocus>Take your seat</button><Link to="/" className="btn quiet">Not now</Link></>}
    </main>
  );
}

function Room({ me, id, toast }: Ctx & { id: string }) {
  const [c, setC] = useState<RoomClient | null>(null);
  useEffect(() => { const x = new RoomClient(id, me.user.id); setC(x); void x.start(); if (location.hostname === "localhost") (window as any).__room = x; return () => x.leave(); }, [id, me.user.id]);
  return c && <Inside c={c} me={me} toast={toast} />;
}
const useStream = (stream: MediaStream | null, rev: number, volume = 1) => {
  const ref = useRef<any>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (el.srcObject !== stream) el.srcObject = stream;
    if (!stream) return;
    const off = new AbortController(), play = () => el.play().then(() => off.abort(), () => {});
    el.play().catch((e: any) => { if (e.name === "NotAllowedError") addEventListener("pointerdown", play, { signal: off.signal }); });
    return () => off.abort();
  }, [stream, rev]);
  useEffect(() => { if (ref.current) ref.current.volume = volume; }, [volume, stream]);
  return ref;
};

function Inside({ c, me, toast }: { c: RoomClient; me: Ctx["me"]; toast: Ctx["toast"] }) {
  const s = useSyncExternalStore(c.subscribe, c.get), p = usePrefs(), { room } = s, partner = c.partner;
  const [panel, setPanel] = useState<"" | "watch" | "mood" | "host" | "quality">(""), [leaving, setLeaving] = useState(false);
  const [chatOpen, setChatOpen] = useState(() => innerWidth > 900), [idle, setIdle] = useState(false), [full, setFull] = useState(false), [unread, setUnread] = useState(0), [mini, setMini] = useState(false), [picture, setPicture] = useState(false);
  const stage = useRef<HTMLDivElement>(null), video = useRef<HTMLVideoElement>(null), yt = useRef<HTMLDivElement>(null);
  const shared = useStream(s.remoteScreen, s.streamRev, p.volume), preview = useStream(s.localScreen, 0), voice = useStream(s.remoteCall, s.streamRev, p.callVolume);
  const joined = s.phase === "in";
  useLayoutEffect(() => { if (joined && video.current && yt.current) c.attach(video.current, yt.current); }, [joined, c]);
  useEffect(() => { if (s.toast) toast(s.toast.text); }, [s.toast]);

  const watchingShare = !!room?.sharing && room.sharing !== me.user.id, sharing = !!s.localScreen;
  const mode = watchingShare ? "theirs" : sharing ? "mine" : s.media ? "film" : "empty";
  const playing = !!room?.playback.playing;

  // Hide the controls while watching, bring them back on any movement.
  const timer = useRef(0);
  const wake = useCallback(() => { setIdle(false); clearTimeout(timer.current); timer.current = window.setTimeout(() => setIdle(true), 3000); }, []);
  useEffect(() => { wake(); return () => clearTimeout(timer.current); }, [playing, mode, wake]);
  useEffect(() => {
    const f = () => setFull(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", f);
    return () => document.removeEventListener("fullscreenchange", f);
  }, []);
  // Keep the phone or laptop from dimming mid-film.
  useEffect(() => {
    if (!playing && mode !== "theirs") return;
    let lock: any, dead = false;
    const get = () => { if (document.visibilityState === "visible") (navigator as any).wakeLock?.request("screen").then((l: any) => { if (dead) l.release(); else lock = l; }, () => {}); };
    get(); document.addEventListener("visibilitychange", get);
    return () => { dead = true; lock?.release(); document.removeEventListener("visibilitychange", get); };
  }, [playing, mode]);
  const last = room?.messages.at(-1);
  useEffect(() => { if (chatOpen) setUnread(0); else if (last && last.userId !== me.user.id) setUnread((n) => n + 1); }, [last?.id, chatOpen]);

  // Turning a phone sideways gives the whole screen to the film.
  const [land, setLand] = useState(false);
  useEffect(() => { const q = matchMedia("(max-height: 500px) and (orientation: landscape) and (max-width: 950px)"), f = () => setLand(q.matches); f(); q.addEventListener("change", f); return () => q.removeEventListener("change", f); }, []);
  // Touch: tap shows or hides the controls, double tap on a side skips ten seconds.
  const tap = useRef({ at: 0, x: 0, t: 0 }), [skipped, setSkipped] = useState<{ side: string; n: number } | null>(null);
  const touch = (e: any) => {
    if (e.nativeEvent.pointerType !== "touch" || e.target.closest("button, a, input, select, .controls, .stage-msg")) return;
    const r = stage.current!.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, now = Date.now(), side = x < 0.35 ? "back" : x > 0.65 ? "ahead" : "";
    if (now - tap.current.at < 300 && side && Math.abs(x - tap.current.x) < 0.3 && mode === "film" && c.canControl) {
      clearTimeout(tap.current.t); tap.current.at = now;
      c.control("seek", { position: Math.max(0, c.target() + (side === "back" ? -10 : 10)) });
      setSkipped({ side, n: now }); setTimeout(() => setSkipped((s) => (s?.n === now ? null : s)), 600);
      return;
    }
    clearTimeout(tap.current.t);
    tap.current = { at: now, x, t: window.setTimeout(() => { if (idle) wake(); else setIdle(true); }, side && mode === "film" ? 300 : 0) };
  };

  const fullscreen = () => {
    const el: any = stage.current, v: any = mode === "theirs" ? shared.current : video.current;
    if (document.fullscreenElement) void document.exitFullscreen();
    else if (el.requestFullscreen) el.requestFullscreen().then(() => (screen.orientation as any)?.lock?.("landscape")).catch(() => {}); // phones turn sideways by themselves
    else v?.webkitEnterFullscreen?.(); // iPhone only lets the video itself go full screen
  };
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.ctrlKey || e.metaKey || e.altKey || t.closest("input,textarea,select,dialog,[role=slider]") || (t.closest("button,a") && (e.key === " " || e.key === "Enter"))) return;
      const act: Record<string, () => void> = { " ": () => c.toggle(), k: () => c.toggle(), f: fullscreen, m: () => c.setMic(!c.state.mic), ArrowLeft: () => c.control("seek", { position: Math.max(0, c.target() - 10) }), ArrowRight: () => c.control("seek", { position: c.target() + 10 }) };
      const filmOnly = [" ", "k", "ArrowLeft", "ArrowRight"].includes(e.key);
      if (act[e.key] && (!filmOnly || mode === "film")) { e.preventDefault(); act[e.key](); wake(); }
    };
    addEventListener("keydown", k);
    return () => removeEventListener("keydown", k);
  }, [c, mode]);

  if (s.phase === "out") return <main className="lobby"><h1>{s.out}</h1><div className="row mid"><Link to="/" className="btn primary">Go to home</Link></div></main>;
  if (!room) return <main className="lobby"><p className="muted">Opening the room…</p></main>;
  const link = `${location.origin}/room/${room.id}`;
  const invite = async () => { const t = await shareLink(link, `${me.user.name} saved you a seat for ${room.name}`); if (t) toast(t); };
  const hide = idle && (playing || mode === "theirs") && !panel;
  const other = room.playback.waitingFor.length ? room.playback.waitingFor.includes(me.user.id) ? "Your connection is catching up" : `Waiting for ${partner?.name || "your partner"} to catch up` : "";

  return (
    <main className={`room ${chatOpen ? "with-chat" : ""}`} data-theme={room.theme} style={room.background ? { backgroundImage: `linear-gradient(rgb(12 10 16 / .72), rgb(12 10 16 / .86)), url("${room.background}")` } : undefined}>
      <header className="room-top">
        <div className="room-name"><b>{room.name}</b><button className="code-chip" onClick={invite} aria-label={`Send invite link, code ${room.id}`}>{room.id} <LuCopy /></button></div>
        <div className="seats"><Avatar user={me.user} size={32} dot={!s.offline} />{partner ? <Avatar user={partner} size={32} dot={partner.connected} /> : <button className="seat-sm" onClick={invite} aria-label="Invite your partner"><LuPlus /></button>}</div>
        <button className={`signal ${s.offline ? "poor" : s.net ? grade(s.net) : socket.clock.rtt > 400 ? "fair" : "good"}`} onClick={() => setPanel("quality")} aria-label="Connection and quality"><i /><i /><i /><span>{s.offline ? "Reconnecting" : s.net ? { good: "Good", fair: "Fair", poor: "Weak" }[grade(s.net)] : "Connected"}</span></button>
        <button className="icon-btn" onClick={() => setPanel("mood")} aria-label="Room mood"><LuPalette /></button>
        {c.isHost && <button className="icon-btn" onClick={() => setPanel("host")} aria-label="Host controls"><LuEllipsis /></button>}
        <button className="btn quiet leave" onClick={() => setLeaving(true)}><LuDoorOpen /><span>Leave</span></button>
      </header>

      <div ref={stage} className={`stage ${hide ? "idle" : ""}`} onPointerMove={(e: any) => { if (e.pointerType !== "touch") wake(); }} onPointerDown={(e: any) => { if (e.pointerType !== "touch" || e.target.closest(".controls")) wake(); }} onClick={touch}>
        <video ref={video} className="film" playsInline hidden={mode !== "film" || s.media?.kind === "youtube"} onClick={(e: any) => { if (e.nativeEvent.pointerType !== "touch") c.toggle(); }} onDoubleClick={() => { if (!matchMedia("(pointer: coarse)").matches) fullscreen(); }} />
        <div ref={yt} className="yt" hidden={mode !== "film" || s.media?.kind !== "youtube"} />
        {mode === "film" && s.media?.kind === "youtube" && <div className="yt-shield" onClick={(e: any) => { if (e.nativeEvent.pointerType !== "touch") c.toggle(); }} />}
        <video ref={shared} className="film" playsInline autoPlay hidden={mode !== "theirs"} onEmptied={() => setPicture(false)} onLoadedData={() => setPicture(true)} onDoubleClick={fullscreen} />
        {mode === "theirs" && !picture && <div className="stage-msg"><p>{partner?.name || "Your partner"} is sharing. Connecting the picture…</p></div>}
        {mode === "mine" && <div className="stage-msg"><video ref={preview} muted playsInline autoPlay className="preview" /><h2>You're sharing your screen</h2><p>{partner?.connected ? `${partner.name} can see it.` : "Your partner will see it when they join."}{s.net && s.net.outHeight ? ` Sending ${s.net.outHeight}p at ${Math.round(s.net.outFps)} fps.` : ""}</p><button className="btn danger" onClick={() => c.stopScreen()}><LuMonitorX /> Stop sharing</button></div>}
        {mode === "empty" && <div className="stage-msg"><LuClapperboard className="big-icon" /><h2>What are we watching?</h2><p>{partner ? "Pick something from your library, or share your screen." : "Pick something while you wait, or send the invite first."}</p><div className="row mid"><button className="btn primary" onClick={() => setPanel("watch")} disabled={!c.canControl}>Choose a video</button>{RoomClient.canCapture && <button className="btn" onClick={() => c.shareScreen()}><LuMonitorUp /> Share my screen</button>}{!partner && <button className="btn" onClick={invite}>Invite your partner</button>}</div></div>}
        {mode === "film" && !s.media!.sources.length && <div className="stage-msg"><h2>{s.media!.title}</h2><p>{mediaState(s.media!)}</p></div>}
        {mode === "film" && s.mediaError && <div className="stage-msg"><h2>This one won't play</h2><p>{s.mediaError}</p><button className="btn" onClick={() => setPanel("watch")}>Choose another</button></div>}
        {mode === "film" && s.needsTap && <button className="tap" onClick={() => c.tapToJoin()}><LuPlay /><span>Tap to watch along</span></button>}
        {mode === "film" && other && !s.offline && <div className="holding" role="status">{other}</div>}
        {s.offline && <div className="holding" role="status">Connection lost. Reconnecting…</div>}
        {s.countdownAt && <Count at={s.countdownAt} />}
        {skipped && <div className={`skipped ${skipped.side}`} key={skipped.n}>{skipped.side === "back" ? <LuRotateCcw /> : <LuRotateCw />}10 seconds</div>}
        <Bursts c={c} />
        {(full || mini || land || !chatOpen) && partner && (partner.cam || s.cam) && <div className="float-call"><Faces s={s} c={c} me={me} small /></div>}
        <div className="controls">
          {mode === "film" && s.media && <Controls c={c} s={s} openWatch={() => setPanel("watch")} />}
          {mode === "theirs" && <div className="ctl-row"><Volume /><span className="now">{partner?.name}'s screen{s.net?.inHeight ? `, ${s.net.inHeight}p` : ""}</span></div>}
          <div className="ctl-right"><ReactButton c={c} />
            {mode !== "empty" && <button className="icon-btn" onClick={() => setPanel("watch")} aria-label="Choose a video"><LuListVideo /></button>}
            <button className="icon-btn" onClick={() => setPanel("quality")} aria-label="Quality"><LuGauge /></button>
            {(mode === "film" || mode === "theirs") && <button className="icon-btn" onClick={fullscreen} aria-label={full ? "Exit full screen" : "Full screen"}>{full ? <LuMinimize /> : <LuMaximize />}</button>}
          </div>
        </div>
      </div>

      <div className="call-bar">
        <button className={s.mic ? "round on" : "round"} aria-pressed={s.mic} onClick={() => c.setMic(!s.mic)} aria-label={s.mic ? "Mute" : "Turn on microphone"}>{s.mic ? <LuMic /> : <LuMicOff />}</button>
        <button className={s.cam ? "round on" : "round"} aria-pressed={s.cam} onClick={() => c.setCam(!s.cam)} aria-label={s.cam ? "Turn off camera" : "Turn on camera"}>{s.cam ? <LuVideo /> : <LuVideoOff />}</button>
        {s.cam && <button className="round" onClick={() => c.switchCamera()} aria-label="Switch camera"><LuSwitchCamera /></button>}
        <button className={sharing ? "round live" : "round"} onClick={() => sharing ? c.stopScreen() : RoomClient.canCapture ? c.shareScreen() : toast("Phones and tablets can't share their screen from a browser. Share from a computer; you can watch from here.")} aria-label={sharing ? "Stop sharing" : "Share my screen"}>{sharing ? <LuMonitorX /> : <LuMonitorUp />}</button>
        <button className="round" onClick={() => c.burst("🍿")} aria-label="Throw popcorn"><LuPopcorn /></button>
        <button className="round chat-toggle" aria-pressed={chatOpen} onClick={() => setChatOpen(!chatOpen)} aria-label={chatOpen ? "Hide chat" : `Show chat${unread ? `, ${unread} new` : ""}`}><LuMessageCircle />{unread > 0 && <em>{unread}</em>}</button>
      </div>

      {chatOpen && <aside className="side">
        <section className={mini ? "faces-wrap mini" : "faces-wrap"}>
          {!mini && !full && <Faces s={s} c={c} me={me} />}
          <div className="faces-bar"><label className="vol"><LuVolume2 aria-hidden /><input type="range" min={0} max={1} step={0.05} value={p.callVolume} aria-label="Call volume" onChange={(e: any) => prefs.set({ callVolume: +e.target.value })} /></label>
            <button className="icon-btn" onClick={() => setMini(!mini)} aria-label={mini ? "Expand call" : "Minimize call"} aria-expanded={!mini}><LuChevronDown className={mini ? "flip" : ""} /></button></div>
        </section>
        <Chat c={c} s={s} me={me} />
      </aside>}
      <audio ref={voice} autoPlay hidden />

      {panel === "watch" && <Watch c={c} me={me} media={s.media} close={() => setPanel("")} />}
      {panel === "quality" && <Quality s={s} c={c} close={() => setPanel("")} />}
      {panel === "mood" && <Mood c={c} s={s} close={() => setPanel("")} toast={toast} />}
      {panel === "host" && <Host c={c} s={s} close={() => setPanel("")} />}
      {leaving && <Dialog title="Leave the room?" onClose={() => setLeaving(false)}><p className="muted">The room stays open and remembers your place. Come back with the same link.</p><div className="row end">{c.isHost && <button className="btn danger" onClick={() => { c.send({ t: "end" }); go("/"); }}>End for both</button>}<button className="btn primary" onClick={() => go("/")}>Leave</button></div></Dialog>}
    </main>
  );
}

/** Time moves constantly, so only this small part redraws with it. */
function useTicker(ms: number) { const [, f] = useState(0); useEffect(() => { const i = setInterval(() => f((n) => n + 1), ms); return () => clearInterval(i); }, [ms]); }

/** The timeline shows both people as lights. In step, the two become one. */
function Thread({ c, s }: { c: RoomClient; s: RoomState }) {
  useTicker(200);
  const [drag, setDrag] = useState<number | null>(null), bar = useRef<HTMLDivElement>(null);
  const pb = s.room!.playback, d = c.player?.duration() || s.media?.duration || 0, run = pb.playing && !pb.waitingFor.length;
  const mine = c.player?.time() ?? 0, st = s.partnerStatus, theirs = st ? st.position + (run && !st.buffering ? ((performance.now() - st.at + st.rtt / 2) / 1000) * pb.rate : 0) : null;
  const pct = (t: number) => (d ? Math.min(100, Math.max(0, (t / d) * 100)) : 0), at = drag ?? mine;
  const where = (e: any) => { const r = bar.current!.getBoundingClientRect(); return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * d; };
  const together = theirs !== null && Math.abs(theirs - mine) < 1.2;
  return (
    <div className="thread-row"><span className="time">{clock(at)}</span>
      <div ref={bar} className={`thread ${together ? "together" : ""} ${c.canControl ? "" : "locked"}`} role="slider" tabIndex={c.canControl ? 0 : -1} aria-label="Position in the film" aria-valuemin={0} aria-valuemax={Math.round(d)} aria-valuenow={Math.round(at)} aria-valuetext={`${clock(at)} of ${clock(d)}`}
        onPointerDown={(e: any) => { if (!d || !c.canControl) return; e.currentTarget.setPointerCapture(e.pointerId); setDrag(where(e)); }} onPointerMove={(e: any) => { if (drag !== null) setDrag(where(e)); }}
        onPointerUp={() => { if (drag !== null) { c.control("seek", { position: drag }); setDrag(null); } }} onPointerCancel={() => setDrag(null)}
        onKeyDown={(e: any) => { const k = { ArrowLeft: -10, ArrowRight: 10, PageDown: -60, PageUp: 60 }[e.key as string]; if (k) { e.preventDefault(); c.control("seek", { position: Math.min(d, Math.max(0, c.target() + k)) }); } }}>
        <span className="rail"><i className="buf" style={{ width: `${pct(mine + (c.player?.ahead() ?? 0))}%` }} /><i className="done" style={{ width: `${pct(at)}%` }} /></span>
        {theirs !== null && <span className="light them" style={{ left: `${pct(theirs)}%` }} title={`${c.partner?.name}: ${clock(theirs)}`} />}<span className="light you" style={{ left: `${pct(at)}%` }} />
      </div><span className="time">{clock(d)}</span></div>
  );
}
function Volume() {
  const p = usePrefs(), was = useRef(1);
  return <span className="vol"><button className="icon-btn" aria-label={p.volume ? "Mute film" : "Unmute film"} onClick={() => { if (p.volume) was.current = p.volume; prefs.set({ volume: p.volume ? 0 : was.current }); }}>{p.volume ? <LuVolume2 /> : <LuVolumeX />}</button><input type="range" min={0} max={1} step={0.05} value={p.volume} aria-label="Film volume" onChange={(e: any) => prefs.set({ volume: +e.target.value })} /></span>;
}
function Controls({ c, s, openWatch }: { c: RoomClient; s: RoomState; openWatch: () => void }) {
  const pb = s.room!.playback, m = s.media!, [eps, setEps] = useState<Media[]>([]), lock = !c.canControl;
  useEffect(() => { if (m.series) api("GET", `/api/rooms/${s.room!.id}/episodes`).then((r) => setEps(r.episodes), () => {}); else setEps([]); }, [m.id, m.series]);
  const next = eps[eps.findIndex((e) => e.id === m.id) + 1], fresh = !pb.playing && pb.position < 1;
  return <>
    <Thread c={c} s={s} />
    <div className="ctl-row">
      <button className="icon-btn play" disabled={lock || !s.playerReady} onClick={() => c.toggle()} aria-label={pb.playing ? "Pause" : "Play"}>{pb.playing ? <LuPause /> : <LuPlay />}</button>
      <button className="icon-btn" disabled={lock} onClick={() => c.control("seek", { position: Math.max(0, c.target() - 10) })} aria-label="Back 10 seconds"><LuRotateCcw /></button>
      <button className="icon-btn" disabled={lock} onClick={() => c.control("seek", { position: c.target() + 10 })} aria-label="Forward 10 seconds"><LuRotateCw /></button>
      {fresh && !lock && <button className="btn" disabled={!s.playerReady || !!s.countdownAt} onClick={() => c.countdown()}><LuTimer /> 3, 2, 1</button>}
      <Volume />
      <select className="speed" value={pb.rate} disabled={lock} aria-label="Speed" onChange={(e: any) => c.control("rate", { rate: +e.target.value })}>{[0.5, 0.75, 1, 1.25, 1.5, 2].map((r) => <option key={r} value={r}>{r}×</option>)}</select>
      {next && <button className="icon-btn" disabled={lock} onClick={() => c.control("load", { mediaId: next.id })} aria-label={`Next episode: ${next.title}`}><LuSkipForward /></button>}
      <button className="now plain" onClick={openWatch}>{m.series ? `${m.series} ${epName(m)}` : m.title}</button>
    </div>
  </>;
}
function Count({ at }: { at: number }) {
  useTicker(100);
  const n = Math.ceil((at - 500 - socket.clock.now()) / 1000);
  return at + 1500 > socket.clock.now() ? <div className="count" role="status" key={n}>{n > 0 ? n : "Enjoy"}</div> : null;
}

const EMOJI = ["❤️", "😂", "😭", "😍", "🔥", "😱", "👏", "💋", "🥰", "🍿"];
const ReactButton = memo(function ReactButton({ c }: { c: RoomClient }) {
  const [open, setOpen] = useState(false);
  return <span className="reacts">{open && <span className="react-tray">{EMOJI.map((e) => <button key={e} onClick={() => c.burst(e)} aria-label={`React ${e}`}>{e}</button>)}</span>}<button className="icon-btn" aria-expanded={open} onClick={() => setOpen(!open)} aria-label="React"><LuSmile /></button></span>;
});
/** Reactions go straight into the page, bypassing React, so a flurry can't cost film frames. */
function Bursts({ c }: { c: RoomClient }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => c.onBurst((e, mine) => {
    const host = box.current;
    if (!host || host.childElementCount > 60) return;
    const calm = prefs.get().calm || matchMedia("(prefers-reduced-motion: reduce)").matches, n = e === "🍿" && !calm ? 9 : 1;
    for (let i = 0; i < n; i++) {
      const x = document.createElement("span"), start = (mine ? 62 : 14) + Math.random() * 22, w = (Math.random() - 0.5) * 140;
      x.textContent = e; x.style.left = `${start}%`; host.append(x);
      const h = host.clientHeight, move = calm ? [{ opacity: 0 }, { opacity: 1 }, { opacity: 0 }]
        : e === "🍿" ? [{ transform: "translate(0,0)", opacity: 1 }, { transform: `translate(${w}px,${-h * (0.45 + Math.random() * 0.3)}px) rotate(${w}deg)`, opacity: 1, offset: 0.45, easing: "ease-in" }, { transform: `translate(${w * 1.7}px,20px) rotate(${w * 3}deg)`, opacity: 0.6 }]
        : [{ transform: "translate(0,0) scale(.5)", opacity: 0 }, { transform: `translate(${w * 0.2}px,${-h * 0.15}px) scale(1.15)`, opacity: 1, offset: 0.15 }, { transform: `translate(${w * 0.6}px,${-h * 0.75}px) scale(1)`, opacity: 0 }];
      x.animate(move as any, { duration: e === "🍿" ? 1500 + Math.random() * 500 : 3200, easing: "ease-out", delay: i * 25 }).onfinish = () => x.remove();
    }
  }), [c]);
  return <div ref={box} className="bursts" aria-hidden="true" />;
}

function Faces({ s, c, me, small }: { s: RoomState; c: RoomClient; me: Ctx["me"]; small?: boolean }) {
  const p = c.partner, theirs = useStream(s.remoteCall, s.streamRev), mine = useStream(s.cam ? s.localCall : null, s.streamRev);
  const pip = async () => { try { if (document.pictureInPictureElement) await document.exitPictureInPicture(); else await theirs.current.requestPictureInPicture(); } catch { c.say("Your browser can't float this video."); } };
  return (
    <div className={small ? "faces small" : "faces"}>
      <div className="face them"><video ref={theirs} muted playsInline autoPlay hidden={!p?.cam} />{!p?.cam && (p ? <Avatar user={p} size={small ? 40 : 64} /> : <span className="muted">Empty seat</span>)}
        {p && <span className="tag">{!p.mic && <LuMicOff aria-label="Muted" />}{p.connected ? p.name : `${p.name} is away`}</span>}
        {p?.cam && document.pictureInPictureEnabled && <button className="icon-btn pip" onClick={pip} aria-label="Picture in picture"><LuPictureInPicture2 /></button>}</div>
      <div className="face you"><video ref={mine} muted playsInline autoPlay hidden={!s.cam} className="mirror" />{!s.cam && <Avatar user={me.user} size={small ? 28 : 64} />}{!small && <span className="tag">{!s.mic && <LuMicOff aria-label="Muted" />}You</span>}</div>
    </div>
  );
}

const Chat = memo(function Chat({ c, s, me }: { c: RoomClient; s: RoomState; me: Ctx["me"] }) {
  const room = s.room!, list = useRef<HTMLOListElement>(null), box = useRef<HTMLTextAreaElement>(null), typed = useRef(0), [picker, setPicker] = useState<"" | "emoji" | "gif">(""), [on, setOn] = useState(""), [busy, setBusy] = useState(false);
  const last = room.messages.at(-1), stick = useRef(true);
  useLayoutEffect(() => { if (stick.current || last?.userId === me.user.id) list.current?.scrollTo(0, 1e9); }, [room.messages.length, s.typing]);
  useEffect(() => {
    const theirs = room.messages.findLast((m) => m.userId !== me.user.id);
    const seen = () => { if (theirs && document.visibilityState === "visible" && room.reads[me.user.id] !== theirs.id) c.send({ t: "read", id: theirs.id }); };
    seen(); document.addEventListener("visibilitychange", seen);
    return () => document.removeEventListener("visibilitychange", seen);
  }, [last?.id]);
  const submit = () => { const t = box.current!.value.trim(); if (!t) return; if (c.chat("text", t.slice(0, 2000))) { box.current!.value = ""; typed.current = 0; c.send({ t: "typing", on: false }); } setPicker(""); };
  const picture = async (f?: File | null) => { if (!f) return; setBusy(true); try { c.chat(f.type === "image/gif" ? "gif" : "image", await uploadImage(f)); } catch (e: any) { c.say(e.message); } setBusy(false); };
  const readId = c.partner && room.reads[c.partner.id], readAt = room.messages.findIndex((m) => m.id === readId), seenId = room.messages.findLast((m, i) => m.userId === me.user.id && i <= readAt)?.id;
  return (
    <section className="chat" aria-label="Chat">
      <ol ref={list} onScroll={(e: any) => { const x = e.currentTarget; stick.current = x.scrollHeight - x.scrollTop - x.clientHeight < 80; }}>
        {!room.messages.length && <li className="chat-empty">Say something. Messages stay with this room.</li>}
        {room.messages.map((m, i) => <Line key={m.cid || m.id} m={m} mine={m.userId === me.user.id} head={i === 0 || m.at - room.messages[i - 1].at > 300_000} seen={m.id === seenId} open={on === m.id} toggle={() => setOn(on === m.id ? "" : m.id)} react={(e) => { c.send({ t: "react", id: m.id, emoji: e }); setOn(""); }} />)}
        {s.typing && <li className="typing" role="status" aria-label={`${c.partner?.name} is typing`}><i /><i /><i /></li>}
      </ol>
      {picker === "emoji" && <div className="picker">{["😀", "😂", "🥹", "😍", "🥰", "😘", "😭", "😱", "😴", "🤔", "🙈", "😏", "❤️", "💜", "💔", "🔥", "👏", "👀", "🍿", "🍕", "🍷", "🌙", "✨", "🎬"].map((e) => <button key={e} onClick={() => { box.current!.setRangeText(e, box.current!.selectionStart, box.current!.selectionEnd, "end"); box.current!.focus(); }}>{e}</button>)}</div>}
      {picker === "gif" && <Gifs pick={(u) => { c.chat("gif", u); setPicker(""); }} />}
      <form onSubmit={(e: any) => { e.preventDefault(); submit(); }}>
        <button type="button" className="icon-btn" aria-label="Emoji" aria-expanded={picker === "emoji"} onClick={() => setPicker(picker === "emoji" ? "" : "emoji")}><LuSmile /></button>
        {me.features.gifs && <button type="button" className="icon-btn gif" aria-label="GIFs" aria-expanded={picker === "gif"} onClick={() => setPicker(picker === "gif" ? "" : "gif")}>GIF</button>}
        <label className="icon-btn" aria-label="Send a picture or GIF"><LuImage /><input type="file" accept="image/*" hidden disabled={busy} onChange={(e: any) => { picture(e.target.files[0]); e.target.value = ""; }} /></label>
        <textarea ref={box} rows={1} maxLength={2000} placeholder={busy ? "Sending picture…" : "Message"} aria-label="Message" enterKeyHint="send"
          onPaste={(e: any) => { const f = [...e.clipboardData.files].find((x: any) => x.type.startsWith("image/")) as File; if (f) { e.preventDefault(); picture(f); } }}
          onInput={(e: any) => { const now = Date.now(), any = !!e.target.value; if (any && now - typed.current > 2500) { typed.current = now; c.send({ t: "typing", on: true }); } if (!any) { typed.current = 0; c.send({ t: "typing", on: false }); } }}
          onKeyDown={(e: any) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } }} />
        <button className="icon-btn send" aria-label="Send"><LuSend /></button>
      </form>
    </section>
  );
}, (a, b) => a.s.room === b.s.room && a.s.typing === b.s.typing);
function Line({ m, mine, head, seen, open, toggle, react }: { m: Message; mine: boolean; head: boolean; seen: boolean; open: boolean; toggle: () => void; react: (e: string) => void }) {
  const big = m.kind === "text" && /^(\p{Extended_Pictographic}|\p{Emoji_Modifier}|\u200d|\ufe0f){1,8}$/u.test(m.body), pending = m.id.length < 20;
  return (
    <li className={`${mine ? "mine" : "theirs"} ${pending ? "pending" : ""}`}>
      {head && <time dateTime={new Date(m.at).toISOString()}>{new Date(m.at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}</time>}
      <button className={`bubble ${m.kind} ${big ? "big" : ""}`} onClick={toggle} title={new Date(m.at).toLocaleString()} aria-expanded={open}>{m.kind === "text" ? m.body : <img src={m.body} alt={m.kind === "gif" ? "GIF" : "Picture"} loading="lazy" />}
        {Object.keys(m.reactions).length > 0 && <span className="got">{Object.keys(m.reactions).join("")}</span>}</button>
      {open && !pending && <span className="react-row">{["❤️", "😂", "😭", "😍", "🔥", "👍"].map((e) => <button key={e} onClick={() => react(e)} aria-label={`React ${e}`}>{e}</button>)}</span>}
      {seen && <span className="seen"><LuCheck /> Seen</span>}
    </li>
  );
}
function Gifs({ pick }: { pick: (u: string) => void }) {
  const [q, setQ] = useState(""), [g, setG] = useState<any[]>([]), [err, setErr] = useState("");
  useEffect(() => { const t = setTimeout(() => api("GET", "/api/gifs?q=" + encodeURIComponent(q)).then((r) => { setG(r.gifs); setErr(""); }, (e) => setErr(e.message)), 350); return () => clearTimeout(t); }, [q]);
  return <div className="picker gifs"><input value={q} onChange={(e: any) => setQ(e.target.value)} placeholder="Search GIPHY" aria-label="Search GIFs" autoFocus /><Err>{err}</Err><div>{g.map((x) => <button key={x.url} onClick={() => pick(x.url)}><img src={x.url} alt={x.alt} loading="lazy" /></button>)}</div></div>;
}

/* ---- Panels ---- */
function Watch({ c, me, media, close }: { c: RoomClient; me: Ctx["me"]; media: Media | null; close: () => void }) {
  const { media: lib, load } = useLibrary(), [adding, setAdding] = useState(false), [eps, setEps] = useState<Media[]>([]);
  useEffect(() => { if (media?.series) api("GET", `/api/rooms/${c.id}/episodes`).then((r) => setEps(r.episodes), () => {}); }, [media?.id]);
  const pick = (m: Media) => { c.control("load", { mediaId: m.id }); close(); };
  const fav = async () => { await api("POST", `/api/media/${media!.id}/favourite`, { on: !media!.favourite }).catch(() => {}); c.set({ media: { ...media!, favourite: !media!.favourite } }); };
  if (adding) return <AddVideo onClose={() => setAdding(false)} onAdded={load} />;
  const row = (m: Media) => <li key={m.id}><button className="pick-row" disabled={!m.sources.length || !c.canControl} aria-current={m.id === media?.id} onClick={() => pick(m)}><Poster media={m} /><span><b>{m.series && !eps.includes(m) ? `${m.series}: ${m.title}` : m.title}</b><span className="muted">{m.id === media?.id ? "Playing now" : mediaState(m)}</span></span></button></li>;
  return (
    <Dialog title="Choose a video" onClose={close} wide>
      {!c.canControl && <p className="muted">The host is choosing for this room.</p>}
      {media && <div className="row between"><span>Playing <b>{media.title}</b></span><button className={media.favourite ? "btn loved" : "btn"} aria-pressed={media.favourite} onClick={fav}><LuHeart /> {media.favourite ? "Favourite" : "Add to favourites"}</button></div>}
      <UploadRows />
      {eps.length > 1 && <><h3>{media!.series}</h3><ul className="pick-list">{eps.map(row)}</ul></>}
      <h3>Library</h3>
      {lib?.length ? <ul className="pick-list">{lib.filter((m) => !eps.some((e) => e.id === m.id)).map(row)}</ul> : lib && <p className="muted">Your library is empty. Add a video, or share your screen instead.</p>}
      <div className="row"><button className="btn primary" onClick={() => setAdding(true)}><LuPlus /> Add a video</button>{media && c.canControl && <button className="btn quiet" onClick={() => { c.control("load", { mediaId: null }); close(); }}>Clear the screen</button>}</div>
    </Dialog>
  );
}
export function QualityFields({ levels = [] as number[] }) {
  const p = usePrefs();
  return <>
    {levels.length > 1 && <label className="field"><span>Film quality</span><select value={p.filmHeight} onChange={(e: any) => prefs.set({ filmHeight: +e.target.value })}><option value={0}>Automatic</option>{levels.map((l) => <option key={l} value={l}>{l}p</option>)}</select></label>}
    <label className="field"><span>Screen share, at most</span><select value={p.shareHeight} onChange={(e: any) => prefs.set({ shareHeight: +e.target.value })}><option value={1080}>1080p</option><option value={720}>720p</option><option value={540}>540p, for slow connections</option><option value={360}>360p, saves mobile data</option></select><small>Together lowers this by itself when your connection dips.</small></label>
    <label className="field"><span>Your camera, at most</span><select value={p.callKbps} onChange={(e: any) => prefs.set({ callKbps: +e.target.value })}><option value={900}>High</option><option value={500}>Standard</option><option value={200}>Low</option><option value={0}>Voice only</option></select></label>
  </>;
}
function Quality({ s, c, close }: { s: RoomState; c: RoomClient; close: () => void }) {
  useTicker(1000);
  const n = s.net, pl = c.player, st = s.partnerStatus, pb = s.room!.playback, gap = st && pl && !st.buffering ? Math.abs(pl.time() - st.position - (pb.playing && !pb.waitingFor.length ? ((performance.now() - st.at + st.rtt / 2) / 1000) * pb.rate : 0)) : null;
  const rows: [string, string][] = [["Ping to partner", n ? `${Math.round(n.rtt)} ms` : "Not connected"], ["Ping to server", `${Math.round(socket.clock.rtt)} ms`]];
  if (n) rows.push(["Packet loss", `${(n.loss * 100).toFixed(1)}%`], ["Jitter", `${n.jitter.toFixed(0)} ms`], ["Room to send", n.availKbps ? `${(n.availKbps / 1000).toFixed(1)} Mbps` : "Measuring"], ["Sending", `${(n.outKbps / 1000).toFixed(1)} Mbps${n.outHeight ? `, ${n.outHeight}p ${n.codec}` : ""}`], ["Receiving", `${(n.inKbps / 1000).toFixed(1)} Mbps${n.inHeight ? `, ${n.inHeight}p at ${Math.round(n.inFps)} fps` : ""}`], ["Route", n.relayed ? "Through a relay" : "Direct"]);
  if (pl) rows.push(["Film loaded ahead", `${Math.round(pl.ahead())} s`], ["Frames dropped", String(pl.dropped() + (n?.inDropped ?? 0))]);
  if (gap !== null) rows.push(["Gap between you", gap < 0.05 ? "Under 50 ms" : gap < 1 ? `About ${Math.round(gap * 1000)} ms` : `${gap.toFixed(1)} s`]);
  return <Dialog title="Connection and quality" onClose={close}><dl className="stats">{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl><QualityFields levels={pl?.levels()} /></Dialog>;
}
function Mood({ c, s, close, toast }: { c: RoomClient; s: RoomState; close: () => void; toast: (t: string) => void }) {
  const r = s.room!, set = (x: object) => c.send({ t: "theme", ...x });
  return <Dialog title="Room mood" onClose={close}>{!c.isHost ? <p className="muted">The host sets the mood for this room.</p> : <>
    <div className="themes">{THEMES.map(([k, n]) => <label key={k} data-theme={k}><input type="radio" name="t" checked={r.theme === k} onChange={() => set({ theme: k })} /><i />{n}</label>)}</div>
    <div className="row"><label className="btn"><LuImage /> {r.background ? "Change background" : "Use your own picture"}<input type="file" accept="image/*" hidden onChange={async (e: any) => { const f = e.target.files[0]; if (f) try { set({ background: await uploadImage(f, 2000) }); } catch (x: any) { toast(x.message); } }} /></label>{r.background && <button className="btn quiet" onClick={() => set({ background: null })}>Remove picture</button>}</div></>}</Dialog>;
}
function Host({ c, s, close }: { c: RoomClient; s: RoomState; close: () => void }) {
  const r = s.room!, p = c.partner, name = p?.name || "Your partner", [ask, setAsk] = useState<"" | "remove" | "end">("");
  if (ask === "remove") return <Confirm title={`Remove ${name}?`} body="They leave the room now and can't rejoin it with this link." action={`Remove ${name}`} onClose={close} onYes={() => c.send({ t: "remove" })} />;
  if (ask === "end") return <Confirm title="End the watch party?" body="The room closes for both of you. Your watch history keeps your place." action="End watch party" onClose={close} onYes={() => { c.send({ t: "end" }); go("/"); }} />;
  return <Dialog title="Host controls" onClose={close}>
    <label className="switch"><span><b>{name} can control the film</b><small>Play, pause, skip, speed and choosing videos</small></span><input type="checkbox" role="switch" checked={r.perms.partnerControl} onChange={(e: any) => c.send({ t: "perms", ...r.perms, partnerControl: e.target.checked })} /></label>
    <label className="switch"><span><b>{name} can share their screen</b><small>Turning this off stops a share in progress</small></span><input type="checkbox" role="switch" checked={r.perms.partnerShare} onChange={(e: any) => c.send({ t: "perms", ...r.perms, partnerShare: e.target.checked })} /></label>
    <div className="row"><button className="btn" disabled={!p} onClick={() => setAsk("remove")}><LuUserX /> Remove {p?.name || "partner"}</button><button className="btn danger" onClick={() => setAsk("end")}>End watch party</button></div>
  </Dialog>;
}
