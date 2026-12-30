/** Decides how much bandwidth the shared screen and the call may use. */
export type Rung = { height: number; fps: number; kbps: number; min: number };
export const LADDER: Rung[] = [
  { height: 1080, fps: 30, kbps: 6000, min: 3500 },
  { height: 720, fps: 30, kbps: 3000, min: 1600 },
  { height: 540, fps: 30, kbps: 1500, min: 800 },
  { height: 360, fps: 24, kbps: 700, min: 350 },
  { height: 270, fps: 15, kbps: 300, min: 0 },
];
export type Sample = { loss: number; rtt: number; availKbps: number | null };
export type AdaptState = { rung: number; callKbps: number; cleanSince: number; changedAt: number; upAt: number; wait: number };
export const initialAdapt = (now: number): AdaptState =>
  ({ rung: 1, callKbps: 400, cleanSince: now, changedAt: now, upAt: -Infinity, wait: 6000 });

export function adapt(s: AdaptState, x: Sample, caps: { maxHeight: number; callKbps: number }, now: number): AdaptState {
  const n = { ...s };
  const top = Math.max(0, LADDER.findIndex((r) => r.height <= caps.maxHeight));
  const starved = x.availKbps !== null && x.availKbps < LADDER[s.rung].min;
  const bad = x.loss > 0.08 || x.rtt > 800 || starved;
  const shaky = x.loss > 0.03 || x.rtt > 400;
  if (bad || shaky) n.cleanSince = now;

  if (s.rung < top) { n.rung = top; n.changedAt = now; }
  else if (bad && s.rung < LADDER.length - 1 && now - s.changedAt >= 2000) {
    // Drop straight to a rung the measured bandwidth can carry.
    let r = s.rung + 1;
    while (starved && r < LADDER.length - 1 && LADDER[r].min > x.availKbps!) r++;
    n.rung = r; n.changedAt = now;
    // If a recent step up is what broke it, wait longer before trying again.
    n.wait = now - s.upAt < 12000 ? Math.min(60000, s.wait * 2) : s.wait;
  } else if (s.rung > top && now - n.cleanSince >= s.wait && now - s.changedAt >= s.wait) {
    // The estimate is limited by what we currently send, so having headroom
    // over the current rung is enough reason to probe the next one.
    if (x.availKbps === null || x.availKbps > LADDER[s.rung].kbps * 1.05 || x.availKbps > LADDER[s.rung - 1].min) {
      n.rung = s.rung - 1; n.changedAt = now; n.upAt = now;
    }
  }
  if (now - n.changedAt > 60000) n.wait = 6000;

  // The film comes first: the faces get at most an eighth of the line.
  const share = x.availKbps === null ? caps.callKbps : x.availKbps / 8;
  n.callKbps = caps.callKbps === 0 ? 0 : Math.round(Math.max(80, Math.min(caps.callKbps, bad ? 100 : share)));
  return n;
}

export function grade(x: { rtt: number; loss: number }): "good" | "fair" | "poor" {
  if (x.loss > 0.06 || x.rtt > 500) return "poor";
  if (x.loss > 0.02 || x.rtt > 220) return "fair";
  return "good";
}
