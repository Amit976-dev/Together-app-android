import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { LuBell, LuClapperboard, LuHeart, LuHistory, LuHouse, LuSettings } from "react-icons/lu";
import { api } from "./lib/api.ts";
import { disablePush, enablePush, inApk, installed, pushOn, registerApp } from "./lib/app.ts";
import { prefs } from "./lib/prefs.ts";
import { socket } from "./lib/socket.ts";
import { Avatar, type Ctx, Err, Field, go, Link, type Me, useAction, usePath, usePrefs } from "./ui.tsx";
import { Auth, Landing, Logo } from "./pages/entry.tsx";
import { Create, Dashboard, History, InstallCard, Join, Library, Partner, Profile } from "./pages/home.tsx";
import "./styles.css";

const load = () => import("./pages/room.tsx");
const RoomPage = lazy(() => load().then((m) => ({ default: m.RoomPage })));
const QualityFields = lazy(() => load().then((m) => ({ default: m.QualityFields })));

function Settings({ me, toast, reload }: Ctx) {
  const p = usePrefs(), a = useAction(), d = useAction(), [del, setDel] = useState(false);
  const notify = async (on: boolean) => {
    try { await (on ? enablePush() : disablePush()); prefs.set({ notify: on }); } catch (e: any) { prefs.set({ notify: false }); toast(e.message); }
  };
  useEffect(() => { void pushOn().then((on) => { if (on !== prefs.get().notify) prefs.set({ notify: on }); }); }, []);
  return (
    <div className="page narrow"><h1>Settings</h1>
      <section><h2>App</h2><InstallCard always /></section>
      <section><h2>Playback and calls</h2><Suspense><QualityFields /></Suspense></section>
      <section><h2>Comfort</h2>
        {inApk ? <p className="muted">Movie night invites show as phone notifications, within about 15 minutes when the app is closed. Turn them on or off in Android's settings for Together.</p> : <label className="switch"><span><b>Notifications</b><small>Movie night invites, and messages sent while you're away. They arrive even when Together is closed.</small></span><input type="checkbox" role="switch" checked={p.notify} onChange={(e: any) => notify(e.target.checked)} /></label>}
        <label className="switch"><span><b>Calmer reactions</b><small>Emoji fade in place instead of flying</small></span><input type="checkbox" role="switch" checked={p.calm} onChange={(e: any) => prefs.set({ calm: e.target.checked })} /></label></section>
      <section><h2>Password</h2>
        <form onSubmit={(e: any) => { e.preventDefault(); const f = e.target; a.run(async () => { await api("POST", "/api/auth/password", Object.fromEntries(new FormData(f))); f.reset(); await reload(); toast("Password saved. Other devices are signed out."); }); }}>
          {me.user.hasPassword && <Field label="Current password" name="current" type="password" autoComplete="current-password" required />}<Field label="New password" name="password" type="password" autoComplete="new-password" minLength={8} required hint="At least 8 characters." /><Err>{a.error}</Err><button className="btn" disabled={a.busy}>Save password</button></form></section>
      <section><h2>Account</h2><div className="row"><button className="btn" onClick={async () => { await disablePush().catch(() => {}); await api("POST", "/api/auth/logout").catch(() => {}); location.href = "/"; }}>Log out</button><button className="btn quiet" onClick={() => setDel(!del)}>Delete account</button></div>
        {del && <form onSubmit={(e: any) => { e.preventDefault(); const b = Object.fromEntries(new FormData(e.target)); d.run(async () => { await api("DELETE", "/api/me", b); location.href = "/"; }); }}><p className="muted">This permanently deletes your profile, videos, rooms, messages and history.</p>{me.user.hasPassword ? <Field label="Your password" name="password" type="password" autoComplete="current-password" required /> : <Field label="Type your email to confirm" name="email" type="email" required />}<Err>{d.error}</Err><button className="btn danger" disabled={d.busy}>Delete my account</button></form>}</section>
    </div>
  );
}

function Shell(ctx: Ctx & { path: string; children: any }) {
  const { me, path, reload } = ctx, [bell, setBell] = useState(false), news = me.notifications.filter((n) => !n.seen).length;
  useEffect(() => setBell(false), [path]);
  const nav = [["/", "Home", LuHouse], ["/library", "Library", LuClapperboard], ["/history", "History", LuHistory], ["/partner", "Partner", LuHeart], ["/settings", "Settings", LuSettings]] as const;
  return (
    <div className="shell">
      <header className="top"><Link to="/" aria-label="Home"><Logo /></Link>
        <nav aria-label="Main">{nav.map(([to, n, I]) => <Link key={to} to={to} aria-current={path === to ? "page" : undefined}><I aria-hidden /><span>{n}</span></Link>)}</nav>
        <div className="row"><span className="bell"><button className="icon-btn" aria-expanded={bell} aria-label={`Notifications${news ? `, ${news} new` : ""}`} onClick={() => { setBell(!bell); if (news) api("POST", "/api/notifications/seen").then(reload, () => {}); }}><LuBell />{news > 0 && <em />}</button>
          {bell && <div className="pop">{me.notifications.length ? me.notifications.slice(0, 8).map((n) => n.roomId ? <Link key={n.id} to={`/room/${n.roomId}`}>{n.text}</Link> : <p key={n.id}>{n.text}</p>) : <p className="muted">Movie night invites from your partner arrive here.</p>}</div>}</span>
          <Link to="/profile" aria-label="Your profile"><Avatar user={me.user} size={36} /></Link></div></header>
      <main>{ctx.children}</main>
    </div>
  );
}

type Toast = { text: string; roomId?: string; key: number };
function App() {
  const full = usePath(), path = full.split("?")[0].replace(/(.)\/$/, "$1");
  const [me, setMe] = useState<any>(null), [down, setDown] = useState(false), [toast, setToast] = useState<Toast | null>(null), timer = useRef(0);
  const reload = useCallback(async () => { try { setMe(await api("GET", "/api/me")); setDown(false); } catch { setDown(true); } }, []);
  const show = useCallback((text: string, roomId?: string) => { setToast({ text, roomId, key: Date.now() }); clearTimeout(timer.current); timer.current = window.setTimeout(() => setToast(null), roomId ? 20_000 : 4500); }, []);
  const say = useCallback((t: string) => show(t), [show]);
  useEffect(() => { void reload(); registerApp(go); }, []);
  useEffect(() => { if (!down || me) return; const t = setInterval(reload, 3000); addEventListener("online", reload); return () => { clearInterval(t); removeEventListener("online", reload); }; }, [down, me]);
  const uid = me?.user?.id;
  useEffect(() => {
    if (!uid) return;
    socket.start();
    const off = socket.on((m) => {
      if (m.t === "couple") void reload();
      if (m.t === "presence") setMe((x: any) => (x?.partner?.id === m.userId ? { ...x, partner: { ...x.partner, online: m.online } } : x));
      if (m.t === "signed-out") void reload();
      if (m.t === "notify") {
        void reload(); show(m.text, m.roomId);
      }
    });
    if ("requestIdleCallback" in window) requestIdleCallback(() => void load()); // so entering a room is instant
    return () => { off(); socket.stop(); };
  }, [uid]);
  const open = ["/login", "/register", "/forgot", "/reset"], isAuth = open.includes(path);
  const gate = me && !me.user && !isAuth && (path !== "/" || installed()), bounce = me?.user && (path === "/login" || path === "/register");
  useEffect(() => { if (gate) go(`/login?next=${encodeURIComponent(full)}`, true); if (bounce) go("/", true); }, [gate, bounce]);

  if (down && !me) return <main className="lobby"><h1>Can't reach Together</h1><p className="muted">Check your connection, then try again.</p><button className="btn primary" onClick={reload}>Try again</button></main>;
  if (!me || gate || bounce) return null;
  const ctx: Ctx = { me: me as Me, reload, toast: say }, room = /^\/room\/([a-z0-9]{6})$/i.exec(path)?.[1].toUpperCase();
  const page = isAuth ? <Auth mode={path.slice(1) as any} google={me.features.google && !inApk} email={me.features.email} done={reload} /> : !me.user ? <Landing />
    : room ? <Suspense><RoomPage key={room} id={room} {...ctx} /></Suspense>
    : <Shell {...ctx} path={path}>{path === "/" ? <Dashboard {...ctx} /> : path === "/library" ? <Library {...ctx} /> : path === "/create" ? <Create {...ctx} /> : path === "/join" ? <Join /> : path === "/history" ? <History {...ctx} /> : path === "/profile" ? <Profile {...ctx} /> : path === "/settings" ? <Settings {...ctx} /> : path === "/partner" || path.startsWith("/invite/") ? <Partner {...ctx} />
      : <div className="page narrow center"><h1>There's nothing at this address</h1><Link to="/" className="btn">Go to home</Link></div>}</Shell>;
  return <>{page}{toast && <div className="toast" role="status" key={toast.key}><span>{toast.text}</span>{toast.roomId && <Link to={`/room/${toast.roomId}`} className="btn primary" onClickCapture={() => setToast(null)}>Join</Link>}</div>}</>;
}
createRoot(document.getElementById("root")!).render(<App />);
