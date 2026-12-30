/** A bad network in a box: call traffic between two test browsers passes through here and gets dropped or throttled. */
import dgram from "node:dgram";
import type { BrowserContext } from "playwright";

export const network = { loss: 0, kbps: Infinity, delay: 0 };
const relays = new Map<number, Promise<dgram.Socket>>();
const budget = new Map<number, { free: number }>();
async function relay(real: number, ip: string): Promise<number> {
  let s = relays.get(real);
  if (!s) relays.set(real, (s = new Promise((ok) => {
    const x = dgram.createSocket("udp4");
    x.on("message", async (msg, from) => {
      if (Math.random() < network.loss) return;
      let wait = network.delay;
      if (network.kbps !== Infinity) {
        // One queue per direction, holding 250 ms, like a home router.
        const q = budget.get(real) || { free: 0 }, t = Date.now();
        budget.set(real, q);
        q.free = Math.max(q.free, t) + (msg.length * 8) / network.kbps;
        if (q.free - t > 250) { q.free -= (msg.length * 8) / network.kbps; return; }
        wait += q.free - t;
      }
      await relay(from.port, ip); const back = await relays.get(from.port)!;
      if (wait > 1) setTimeout(() => back.send(msg, real, ip), wait); else back.send(msg, real, ip);
    });
    x.bind(0, ip, () => ok(x));
  })));
  return (await s).address().port;
}
export async function throughLossyNetwork(c: BrowserContext) {
  await c.exposeFunction("__relay", (port: number, ip: string) => relay(port, ip));
  await c.addInitScript(() => {
    // Rewrite addresses as they leave through signalling, so WebRTC itself runs untouched and in its normal order.
    const send = WebSocket.prototype.send;
    let line: Promise<unknown> = Promise.resolve();
    const fix = async (l: string) => { const f = l.split(" "); if (!/udp/i.test(f[2]) || !/^\d+\.\d+\.\d+\.\d+$/.test(f[4])) return ""; f[5] = String(await (window as any).__relay(+f[5], f[4])); return f.join(" "); };
    WebSocket.prototype.send = function (raw: any) {
      if (!String(raw).startsWith('{"t":"signal"')) return send.call(this, raw);
      line = line.then(async () => {
        const m = JSON.parse(raw), d = m.data;
        if (d.candidate?.candidate && !(d.candidate.candidate = await fix(d.candidate.candidate))) return;
        if (d.description) { const out = []; for (const l of d.description.sdp.split("\r\n")) { if (l.startsWith("a=candidate:")) { const x = await fix(l.slice(2)); if (x) out.push("a=" + x); } else out.push(l); } d.description.sdp = out.join("\r\n"); }
        if (this.readyState === 1) send.call(this, JSON.stringify(m));
      });
    };
  });
}
export const closeRelays = async () => { for (const s of relays.values()) (await s).close(); };
