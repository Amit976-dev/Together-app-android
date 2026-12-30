import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { LuX } from "react-icons/lu";
import type { Media, User } from "../shared/types.ts";
import { prefs } from "./lib/prefs.ts";

/* Router: a handful of paths doesn't need a library. */
const navs = new Set<() => void>();
export function go(to: string, replace = false) {
  history[replace ? "replaceState" : "pushState"](null, "", to);
  scrollTo(0, 0);
  for (const f of navs) f();
}
export const usePath = () => useSyncExternalStore((f) => {
  navs.add(f); addEventListener("popstate", f);
  return () => { navs.delete(f); removeEventListener("popstate", f); };
}, () => location.pathname + location.search);
export function Link({ to, className, children, ...rest }: { to: string; className?: string; children: ReactNode; [k: string]: any }) {
  return <a href={to} className={className} {...rest} onClick={(e: any) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return; e.preventDefault(); go(to); }}>{children}</a>;
}

export type Me = { user: User; partner: (User & { since: number }) | null; features: { google: boolean; gifs: boolean; email: boolean }; notifications: { id: string; text: string; roomId: string | null; seen: number; at: number }[] };
export type Ctx = { me: Me; reload: () => Promise<void>; toast: (t: string) => void };
export const usePrefs = () => useSyncExternalStore(prefs.subscribe, prefs.get);

export function Avatar({ user, size = 40, dot }: { user: { name: string; avatar: string | null }; size?: number; dot?: boolean }) {
  return (
    <span className="avatar" style={{ width: size, height: size, fontSize: size * 0.42 }}>
      {user.avatar ? <img src={user.avatar} alt="" /> : <span aria-hidden>{[...user.name][0]?.toUpperCase()}</span>}
      {dot !== undefined && <i className={dot ? "dot on" : "dot"} role="img" aria-label={dot ? "Online" : "Offline"} />}
    </span>
  );
}
let skip = 0;
/** On phones, the system Back button or gesture closes an open sheet instead of leaving the page. */
function useBack(onBack: () => void) {
  const f = useRef(onBack);
  f.current = onBack;
  useEffect(() => {
    if (!matchMedia("(pointer: coarse)").matches) return;
    let popped = false;
    history.pushState({ sheet: true }, "");
    const pop = () => { if (skip) { skip--; return; } popped = true; f.current(); };
    addEventListener("popstate", pop);
    return () => { removeEventListener("popstate", pop); if (!popped && history.state?.sheet) { skip++; addEventListener("popstate", () => setTimeout(() => { skip = 0; }), { once: true }); history.back(); } };
  }, []);
}
export function Dialog({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useBack(onClose);
  useEffect(() => { const d = ref.current!; if (!d.open) d.showModal(); return () => d.close(); }, []);
  return (
    <dialog ref={ref} className={wide ? "dialog wide" : "dialog"} aria-label={title} onCancel={(e: any) => { e.preventDefault(); onClose(); }} onClick={(e: any) => { if (e.target === ref.current) onClose(); }}>
      <div className="dialog-in">
        <header><h2>{title}</h2><button className="icon-btn" onClick={onClose} aria-label="Close"><LuX /></button></header>
        {children}
      </div>
    </dialog>
  );
}
export function Confirm({ title, body, action, onYes, onClose }: { title: string; body: string; action: string; onYes: () => unknown; onClose: () => void }) {
  return <Dialog title={title} onClose={onClose}><p className="muted">{body}</p><div className="row end"><button className="btn quiet" onClick={onClose}>Cancel</button><button className="btn danger" onClick={() => { onClose(); onYes(); }}>{action}</button></div></Dialog>;
}
export function Field({ label, hint, ...p }: { label: string; hint?: string; [k: string]: any }) {
  return <label className="field"><span>{label}</span><input {...p} />{hint && <small>{hint}</small>}</label>;
}
/** Runs an action, showing its error and blocking double presses while it works. */
export function useAction() {
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const run = async (f: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true); setError("");
    try { await f(); } catch (e: any) { setError(e.message); }
    setBusy(false);
  };
  return { busy, error, setError, run };
}
export const Err = ({ children }: { children: ReactNode }) => (children ? <p className="error" role="alert">{children}</p> : null);

export const clock = (s: number) => {
  s = Math.max(0, Math.floor(s || 0));
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${x}` : `${m}:${x}`;
};
export const span = (s: number) => { const m = Math.round(s / 60); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`; };
export const ago = (t: number) => {
  const d = Math.floor((new Date().setHours(0, 0, 0, 0) - new Date(t).setHours(0, 0, 0, 0)) / 86400000);
  return d <= 0 ? "Today" : d === 1 ? "Yesterday" : d < 7 ? new Date(t).toLocaleDateString(undefined, { weekday: "long" }) : new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
};
export const epName = (m: Pick<Media, "series" | "season" | "episode">) => (m.series && m.episode !== null ? (m.season !== null ? `S${m.season} E${m.episode}` : `Episode ${m.episode}`) : "");
export async function copy(text: string) {
  try { await navigator.clipboard.writeText(text); return true; } catch {
    const t = document.createElement("textarea"); t.value = text; document.body.append(t); t.select();
    const ok = document.execCommand("copy"); t.remove(); return ok;
  }
}
/** The phone's own share sheet where there is one, otherwise the clipboard. */
export async function shareLink(url: string, text: string): Promise<string> {
  if (navigator.share && matchMedia("(pointer: coarse)").matches) { try { await navigator.share({ url, text }); } catch {} return ""; }
  return (await copy(url)) ? "Link copied." : url;
}

export function Poster({ media, children }: { media: Media | null; children?: ReactNode }) {
  const [bad, setBad] = useState(false), t = media?.series || media?.title || "Screen share";
  let h = 0; for (const c of t) h = (h * 31 + c.charCodeAt(0)) % 360;
  return (
    <div className="poster" style={{ "--h": 250 + (h % 100) } as any}>
      {media?.poster && !bad ? <img src={media.poster} alt="" loading="lazy" onError={() => setBad(true)} /> : <b aria-hidden>{t}</b>}
      {children}
    </div>
  );
}
