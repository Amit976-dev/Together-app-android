import assert from "node:assert/strict";
import { test } from "node:test";
import { adapt, initialAdapt, LADDER } from "../shared/adapt.ts";
import { Clock, correct, positionAt, SYNC } from "../shared/sync.ts";
import type { Playback } from "../shared/types.ts";

const pb = (p: Partial<Playback>): Playback => ({ mediaId: "m", playing: true, position: 100, rate: 1, at: 10_000, seq: 1, by: null, waitingFor: [], ...p });
const opts = { rate: 1, nudging: false, sinceSeek: 1e9, canNudge: true };

test("position advances with speed, and holds when paused, waiting or not yet started", () => {
  assert.equal(positionAt(pb({ rate: 1.5 }), 14_000), 106);
  assert.equal(positionAt(pb({ playing: false }), 14_000), 100);
  assert.equal(positionAt(pb({ waitingFor: ["x"] }), 14_000), 100);
  assert.equal(positionAt(pb({}), 9_000), 100);
});
test("the 15:20 / 15:17 example jumps; small gaps only change speed", () => {
  assert.equal(correct(-3, opts).action, "seek");
  assert.equal(correct(0.05, opts).action, "none");
  const behind = correct(-0.4, opts), ahead = correct(0.4, opts);
  assert.ok(behind.action === "rate" && behind.rate > 1 && behind.rate <= 1.1);
  assert.ok(ahead.action === "rate" && ahead.rate < 1 && ahead.rate >= 0.9);
});
test("never jumps twice in quick succession", () => assert.notEqual(correct(-3, { ...opts, sinceSeek: 500 }).action, "seek"));
test("nudging converges from just under the jump threshold without overshooting", () => {
  let drift = -(SYNC.seek - 0.01), nudging = false, s = 0;
  while (s < 60) {
    const c = correct(drift, { ...opts, nudging });
    nudging = c.action === "rate";
    if (!nudging && Math.abs(drift) < SYNC.start) break;
    drift += ((c.action === "rate" ? c.rate : 1) - 1) * 0.25; s += 0.25;
  }
  assert.ok(Math.abs(drift) < SYNC.start && s < 40, `drift ${drift} after ${s}s`);
});
test("clock offset trusts the fastest round trip", () => {
  const c = new Clock();
  c.add(0, 5000 + 400, 500); c.add(1000, 6000 + 10, 1020);
  assert.equal(c.best.offset, 5000);
});
test("quality falls fast under loss and climbs back slowly", () => {
  const caps = { maxHeight: 1080, callKbps: 500 };
  let s = { ...initialAdapt(0), rung: 0 }, t = 0;
  for (; t < 6000; t += 2000) s = adapt(s, { loss: 0.15, rtt: 100, availKbps: 900 }, caps, t);
  assert.ok(LADDER[s.rung].min <= 900 && s.rung >= 2 && s.callKbps <= 100);
  const low = s.rung;
  s = adapt(s, { loss: 0, rtt: 50, availKbps: 9000 }, caps, t += 2000);
  assert.equal(s.rung, low, "waits before stepping up");
  for (const end = t + 60_000; t < end; t += 2000) s = adapt(s, { loss: 0, rtt: 50, availKbps: 9000 }, caps, t);
  assert.equal(s.rung, 0);
});
test("the viewer's resolution cap is always respected", () => {
  let s = initialAdapt(0);
  for (let t = 0; t < 60_000; t += 2000) { s = adapt(s, { loss: 0, rtt: 20, availKbps: 20_000 }, { maxHeight: 540, callKbps: 500 }, t); assert.ok(LADDER[s.rung].height <= 540); }
});

test("a phone can decrypt the push, and the push service can verify who sent it", async () => {
  const c = await import("node:crypto"), { mkdtempSync } = await import("node:fs");
  process.env.DATA_DIR = mkdtempSync("/tmp/push-");
  const { encrypt, vapid, publicKey } = await import("../server/push.ts");
  const phone = c.createECDH("prime256v1"), pub = phone.generateKeys(), auth = c.randomBytes(16);
  const m = encrypt("It's movie night \u2764", pub.toString("base64url"), auth.toString("base64url"));
  const salt = m.subarray(0, 16), server = m.subarray(21, 86), body = m.subarray(86);
  const ikm = Buffer.from(c.hkdfSync("sha256", phone.computeSecret(server), auth, Buffer.concat([Buffer.from("WebPush: info\0"), pub, server]), 32));
  const d = c.createDecipheriv("aes-128-gcm", Buffer.from(c.hkdfSync("sha256", ikm, salt, "Content-Encoding: aes128gcm\0", 16)), Buffer.from(c.hkdfSync("sha256", ikm, salt, "Content-Encoding: nonce\0", 12)));
  d.setAuthTag(body.subarray(-16));
  assert.equal(Buffer.concat([d.update(body.subarray(0, -16)), d.final()]).toString(), "It's movie night \u2764\x02");
  const [h, p, s] = /t=([^,]+)/.exec(vapid("https://fcm.googleapis.com/fcm/send/x"))![1].split("."), k = Buffer.from(publicKey, "base64url");
  const key = c.createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: k.subarray(1, 33).toString("base64url"), y: k.subarray(33).toString("base64url") } });
  assert.ok(c.verify("sha256", Buffer.from(`${h}.${p}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url")));
  assert.equal(JSON.parse(Buffer.from(p, "base64url").toString()).aud, "https://fcm.googleapis.com");
});
