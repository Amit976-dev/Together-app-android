import { useSyncExternalStore } from "react";
import { api } from "./api.ts";

/* Installing */
/** Running inside the Android app (see android/), which handles installing and notifications itself. */
export const inApk = / TogetherApp\//.test(navigator.userAgent);
export const installed = () => inApk || matchMedia("(display-mode: standalone)").matches || (navigator as any).standalone === true;
export const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Mac/.test(navigator.platform) && navigator.maxTouchPoints > 1);
let offer: any = null;
const subs = new Set<() => void>(), poke = () => { for (const f of subs) f(); };
addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); offer = e; poke(); });
addEventListener("appinstalled", () => { offer = null; poke(); });
export const useInstall = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => (installed() ? "done" : offer ? "ready" : isIOS ? "ios" : "manual"));
export async function install() { const o = offer; offer = null; if (o) { await o.prompt(); await o.userChoice; } poke(); }

export function registerApp(open: (path: string) => void) {
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker.register("/sw.js").catch((e) => console.warn("Offline support is off:", e));
  navigator.serviceWorker.addEventListener("message", (e) => { if (typeof e.data?.go === "string" && /^\/(?![/\\])/.test(e.data.go)) open(e.data.go); });
}

/* Notifications */
export const canPush = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
export async function pushOn(): Promise<boolean> { return canPush() && Notification.permission === "granted" && !!(await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription()); }
export async function enablePush() {
  if (!canPush()) throw new Error(isIOS && !installed() ? "On iPhone, add Together to your Home Screen first, then turn this on from there." : "This browser can't receive notifications.");
  if ((await Notification.requestPermission()) !== "granted") throw new Error("Notifications are blocked. Allow them for Together in your phone or browser settings.");
  const { key } = await api("GET", "/api/push"), reg = await navigator.serviceWorker.ready;
  let s: PushSubscription;
  try { s = (await reg.pushManager.getSubscription()) || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })); }
  catch { throw new Error("This device couldn't reach its notification service. Check your connection and try again."); }
  await api("POST", "/api/push", s.toJSON());
}
/** Also run at log-out, so the next person on this phone doesn't get your messages. */
export async function disablePush() {
  const s = canPush() ? await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription() : null;
  if (s) { await api("DELETE", "/api/push", { endpoint: s.endpoint }).catch(() => {}); await s.unsubscribe(); }
}
