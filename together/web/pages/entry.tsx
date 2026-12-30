import { useEffect, useState } from "react";
import { LuArrowLeft } from "react-icons/lu";
import { api } from "../lib/api.ts";
import { clock, Err, Field, go, Link, useAction } from "../ui.tsx";

export const Logo = () => <span className="logo"><i /><i /><b>Together</b></span>;

/** The app's core idea as a picture: two timelines drifting apart, then closing up. */
function SyncDemo() {
  const [t, setT] = useState(0);
  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) { setT(6); return; }
    const from = performance.now(), i = setInterval(() => setT(((performance.now() - from) / 1000) % 9), 100);
    return () => clearInterval(i);
  }, []);
  const gap = t < 2 ? 3 : t < 4.5 ? 3 * (1 - (t - 2) / 2.5) : 0, base = 920 + t, x = 34 + t * 2.4;
  return (
    <div className="demo" role="img" aria-label="Two playback positions, three seconds apart, closing up until they match">
      <div className="demo-line"><i style={{ width: `${x}%` }} /><span className="a" style={{ left: `${x}%` }} /><span className="b" style={{ left: `${x - gap * 5}%` }} /></div>
      <div className="demo-row"><span><i className="a" />Aarav in Pune, {clock(base)}</span><span><i className="b" />Meera in Toronto, {clock(base - Math.round(gap))}</span></div>
    </div>
  );
}
function Couch() {
  return (
    <svg className="couch" viewBox="0 0 1200 560" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
      <defs>
        <linearGradient id="film" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#7c5cf0" /><stop offset=".5" stopColor="#c66ad0" /><stop offset="1" stopColor="#f58ab8" /></linearGradient>
        <linearGradient id="beam" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#c08af0" stopOpacity=".34" /><stop offset="1" stopColor="#c08af0" stopOpacity="0" /></linearGradient>
        <linearGradient id="l" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="#1b1826" /><stop offset="1" stopColor="#2b2440" /></linearGradient>
        <linearGradient id="r" x1="1" y1="0" x2="0" y2="0"><stop offset="0" stopColor="#241822" /><stop offset="1" stopColor="#40243a" /></linearGradient>
      </defs>
      <path d="M300 250H900L1120 560H80Z" fill="url(#beam)" />
      <g className="glow"><rect x="300" y="24" width="600" height="252" rx="6" fill="url(#film)" /></g>
      <circle cx="700" cy="120" r="44" fill="#ffe3ef" opacity=".9" />
      <path d="M300 276V214C380 178 440 232 520 206S660 150 740 196S850 232 900 200V276Z" fill="#3a2360" opacity=".75" />
      <path d="M300 276V246C400 222 470 256 580 240S790 216 900 246V276Z" fill="#1f1438" />
      <g className="rain" stroke="#a78bfa" strokeWidth="2" strokeLinecap="round" opacity=".55"><rect x="70" y="90" width="120" height="170" rx="4" fill="#1a1c33" stroke="#39345a" strokeWidth="6" /><path d="M95 120l-6 22M130 112l-6 22M165 128l-6 22M108 176l-6 22M146 182l-6 22M172 204l-6 22M92 222l-6 22" /></g>
      <g><rect x="1010" y="90" width="120" height="170" rx="4" fill="#f2a98f" opacity=".55" stroke="#5a3a48" strokeWidth="6" /><circle cx="1070" cy="205" r="26" fill="#ffd9b0" opacity=".9" /></g>
      <path d="M250 560V452Q250 412 292 412H600V560Z" fill="url(#l)" /><path d="M950 560V452Q950 412 908 412H600V560Z" fill="url(#r)" />
      <path d="M196 560V478Q196 446 228 446T260 478V560ZM1004 560V478Q1004 446 972 446T940 478V560Z" fill="#17131f" />
      <path d="M430 470Q432 396 496 392T562 470V560H430Z" fill="#110e18" /><circle cx="500" cy="356" r="42" fill="#110e18" />
      <path d="M638 470Q640 398 704 394T770 470V560H638Z" fill="#110e18" /><path d="M652 358q-2-46 44-46t46 48q2 44 12 66h-108q8-26 6-68Z" fill="#110e18" />
      <path d="M462 340a42 42 0 0 1 72-6M440 440q12-42 52-47" fill="none" stroke="#a78bfa" strokeWidth="4" strokeLinecap="round" />
      <path d="M738 342a46 46 0 0 0-72-14M762 442q-10-40-44-47" fill="none" stroke="#f58ab8" strokeWidth="4" strokeLinecap="round" />
      <path d="M600 412V560" stroke="#0d0b12" strokeWidth="3" strokeDasharray="2 12" strokeLinecap="round" />
    </svg>
  );
}
export function Landing() {
  return (
    <main className="landing">
      <nav><Logo /><div className="row"><Link to="/login" className="btn quiet">Log in</Link><Link to="/register" className="btn">Create account</Link></div></nav>
      <section className="hero">
        <h1>Same film. Same second. Same couch, almost.</h1>
        <p>Together is a private cinema with two seats. Start a room, send your partner the link, and watch in step from anywhere.</p>
        <div className="row"><Link to="/register" className="btn primary big">Start a watch party</Link><Link to="/join" className="btn big">Join with a code</Link></div>
      </section>
      <Couch />
      <section className="pitch">
        <div className="pitch-sync"><h2>You laugh at the same moment</h2><p>When one of you falls behind, Together speeds that side up by a touch until you match. No jumping, no counting down over the phone. If someone's connection stalls, you both pause and pick up together.</p><SyncDemo /></div>
        <div><h2>Share anything you can open</h2><p>Upload a film, paste a video link, or share your screen with sound. Services like Netflix protect their video, so a shared screen may show black there.</p></div>
        <div><h2>Faces next to the film</h2><p>Voice and video sit beside the picture and give way to it when your connection gets tight, so the film stays smooth.</p></div>
        <div><h2>It stays between you</h2><p>Every room seats two. Calls and shared screens are encrypted between your devices.</p></div>
      </section>
    </main>
  );
}

const safeNext = () => { const n = new URLSearchParams(location.search).get("next") || "/"; return /^\/(?![/\\])/.test(n) ? n : "/"; };
export function Auth({ mode, google, email, done }: { mode: "login" | "register" | "forgot" | "reset"; google: boolean; email: boolean; done: () => Promise<void> }) {
  const a = useAction(), [sent, setSent] = useState(false), q = location.search;
  useEffect(() => { a.setError(new URLSearchParams(q).get("error") === "google" ? "Google sign-in didn't finish. Try again, or use your email." : ""); setSent(false); }, [mode]);
  const t = { login: ["Welcome back", "Log in"], register: ["Create your account", "Create account"], forgot: ["Reset your password", "Send reset link"], reset: ["Choose a new password", "Save password"] }[mode];
  const submit = (e: any) => {
    e.preventDefault();
    const b: any = Object.fromEntries(new FormData(e.target));
    if (mode === "reset") b.token = new URLSearchParams(q).get("token");
    a.run(async () => {
      await api("POST", `/api/auth/${mode}`, b);
      if (mode === "forgot") return setSent(true);
      await done(); go(mode === "reset" ? "/" : safeNext(), true);
    });
  };
  return (
    <main className="auth">
      <div className="auth-card">
        <Link to="/" aria-label="Together home"><Logo /></Link>
        <h1>{t[0]}</h1>
        {sent ? <p className="muted">If that email has an account, a reset link is on its way. It works for one hour.{!email && " Email isn't set up on this server yet, so the link is in the server's log."}</p> : (
          <form onSubmit={submit}>
            {mode === "register" && <Field label="Your name" name="name" autoComplete="given-name" required maxLength={40} autoFocus />}
            {mode !== "reset" && <Field label="Email" name="email" type="email" autoComplete="email" required autoFocus={mode !== "register"} />}
            {mode !== "forgot" && <Field label={mode === "reset" ? "New password" : "Password"} name="password" type="password" required minLength={mode === "login" ? 1 : 8} autoComplete={mode === "login" ? "current-password" : "new-password"} hint={mode === "login" ? undefined : "At least 8 characters."} />}
            <Err>{a.error}</Err>
            <button className="btn primary big" disabled={a.busy}>{t[1]}</button>
            {google && (mode === "login" || mode === "register") && <a className="btn big" href={"/api/auth/google?next=" + encodeURIComponent(safeNext())}>Continue with Google</a>}
          </form>
        )}
        <p className="auth-alt">
          {mode === "login" && <><Link to="/forgot">Forgot password?</Link><Link to={"/register" + q}>Create an account</Link></>}
          {mode === "register" && <Link to={"/login" + q}>I already have an account</Link>}
          {(mode === "forgot" || mode === "reset") && <Link to="/login"><LuArrowLeft /> Back to log in</Link>}
        </p>
      </div>
    </main>
  );
}
