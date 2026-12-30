const KEY = "together.prefs";
const initial = { volume: 1, callVolume: 1, shareHeight: 1080, filmHeight: 0, callKbps: 500, notify: false, calm: false };
export type Prefs = typeof initial;
let cur: Prefs = { ...initial };
try { cur = { ...initial, ...JSON.parse(localStorage.getItem(KEY) || "{}") }; } catch {}
const subs = new Set<() => void>();
export const prefs = {
  get: () => cur,
  set(p: Partial<Prefs>) { cur = { ...cur, ...p }; try { localStorage.setItem(KEY, JSON.stringify(cur)); } catch {} for (const f of [...subs]) f(); },
  subscribe(f: () => void) { subs.add(f); return () => { subs.delete(f); }; },
};
