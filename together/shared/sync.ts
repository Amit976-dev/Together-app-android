import type { Playback } from "./types.ts";

/** Where the film should be at server time `now` (ms). A future `at` means "start then". */
export function positionAt(p: Playback, now: number): number {
  if (!p.playing || p.waitingFor.length) return p.position;
  return p.position + (Math.max(0, now - p.at) / 1000) * p.rate;
}

export type Correction = { action: "none" } | { action: "rate"; rate: number } | { action: "seek" };
export const SYNC = {
  start: 0.1,      // begin nudging above this many seconds of drift
  stop: 0.03,      // keep nudging until below this, so we don't flap
  seek: 1.0,       // jump above this
  maxNudge: 0.1,   // speed changes of 10% or less keep speech natural
  cooldown: 3000,  // ms between corrective jumps
};

/**
 * drift = actual - expected, in seconds. Positive means this player is ahead.
 * Small drift is absorbed by a slight speed change, which never interrupts
 * decoding. Only large drift causes a seek, and never twice in quick succession.
 */
export function correct(drift: number, o: { rate: number; nudging: boolean; sinceSeek: number; canNudge: boolean }): Correction {
  const d = Math.abs(drift);
  if (d >= SYNC.seek && o.sinceSeek >= SYNC.cooldown) return { action: "seek" };
  if (!o.canNudge) return { action: "none" };
  if (d < (o.nudging ? SYNC.stop : SYNC.start)) return { action: "none" };
  const nudge = Math.min(SYNC.maxNudge, Math.max(0.02, d * 0.25));
  return { action: "rate", rate: o.rate * (1 - Math.sign(drift) * nudge) };
}

/** Clock offset from ping samples. The quickest round trip has the least queueing error. */
export class Clock {
  private samples: { rtt: number; offset: number }[] = [];
  add(sent: number, server: number, received: number) {
    const rtt = received - sent;
    this.samples.push({ rtt, offset: server - (sent + rtt / 2) });
    if (this.samples.length > 12) this.samples.shift();
  }
  get best() { return this.samples.reduce((a, b) => (b.rtt < a.rtt ? b : a), { rtt: Infinity, offset: 0 }); }
  get rtt() { return this.samples.length ? this.samples[this.samples.length - 1].rtt : 0; }
  now() { return Date.now() + this.best.offset; }
  reset() { this.samples = []; }
}
