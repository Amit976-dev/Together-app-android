import { useCallback, useEffect, useState } from "react";
import { LuCheck, LuFilm, LuHeart, LuLink, LuPencil, LuPlay, LuPlus, LuTrash2, LuUpload, LuX } from "react-icons/lu";
import type { Media } from "../../shared/types.ts";
import { api, uploadImage, uploadVideo } from "../lib/api.ts";
import { install, useInstall } from "../lib/app.ts";
import { socket } from "../lib/socket.ts";
import { ago, Avatar, Confirm, type Ctx, Dialog, epName, Err, Field, go, Link, Poster, shareLink, span, useAction } from "../ui.tsx";

export const THEMES = [["velvet", "Velvet"], ["rooftop", "Rooftop"], ["candle", "Candlelight"], ["snow", "Snowed in"]] as const;
export function useData<T>(path: string): [T | null, () => void, string] {
  const [d, set] = useState<T | null>(null), [err, setErr] = useState("");
  const load = useCallback(() => { api<T>("GET", path).then((x) => { set(x); setErr(""); }, (e) => setErr(e.message)); }, [path]);
  useEffect(load, [load]);
  return [d, load, err];
}

/* ---- Dashboard ---- */
export function Dashboard({ me, toast }: Ctx) {
  const [d, load, err] = useData<any>("/api/dashboard");
  const [list, loadList] = useData<any>("/api/watchlist");
  const p = me.partner, h = new Date().getHours();
  const hello = h < 5 ? "Still up" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
  return (
    <div className="page">
      <section className="welcome">
        <div>
          <h1>{hello}, {me.user.name}</h1>
          <p className="muted">{p ? (p.online ? `${p.name} is online now.` : `${p.name} is away. Send a movie night invite and it'll be waiting.`) : "Invite your partner to fill the other seat."}</p>
          <div className="row"><Link to="/create" className="btn primary big"><LuPlay /> Start watch party</Link><Link to="/join" className="btn big">Join watch party</Link></div>
        </div>
        {p ? <Link to="/partner" className="pair" aria-label={`You and ${p.name}`}><Avatar user={me.user} size={92} /><Avatar user={p} size={92} dot={!!p.online} /></Link>
          : <Link to="/partner" className="pair empty"><Avatar user={me.user} size={92} /><span className="seat"><LuPlus /></span></Link>}
      </section>
      <InstallCard />
      <Err>{err}</Err>
      {d?.rooms.length > 0 && <section><h2>Open rooms</h2><ul className="rooms">{d.rooms.map((r: any) => (
        <li key={r.id} data-theme={r.theme}><Link to={`/room/${r.id}`}><b>{r.name}</b><span className="muted">{r.mine ? "You're hosting" : "You have a seat"}, {ago(r.createdAt).toLowerCase()}</span></Link></li>))}</ul></section>}
      {d && <section className="night">
        <h2>Our movie night</h2>
        {p ? <dl>
          <div><dt>Titles watched together</dt><dd>{d.stats.titles}</dd></div><div><dt>Time spent together</dt><dd>{span(d.stats.seconds)}</dd></div>
          <div><dt>Favourite genre</dt><dd>{d.stats.genre || "Still deciding"}</dd></div><div><dt>Recently finished</dt><dd className="list">{d.stats.recent.length ? d.stats.recent.join(", ") : "Your first film goes here"}</dd></div>
        </dl> : <p className="muted">Connect with your partner and your shared films, hours and favourite genre appear here. <Link to="/partner">Invite your partner</Link></p>}
      </section>}
      <section><div className="head"><h2>Recently watched</h2><Link to="/history">Watch history</Link></div>
        {d && (d.recent.length ? <div className="shelf">{d.recent.map((x: any) => <Card key={x.item} media={x.media} title={x.title} sub={ago(x.at)} progress={x.duration ? x.position / x.duration : 0} to={x.media ? `/create?media=${x.item}&at=${Math.floor(x.position)}` : undefined} />)}</div>
          : <p className="empty">Nothing yet. Films show up here once you've started one, so you can pick up where you left off.</p>)}</section>
      <div className="two">
        <section><h2>Favourites</h2>
          {d && (d.favourites.length ? <div className="shelf small">{d.favourites.map((f: any) => <Card key={f.media.id} media={f.media} title={f.media.title} sub={f.both ? "You both love this" : ""} to={`/create?media=${f.media.id}`} />)}</div>
            : <p className="empty">Tap the heart on a film in your <Link to="/library">library</Link> to keep it here.</p>)}</section>
        <Watchlist items={list?.items} me={me} reload={loadList} toast={toast} />
      </div>
    </div>
  );
}
/** Shown on phones until Together is on the home screen. */
export function InstallCard({ always }: { always?: boolean }) {
  const s = useInstall(), [hidden, setHidden] = useState(() => { try { return !!localStorage.getItem("together.noinstall"); } catch { return false; } });
  if (s === "done") return always ? <p className="muted">Together is installed on this device.</p> : null;
  if (!always && (hidden || !matchMedia("(pointer: coarse)").matches)) return null;
  return (
    <section className="install"><img src="/icon-192.png" alt="" width={56} height={56} />
      <div><b>Get the Together app</b><p className="muted">{s === "ready" ? "Opens full screen from your home screen, with movie night notifications." : s === "ios" ? "In Safari, tap the Share button, then “Add to Home Screen”." : "Open your browser's menu and choose “Install app” or “Add to Home screen”."}</p></div>
      <div className="row">{s === "ready" && <button className="btn primary" onClick={install}>Install</button>}{!always && <button className="icon-btn" aria-label="Hide this" onClick={() => { setHidden(true); try { localStorage.setItem("together.noinstall", "1"); } catch {} }}><LuX /></button>}</div>
    </section>
  );
}
function Card({ media, title, sub, progress, to }: { media: Media | null; title: string; sub?: string; progress?: number; to?: string }) {
  const in_ = <><Poster media={media}>{!!progress && progress > 0.01 && <i className="bar" style={{ width: `${Math.min(100, progress * 100)}%` }} />}</Poster><b>{title}</b>{sub && <span className="muted">{sub}</span>}</>;
  return to ? <Link to={to} className="card">{in_}</Link> : <div className="card">{in_}</div>;
}
function Watchlist({ items, me, reload, toast }: any) {
  const add = async (e: any) => {
    e.preventDefault();
    const f = e.target, title = f.title.value.trim();
    if (title) try { await api("POST", "/api/watchlist", { title }); f.reset(); reload(); } catch (x: any) { toast(x.message); }
  };
  const act = (m: string, id: string, b?: object) => api(m, `/api/watchlist/${id}`, b).then(reload, (x) => toast(x.message));
  return (
    <section><h2>Our watchlist</h2>
      <form className="inline" onSubmit={add}><input name="title" aria-label="Film or series to watch" placeholder="Film or series" maxLength={120} /><button className="btn">Add</button></form>
      {items?.length ? <ul className="watchlist">{items.map((i: any) => (
        <li key={i.id} className={i.done ? "done" : ""}>
          <label><input type="checkbox" checked={!!i.done} onChange={() => act("PATCH", i.id, { done: !i.done })} />{i.title}</label>
          <span className="muted">{i.userId === me.user.id ? "you" : me.partner?.name}</span>
          <button className="icon-btn" aria-label={`Remove ${i.title}`} onClick={() => act("DELETE", i.id)}><LuX /></button>
        </li>))}</ul> : items && <p className="empty">Add the ones you keep saying you'll watch. You both see this list.</p>}
    </section>
  );
}

/* ---- Library ---- */
type Up = { id: number; name: string; progress: number; error: string; stop: AbortController };
let uploads: Up[] = [];
const upSubs = new Set<() => void>();
const poke = () => { uploads = [...uploads]; for (const f of upSubs) f(); };
function startUpload(file: File, details: object, done: (id: string) => void) {
  const u: Up = { id: Date.now() + Math.random(), name: file.name, progress: 0, error: "", stop: new AbortController() };
  uploads.push(u); poke();
  const guard = (e: BeforeUnloadEvent) => e.preventDefault();
  addEventListener("beforeunload", guard);
  uploadVideo(file, details, (p) => { u.progress = p; poke(); }, u.stop.signal)
    .then((id) => { uploads = uploads.filter((x) => x !== u); done(id); }, (e) => { if (u.stop.signal.aborted) uploads = uploads.filter((x) => x !== u); else u.error = e.message; })
    .finally(() => { removeEventListener("beforeunload", guard); poke(); });
}
function useUploads() { const [, f] = useState(0); useEffect(() => { const g = () => f((n: number) => n + 1); upSubs.add(g); return () => { upSubs.delete(g); }; }, []); return uploads; }

export const GENRES = ["Action", "Animation", "Comedy", "Documentary", "Drama", "Fantasy", "Horror", "Musical", "Mystery", "Romance", "Sci-fi", "Thriller"];
function Details({ m }: { m?: Media }) {
  const [series, setSeries] = useState(!!m?.series);
  return <>
    <Field label="Title" name="title" maxLength={200} defaultValue={m?.title} placeholder={m ? "" : "We'll use the file name if you leave this empty"} />
    <label className="field"><span>Genre</span><select name="genre" defaultValue={m?.genre || ""}><option value="">Not set</option>{GENRES.map((g) => <option key={g}>{g}</option>)}</select></label>
    <label className="check"><input type="checkbox" checked={series} onChange={(e: any) => setSeries(e.target.checked)} /> This is an episode of a series</label>
    {series && <div className="three"><Field label="Series" name="series" required defaultValue={m?.series || ""} maxLength={120} /><Field label="Season" name="season" type="number" min={0} max={999} defaultValue={m?.season ?? 1} /><Field label="Episode" name="episode" type="number" min={0} max={9999} defaultValue={m?.episode ?? 1} /></div>}
  </>;
}
const read = (f: HTMLFormElement) => { const b: any = Object.fromEntries(new FormData(f)); for (const k of ["season", "episode"]) b[k] = b[k] ? Number(b[k]) : null; delete b.file; return b; };
export function AddVideo({ onClose, onAdded }: { onClose: () => void; onAdded: (id: string) => void }) {
  const [tab, setTab] = useState<"file" | "link">("file"), [file, setFile] = useState<File | null>(null), a = useAction();
  const submit = (e: any) => {
    e.preventDefault();
    const b = read(e.target);
    if (tab === "file") { if (!file) return a.setError("Choose a video file first."); startUpload(file, b, onAdded); return onClose(); }
    a.run(async () => { const r = await api("POST", "/api/media/url", b); onAdded(r.media.id); onClose(); });
  };
  return (
    <Dialog title="Add a video" onClose={onClose}>
      <div className="seg" role="group" aria-label="Source"><button aria-pressed={tab === "file"} onClick={() => setTab("file")}><LuUpload /> Upload a file</button><button aria-pressed={tab === "link"} onClick={() => setTab("link")}><LuLink /> Use a link</button></div>
      <form onSubmit={submit}>
        {tab === "file" ? <label className="drop"><input type="file" name="file" accept="video/*,.mkv,.ts,.flv" onChange={(e: any) => setFile(e.target.files[0] || null)} /><LuFilm /><span>{file ? file.name : "Choose a video from this device"}</span></label>
          : <Field label="Video link" name="url" type="url" required placeholder="https://" hint="A direct .mp4, .webm or .m3u8 link, or a YouTube link. Only add videos you're allowed to watch and share." />}
        <Details /><Err>{a.error}</Err>
        <div className="row end"><button type="button" className="btn quiet" onClick={onClose}>Cancel</button><button className="btn primary" disabled={a.busy}>{tab === "file" ? "Upload" : "Add video"}</button></div>
      </form>
    </Dialog>
  );
}
export function useLibrary() {
  const [d, load, err] = useData<{ media: Media[] }>("/api/media");
  useEffect(() => socket.on((m) => { if (m.t === "media" || m.t === "couple") load(); }), [load]);
  return { media: d?.media ?? null, load, err };
}
export function UploadRows() {
  const ups = useUploads();
  return ups.length ? <ul className="uploads">{ups.map((u) => <li key={u.id}><span>{u.name}</span>{u.error ? <em>{u.error}</em> : <progress value={u.progress} aria-label={`Uploading ${u.name}`} />}<span className="muted">{u.error ? "" : `${Math.floor(u.progress * 100)}%`}</span>
    <button className="icon-btn" aria-label={u.error ? "Dismiss" : "Cancel upload"} onClick={() => { if (u.error) { uploads = uploads.filter((x) => x !== u); poke(); } else u.stop.abort(); }}><LuX /></button></li>)}</ul> : null;
}
export const mediaState = (m: Media) => (m.status === "processing" ? (m.sources.length ? `Ready to watch. Improving streaming, ${Math.round(m.progress * 100)}%` : `Preparing, ${Math.round(m.progress * 100)}%`) : m.status === "failed" ? m.error || "Couldn't be read" : [epName(m), m.genre, m.duration && span(m.duration)].filter(Boolean).join(", "));
export function Library({ me, toast }: Ctx) {
  const { media, load, err } = useLibrary(), [adding, setAdding] = useState(false), [edit, setEdit] = useState<Media | null>(null), [del, setDel] = useState<Media | null>(null), a = useAction();
  const fav = (m: Media) => api("POST", `/api/media/${m.id}/favourite`, { on: !m.favourite }).then(load, (e) => toast(e.message));
  return (
    <div className="page">
      <div className="head"><h1>Library</h1><button className="btn primary" onClick={() => setAdding(true)}><LuPlus /> Add a video</button></div>
      <Err>{err}</Err><UploadRows />
      {media?.length === 0 && <div className="blank"><LuFilm /><h2>Bring the first film</h2><p>Upload one of your own videos or paste a link. {me.partner ? `${me.partner.name} will see it too.` : "Your partner will see it once you're connected."}</p><button className="btn" onClick={() => setAdding(true)}>Add a video</button></div>}
      <div className="grid">{media?.map((m) => (
        <article key={m.id} className="card">
          <button className="plain" disabled={!m.sources.length} onClick={() => go(`/create?media=${m.id}`)} aria-label={`Watch ${m.title}`}><Poster media={m}>{m.status === "processing" && <i className="bar" style={{ width: `${m.progress * 100}%` }} />}</Poster></button>
          <b>{m.series ? `${m.series}: ${m.title}` : m.title}</b><span className={m.status === "failed" ? "bad" : "muted"}>{mediaState(m)}</span>
          <div className="card-acts">
            <button className={m.favourite ? "icon-btn loved" : "icon-btn"} aria-pressed={m.favourite} aria-label="Favourite" onClick={() => fav(m)}><LuHeart /></button>
            {m.ownerId === me.user.id ? <><button className="icon-btn" aria-label="Edit details" onClick={() => setEdit(m)}><LuPencil /></button><button className="icon-btn" aria-label="Delete" onClick={() => setDel(m)}><LuTrash2 /></button></> : <span className="muted">Added by {me.partner?.name}</span>}
          </div>
        </article>))}</div>
      {adding && <AddVideo onClose={() => setAdding(false)} onAdded={load} />}
      {edit && <Dialog title="Edit details" onClose={() => setEdit(null)}><form onSubmit={(e: any) => { e.preventDefault(); const b = read(e.target); a.run(async () => { await api("PATCH", `/api/media/${edit.id}`, b); setEdit(null); load(); }); }}><Details m={edit} /><Err>{a.error}</Err><div className="row end"><button className="btn primary" disabled={a.busy}>Save details</button></div></form></Dialog>}
      {del && <Confirm title={`Delete “${del.title}”?`} body="The video is removed for both of you and can't be recovered. Your watch history stays." action="Delete video" onClose={() => setDel(null)} onYes={() => api("DELETE", `/api/media/${del.id}`).then(load, (e) => toast(e.message))} />}
    </div>
  );
}

/* ---- Create and join ---- */
export let freshRoom = "";
export function Create({ me }: Ctx) {
  const q = new URLSearchParams(location.search), at = Number(q.get("at")) || 0;
  const { media, load } = useLibrary(), [pick, setPick] = useState(q.get("media") || ""), [theme, setTheme] = useState("velvet"), [adding, setAdding] = useState(false), a = useAction();
  const submit = (e: any) => {
    e.preventDefault();
    const f = new FormData(e.target);
    a.run(async () => {
      const r = await api("POST", "/api/rooms", { name: f.get("name"), theme, mediaId: pick || null, position: pick === q.get("media") ? at : 0, notify: !!f.get("notify") });
      freshRoom = r.id; go(`/room/${r.id}`);
    });
  };
  const ready = media?.filter((m) => m.sources.length) ?? [];
  return (
    <div className="page narrow"><h1>Start a watch party</h1>
      <form onSubmit={submit}>
        <Field label="Room name" name="name" maxLength={60} placeholder={`${me.user.name}'s movie night`} />
        <fieldset><legend>What are you watching?</legend>
          <div className="picks">
            <label className="pick"><input type="radio" name="m" checked={!pick} onChange={() => setPick("")} /><span className="poster blank-poster"><LuFilm /></span><b>Decide in the room</b><span className="muted">Or share a screen</span></label>
            {ready.map((m) => <label key={m.id} className="pick"><input type="radio" name="m" checked={pick === m.id} onChange={() => setPick(m.id)} /><Poster media={m} /><b>{m.series ? `${m.series}: ${m.title}` : m.title}</b><span className="muted">{pick === m.id && at > 60 && q.get("media") === m.id ? `Resumes at ${span(at)}` : epName(m) || (m.duration ? span(m.duration) : "")}</span></label>)}
          </div>
          <button type="button" className="btn" onClick={() => setAdding(true)}><LuPlus /> Add a video</button><UploadRows />
        </fieldset>
        <fieldset><legend>Room mood</legend><div className="themes">{THEMES.map(([k, n]) => <label key={k} data-theme={k}><input type="radio" name="t" checked={theme === k} onChange={() => setTheme(k)} /><i />{n}</label>)}</div></fieldset>
        {me.partner && <label className="check"><input type="checkbox" name="notify" defaultChecked /> Tell {me.partner.name} it's movie night</label>}
        <Err>{a.error}</Err><button className="btn primary big" disabled={a.busy}>Open the room</button>
      </form>
      {adding && <AddVideo onClose={() => setAdding(false)} onAdded={(id) => { load(); setPick(id); }} />}
    </div>
  );
}
export function Join() {
  const a = useAction();
  return (
    <div className="page narrow center"><h1>Join a watch party</h1><p className="muted">Type the six-character code your partner sent, or paste the link.</p>
      <form onSubmit={(e: any) => { e.preventDefault(); const v = e.target.code.value.trim(), code = (/room\/([a-z0-9]{6})/i.exec(v)?.[1] || v.replace(/[^a-z0-9]/gi, "")).toUpperCase(); a.run(async () => { await api("GET", `/api/rooms/${encodeURIComponent(code || "-")}`); freshRoom = code; go(`/room/${code}`); }); }}>
        <input className="code" name="code" aria-label="Room code" placeholder="ABC234" autoComplete="off" autoCapitalize="characters" spellCheck={false} autoFocus required /><Err>{a.error}</Err><button className="btn primary big" disabled={a.busy}>Take your seat</button>
      </form>
    </div>
  );
}

/* ---- Partner ---- */
export function Partner({ me, reload, toast }: Ctx) {
  const p = me.partner, code = /^\/invite\/([\w-]+)/.exec(location.pathname)?.[1];
  const [mine, setMine] = useState<any>(null), [from, setFrom] = useState<any>(null), [bye, setBye] = useState(false), a = useAction();
  useEffect(() => {
    if (p) return;
    if (code) a.run(async () => setFrom((await api("GET", `/api/invite/${code}`)).from));
    api("POST", "/api/invite").then(setMine, (e) => toast(e.message));
  }, [code, !p]);
  const accept = (c: string) => a.run(async () => { await api("POST", `/api/invite/${encodeURIComponent(c)}/accept`); await reload(); go("/partner", true); });
  if (p) return (
    <div className="page narrow center"><div className="pair big"><Avatar user={me.user} size={132} /><Avatar user={p} size={132} dot={!!p.online} /></div>
      <h1>{me.user.name} and {p.name}</h1><p className="muted">Connected since {new Date(p.since).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" })}. {p.online ? `${p.name} is online.` : `${p.name} is offline.`}</p>
      <div className="row mid"><Link to="/create" className="btn primary big">Start a watch party</Link></div>
      <button className="btn quiet" onClick={() => setBye(true)}>Disconnect from {p.name}</button>
      {bye && <Confirm title={`Disconnect from ${p.name}?`} body="You'll stop seeing each other's library, watchlist and online status. Your own history stays." action="Disconnect" onClose={() => setBye(false)} onYes={() => api("DELETE", "/api/partner").then(reload, (e) => toast(e.message))} />}
    </div>
  );
  const link = mine && `${location.origin}/invite/${mine.code}`;
  return (
    <div className="page narrow center"><div className="pair big empty"><Avatar user={me.user} size={132} />{from ? <Avatar user={from} size={132} /> : <span className="seat"><LuPlus /></span>}</div>
      {from ? <><h1>{from.name} saved you a seat</h1><p className="muted">Connect to share a library, a watchlist and your movie nights.</p><Err>{a.error}</Err><button className="btn primary big" disabled={a.busy} onClick={() => accept(code!)}><LuCheck /> Connect with {from.name}</button></> : <>
        <h1>Invite your partner</h1><p className="muted">Send this private link. It works once and expires in a week.</p>
        {mine && <div className="invite"><output>{link}</output><button className="btn primary" onClick={async () => { const t = await shareLink(link, `${me.user.name} saved you a seat on Together`); if (t) toast(t); }}>Send link</button></div>}
        <form className="inline" onSubmit={(e: any) => { e.preventDefault(); accept(e.target.code.value.split("/").pop()); }}><input name="code" aria-label="Partner's invite code" placeholder="Got a code from them?" required /><button className="btn" disabled={a.busy}>Connect</button></form><Err>{a.error}</Err></>}
    </div>
  );
}

/* ---- History ---- */
export function History({ me, toast }: Ctx) {
  const [d, load, err] = useData<any>("/api/history"), [ask, setAsk] = useState(false);
  const days: [string, any[]][] = [];
  for (const h of d?.history ?? []) { const k = ago(h.at); if (days.at(-1)?.[0] === k) days.at(-1)![1].push(h); else days.push([k, [h]]); }
  return (
    <div className="page narrow"><div className="head"><h1>Watch history</h1>{days.length > 0 && <button className="btn quiet" onClick={() => setAsk(true)}>Clear history</button>}</div><Err>{err}</Err>
      {d && !days.length && <p className="empty">Films you watch appear here with the time you spent on them. <Link to="/create">Start a watch party</Link></p>}
      {days.map(([k, hs]) => <section key={k}><h2>{k}</h2><ul className="history">{hs.map((h) => <li key={h.roomId + h.item}><Poster media={h.media}>{h.duration > 0 && <i className="bar" style={{ width: `${Math.min(100, (h.position / h.duration) * 100)}%` }} />}</Poster><div><b>{h.title}</b><span className="muted">{span(h.seconds)} watched{h.together >= 30 ? `, ${span(h.together)} together` : ""}</span></div>{h.media && <Link className="btn" to={`/create?media=${h.item}&at=${Math.floor(h.position)}`}>{h.duration && h.position / h.duration > 0.95 ? "Watch again" : "Resume"}</Link>}</li>)}</ul></section>)}
      {ask && <Confirm title="Clear your watch history?" body={`This also resets the totals in your Our movie night section.${me.partner ? ` ${me.partner.name}'s history isn't affected.` : ""}`} action="Clear history" onClose={() => setAsk(false)} onYes={() => api("DELETE", "/api/history").then(load, (e) => toast(e.message))} />}
    </div>
  );
}

/* ---- Profile ---- */
export function Profile({ me, reload, toast }: Ctx) {
  const a = useAction();
  const pic = (e: any) => { const f = e.target.files[0]; if (f) a.run(async () => { await api("PATCH", "/api/me", { avatar: await uploadImage(f, 512) }); await reload(); toast("Picture updated."); }); };
  return (
    <div className="page narrow"><h1>Your profile</h1>
      <div className="profile"><Avatar user={me.user} size={112} /><div className="row"><label className="btn"><input type="file" accept="image/*" hidden onChange={pic} />{me.user.avatar ? "Change picture" : "Add a picture"}</label>{me.user.avatar && <button className="btn quiet" onClick={() => a.run(async () => { await api("PATCH", "/api/me", { avatar: null }); await reload(); })}>Remove</button>}</div></div>
      <form onSubmit={(e: any) => { e.preventDefault(); const name = e.target.name.value; a.run(async () => { await api("PATCH", "/api/me", { name }); await reload(); toast("Name saved."); }); }}><Field label="Display name" name="name" defaultValue={me.user.name} maxLength={40} required /><Field label="Email" value={me.user.email} readOnly /><Err>{a.error}</Err><button className="btn primary" disabled={a.busy}>Save name</button></form>
    </div>
  );
}
