/**
 * Two real browsers, a real server and a real peer connection.
 *   node test/e2e.ts           needs ffmpeg and Chrome (npx playwright install chromium)
 * Set SHOTS=dir to save screenshots.
 */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { network, throughLossyNetwork } from "./lossy.ts";
import { chromium, type BrowserContext, type Page } from "playwright";

const PORT = 3999, URL_ = `http://localhost:${PORT}`, tmp = mkdtempSync(path.join(tmpdir(), "together-")), shots = process.env.SHOTS;
const film = path.join(tmp, "The Long Way Home.mp4"), ep = path.join(tmp, "episode two.avi");
execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=1280x720:r=30:d=240", "-f", "lavfi", "-i", "sine=440:d=240", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", film]);
execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "mandelbrot=s=640x360:r=24", "-t", "30", "-c:v", "mpeg4", ep]);
writeFileSync(path.join(tmp, "not a video.mp4"), "hello");

const boot = () => { const p = spawn("node", ["server/index.ts"], { env: { ...process.env, PORT: String(PORT), DATA_DIR: path.join(tmp, "data"), PUBLIC_URL: URL_, STUN_URLS: "" }, stdio: ["ignore", "pipe", "inherit"] }); return new Promise<typeof p>((ok) => p.stdout!.on("data", () => ok(p))); };
let server = await boot();
const browser = await chromium.launch({ args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required", "--auto-select-tab-capture-source-by-title=Shared tab", "--disable-features=WebRtcHideLocalIpsWithMdns"], ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}) });
const step = async (name: string, f: () => Promise<unknown>) => { const t = Date.now(); try { const r = await f(); console.log(`ok   ${name}${typeof r === "string" ? `: ${r}` : ""} (${Date.now() - t} ms)`); } catch (e) { console.log(`FAIL ${name}`); await a.screenshot({ path: "/tmp/fail-a.png" }).catch(() => {}); await b.screenshot({ path: "/tmp/fail-b.png" }).catch(() => {}); server.kill(); await browser.close(); throw e; } };
const shot = async (p: Page, n: string) => { if (shots) await p.screenshot({ path: path.join(shots, n + ".png") }); };
const person = async (opts = {}) => { const c = await browser.newContext({ viewport: { width: 1360, height: 820 }, ...opts }); await throughLossyNetwork(c); const p = await c.newPage(); p.on("pageerror", (e) => console.log("  page error:", e.message)); p.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource|WebSocket/.test(m.text())) console.log("  console:", m.text()); }); return [c, p] as const; };
const [, a] = await person(), [cb, b] = await person();
const btn = (p: Page, n: string | RegExp) => p.getByRole("button", { name: n }).first();
const now = (p: Page) => p.evaluate(() => { const v = document.querySelector("video.film") as HTMLVideoElement; return { t: v.currentTime, w: Date.now(), paused: v.paused, rate: v.playbackRate }; });
/** Same machine, same wall clock, so this is the true gap between the two pictures. */
const gap = async () => { const [x, y] = await Promise.all([now(a), now(b)]); return x.paused || y.paused ? Math.abs(x.t - y.t) : Math.abs(x.t - x.w / 1000 - (y.t - y.w / 1000)); };
const until = async (f: () => Promise<boolean>, ms = 10_000, what = "") => { const end = Date.now() + ms; while (Date.now() < end) { if (await f().catch(() => false)) return; await new Promise((r) => setTimeout(r, 60)); } throw new Error("timed out: " + what); };
const playing = (p: Page) => until(async () => { const x = await now(p); await p.waitForTimeout(150); return !x.paused && (await now(p)).t > x.t; }, 15_000, "playing");
const register = async (p: Page, name: string) => { await p.goto(URL_ + "/register"); await p.getByLabel("Your name").fill(name); await p.getByLabel("Email").fill(name.toLowerCase() + "@example.com"); await p.getByLabel("Password").fill("correct horse"); await btn(p, "Create account").click(); await p.getByRole("heading", { name: new RegExp(name) }).waitFor(); };

await step("landing page", async () => { await a.goto(URL_); await a.waitForTimeout(600); await shot(a, "landing"); });
await step("two people register", async () => { await register(a, "Meera"); await register(b, "Aarav"); });
await step("connect as partners by invite link", async () => {
  await a.goto(URL_ + "/partner"); const link = await a.locator(".invite output").textContent();
  await b.goto(link!); await btn(b, "Connect with Meera").click(); await b.getByRole("heading", { name: "Aarav and Meera" }).waitFor();
  await a.getByRole("heading", { name: "Meera and Aarav" }).waitFor(); await shot(a, "partner");
});
const add = async (p: Page, f: string, extra?: () => Promise<void>) => { await p.goto(URL_ + "/library"); await btn(p, "Add a video").click(); await p.locator("input[type=file]").setInputFiles(f); await extra?.(); await p.locator("button.primary", { hasText: /^Upload$/ }).click(); };
await step("upload is watchable, then gets adaptive streaming", async () => {
  await add(a, film, async () => { await a.getByLabel("Genre").selectOption("Romance"); });
  await a.getByText(/Improving streaming/).waitFor({ timeout: 30_000 });
  await a.getByText("Romance, 4 min").waitFor({ timeout: 180_000 });
});
await step("a file that isn't a video fails clearly", async () => { await add(a, path.join(tmp, "not a video.mp4")); await a.getByText(/couldn't be read as a video/).waitFor({ timeout: 20_000 }); await btn(a, "Delete").click(); await btn(a, "Delete video").click(); });
let room = "";
await step("start a party; partner is notified and joins", async () => {
  await b.goto(URL_ + "/"); await a.goto(URL_ + "/create"); await a.getByText("The Long Way Home").click(); await shot(a, "create"); await btn(a, "Open the room").click(); await a.locator(".room").waitFor(); room = a.url().split("/").pop()!;
  await b.getByRole("link", { name: "Join", exact: true }).click(); await btn(b, "Take your seat").click(); await b.locator(".room").waitFor(); await a.getByText("Aarav is here.").waitFor();
});
await step("a third person is refused", async () => { const [c, p] = await person(); await register(p, "Third"); await p.goto(`${URL_}/room/${room}`); await p.getByText(/both are taken/).waitFor(); await c.close(); });
await step("countdown starts both players together", async () => { await until(async () => a.getByLabel("Play", { exact: true }).isEnabled()); await btn(a, "3, 2, 1").click(); await b.locator(".count").waitFor(); await playing(a); await playing(b); await a.waitForTimeout(1500); const g = await gap(); assert.ok(g < 0.5, `gap ${g}`); return `${Math.round(g * 1000)} ms apart`; });
await step("pause reaches the partner", async () => { const t = Date.now(); await btn(a, "Pause").click(); await until(async () => (await now(b)).paused); const ms = Date.now() - t; await a.waitForTimeout(500); assert.ok((await gap()) < 0.15); return `${ms} ms`; });
await step("seek, speed and partner control", async () => {
  await btn(b, "Play").click(); await playing(a); const bar = (await a.locator(".thread").boundingBox())!; await a.mouse.click(bar.x + bar.width / 2, bar.y + 15);
  await until(async () => (await now(b)).t > 118, 8000, "seek"); await b.getByLabel("Speed").selectOption("1.5"); await until(async () => (await now(a)).rate > 1.3, 3000, "speed"); await a.waitForTimeout(4000); const g = await gap(), x = await now(a), y = await now(b); await a.getByLabel("Speed").selectOption("1"); assert.ok(!x.paused && !y.paused && x.t > 121); assert.ok(g < 0.5, `gap ${g}`); return `${Math.round(g * 1000)} ms apart after a seek at 1.5×`;
});
await step("a 3 second gap is corrected", async () => { await playing(b); await b.waitForTimeout(3500); await b.evaluate(() => { (document.querySelector("video.film") as HTMLVideoElement).currentTime -= 3; }); const t = Date.now(); await b.waitForTimeout(100); await until(async () => (await gap()) < 0.3, 15_000, "resync"); return `under 300 ms after ${((Date.now() - t) / 1000).toFixed(1)} s`; });
await step("a 0.7 second gap closes by speed alone", async () => {
  await b.waitForTimeout(3000);
  await b.evaluate(() => { const v = document.querySelector("video.film") as HTMLVideoElement; v.currentTime -= 0.7; (window as any).jumps = 0; setTimeout(() => v.addEventListener("seeking", () => (window as any).jumps++), 300); });
  const t = Date.now(); await b.waitForTimeout(400); await until(async () => (await gap()) < 0.12, 25_000, "nudge"); assert.equal(await b.evaluate(() => (window as any).jumps), 0); return `${((Date.now() - t) / 1000).toFixed(1)} s, no jumps`;
});
await step("steady playback stays in step for 20 s without jumping", async () => { await b.evaluate(() => { (window as any).jumps = 0; }); let worst = 0; for (let i = 0; i < 40; i++) { worst = Math.max(worst, await gap()); await a.waitForTimeout(500); } assert.ok(worst < 0.5); assert.equal(await b.evaluate(() => (window as any).jumps), 0); return `worst gap ${Math.round(worst * 1000)} ms`; });
await step("host can take the controls back", async () => { await btn(a, "Host controls").click(); await a.getByRole("switch").first().click(); await a.keyboard.press("Escape"); await until(async () => b.getByLabel("Pause", { exact: true }).isDisabled()); await b.keyboard.press("k"); await b.waitForTimeout(400); assert.ok(!(await now(a)).paused); await btn(a, "Host controls").click(); await a.getByRole("switch").first().click(); await a.keyboard.press("Escape"); });
await step("chat, typing, read receipt, reactions", async () => {
  await b.getByLabel("Message", { exact: true }).pressSequentially("this scene ", { delay: 20 }); await a.locator(".typing").waitFor(); await b.getByLabel("Message", { exact: true }).fill("this scene is us"); await b.keyboard.press("Enter"); await a.getByText("this scene is us").click(); await btn(a, "React ❤️").click(); await b.locator(".got", { hasText: "❤️" }).waitFor(); await b.getByText("Seen").waitFor();
  await a.getByLabel("Message", { exact: true }).fill("stop, I'm already crying"); await a.keyboard.press("Enter"); await b.getByText("already crying").waitFor(); await btn(b, "Throw popcorn").click(); await a.locator(".bursts span").first().waitFor({ state: "attached" });
});
const live = (p: Page, sel: string) => until(() => p.evaluate((s) => { const v = document.querySelector(s) as HTMLVideoElement; return v?.videoWidth > 0 && v.currentTime > 0.3; }, sel), 15_000, sel);
await step("voice and video call, both ways", async () => { await btn(a, "Turn on camera").click(); await btn(a, "Turn on microphone").click(); await btn(b, "Turn on camera").click(); await btn(b, "Turn on microphone").click(); await live(a, ".face.them video"); await live(b, ".face.them video"); await until(() => b.evaluate(() => ((document.querySelector("audio") as any).srcObject?.getAudioTracks().length ?? 0) > 0)); await a.waitForTimeout(800); await btn(a, "Throw popcorn").click(); await a.waitForTimeout(500); await a.mouse.move(400, 500); await shot(a, "room"); });
await step("muting is instant and shown to the partner", async () => { await a.locator(".round[aria-label=Mute]").click(); await b.locator(".face.them [aria-label=Muted]").waitFor(); });
const ctxB: BrowserContext = cb;
await step("a stalled partner pauses both; both resume together", async () => {
  await a.evaluate(() => (window as any).__room.control("rate", { rate: 1 })); const c = await b.context().newCDPSession(b); await c.send("Network.enable"); await c.send("Network.emulateNetworkConditions", { offline: false, latency: 300, downloadThroughput: 15_000, uploadThroughput: 50_000 });
  await a.evaluate(() => (window as any).__room.control("seek", { position: 30 })); await a.getByText("Waiting for Aarav to catch up").waitFor({ timeout: 10_000 }); await until(async () => (await now(a)).paused, 2000, "host paused");
  await c.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }); await a.locator(".holding").waitFor({ state: "detached", timeout: 20_000 }); await playing(a); await playing(b); await a.waitForTimeout(2500); const g = await gap(); assert.ok(g < 0.5, `gap ${g}`); return `${Math.round(g * 1000)} ms apart after resuming`;
});
await step("connection drop: seat, position and sync come back", async () => {
  await ctxB.setOffline(true); await b.getByText("Connection lost. Reconnecting…").waitFor(); await a.getByText(/lost connection/).waitFor(); await a.waitForTimeout(5000); assert.ok(!(await now(a)).paused, "host keeps watching"); await ctxB.setOffline(false); const t = Date.now(); await b.getByText("You're back in sync.").waitFor(); const back = Date.now() - t; await until(async () => (await gap()) < 0.5, 15_000, "resync"); return `rejoined in ${back} ms`;
});
await step("server restart: room and position survive", async () => { const at = (await now(a)).t; server.kill("SIGTERM"); await a.getByText("Connection lost. Reconnecting…").waitFor(); await a.waitForTimeout(500); server = await boot(); await a.locator(".holding").waitFor({ state: "detached", timeout: 20_000 }); await b.locator(".holding").waitFor({ state: "detached", timeout: 20_000 }); await a.waitForTimeout(1500); const x = await now(a); assert.ok(Math.abs(x.t - at) < 8, `${x.t} vs ${at}`); });
await step("calls survived all of that", async () => { const t0 = await b.evaluate(() => (document.querySelector(".face.them video") as HTMLVideoElement).currentTime); await b.waitForTimeout(1500); assert.ok((await b.evaluate(() => (document.querySelector(".face.them video") as HTMLVideoElement).currentTime)) > t0); });
await step("partner reloads mid-call: the call comes back", async () => { await b.reload(); await btn(b, "Take your seat").click(); await live(b, ".face.them video"); await btn(b, "Turn on camera").click(); await live(a, ".face.them video"); });
await step("screen share with sound over WebRTC", async () => {
  const [, tab] = [0, await a.context().newPage()]; await tab.goto(URL_ + "/health"); await tab.evaluate(() => { document.title = "Shared tab"; document.body.innerHTML = '<canvas width=1920 height=1080 style="width:100vw"></canvas>'; const g = document.querySelector("canvas")!.getContext("2d")!; let i = 0; setInterval(() => { g.fillStyle = `hsl(${i++ % 360} 60% 45%)`; g.fillRect(0, 0, 1920, 1080); g.fillStyle = "#fff"; g.font = "200px sans-serif"; g.fillText("Shared " + i, 200, 600); }, 33); }); await a.bringToFront();
  await btn(a, "Share my screen").click(); await a.getByText("You're sharing your screen").waitFor(); await until(() => b.evaluate(() => { const v = [...document.querySelectorAll("video.film")].find((x) => !(x as any).hidden) as HTMLVideoElement; return v?.srcObject != null && v.videoWidth > 0 && v.currentTime > 1; }), 20_000, "remote screen");
  await b.waitForTimeout(6000); await btn(b, "Good").or(btn(b, "Connection and quality")).first().click(); await b.waitForTimeout(1500); const s = (await b.locator(".stats").innerText()).replace(/\n/g, " "); await b.keyboard.press("Escape"); await shot(b, "sharing"); return s;
});
await step("20% packet loss, then a 500 kbps line: quality steps down, the picture keeps moving, then recovers", async () => {
  const rung = () => a.evaluate(() => (window as any).__room.peer.ad.rung as number), before = await rung();
  const frames = () => b.evaluate(() => { const v = [...document.querySelectorAll("video.film")].find((x) => !(x as any).hidden) as HTMLVideoElement; return v.getVideoPlaybackQuality().totalVideoFrames; });
  const fps = async (ms: number) => { const x = await frames(); await b.waitForTimeout(ms); return ((await frames()) - x) / (ms / 1000); };
  network.loss = 0.2; await until(async () => (await rung()) >= before + 2, 25_000, "step down"); const lossy = await fps(5000);
  network.loss = 0; network.kbps = 500; network.delay = 40; await b.waitForTimeout(4000); const slow = await fps(5000), low = await rung();
  network.kbps = Infinity; network.delay = 0; await until(async () => (await rung()) < low, 60_000, "recover");
  assert.ok(lossy > 5 && slow > 5, `${lossy} / ${slow} fps`); return `${lossy.toFixed(0)} fps during loss, ${slow.toFixed(0)} fps at 500 kbps`;
});
await step("host stops sharing; the film returns", async () => { await btn(a, "Stop sharing").click(); await b.getByText("Meera's screen").waitFor({ state: "detached" }); await until(() => b.evaluate(() => !(document.querySelector("video.film") as any).hidden)); });
await step("series: partner switches episode for both", async () => {
  const p = await a.context().newPage(); await add(p, ep, async () => { await p.getByLabel("This is an episode").check(); await p.getByLabel("Series", { exact: true }).fill("Night Trains"); }); await p.getByText("S1 E1").waitFor({ timeout: 60_000 }); await p.close();
  await btn(b, "Choose a video").click(); await shot(b, "choose"); await b.getByText("Night Trains").first().click(); await a.getByText("Night Trains S1 E1").waitFor(); await btn(b, "Play").click(); await playing(a); await playing(b); await a.waitForTimeout(1500); assert.ok((await gap()) < 0.5);
});
await step("both settle at the end of an episode", async () => { await a.evaluate(() => (window as any).__room.control("seek", { position: 27 })); await until(async () => (await now(a)).paused && (await now(b)).paused && (await now(b)).t > 29, 15_000, "end"); });
await step("removing a partner, then ending", async () => { await btn(a, "Host controls").click(); await btn(a, "Remove Aarav").click(); await btn(a, "Remove Aarav").click(); await b.getByText("The host removed you").waitFor(); await btn(a, "Leave").click(); await btn(a, "End for both").click(); await a.getByRole("heading", { name: /Meera/ }).waitFor(); });
await step("dashboard, history and stats filled in", async () => { await a.goto(URL_ + "/"); await a.getByText("The Long Way Home").first().waitFor(); await a.waitForTimeout(500); await shot(a, "dashboard"); await a.goto(URL_ + "/history"); await a.getByText(/together/).first().waitFor(); });
await step("phone layout has no sideways scroll", async () => {
  const [c, p] = await person({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, storageState: await a.context().storageState() });
  for (const x of ["", "library", "create", "partner", "history", "settings", "profile", "join"]) { await p.goto(`${URL_}/${x}`); await p.waitForTimeout(300); const w = await p.evaluate(() => document.documentElement.scrollWidth); assert.ok(w <= 390, `/${x} is ${w}px wide`); if (!x) await shot(p, "phone-home"); }
  await p.goto(URL_ + "/create"); await p.getByText("The Long Way Home").first().click(); await btn(p, "Open the room").click(); await p.locator(".room").waitFor(); await p.waitForTimeout(1500); await btn(p, /Show chat/).click(); await p.waitForTimeout(400); await shot(p, "phone-room"); await c.close();
});
await step("doors stay locked", async () => {
  const req = a.request, code = async (m: string, u: string, o: object = {}) => (await req.fetch(URL_ + u, { method: m, ...o })).status();
  const lib = await (await req.get(URL_ + "/api/media")).json(), src = lib.media.find((m: any) => m.sources.length).sources[0].url as string;
  assert.equal(await code("GET", src), 200); assert.equal(await code("GET", src.replace(/\/m\/\d+/, "/m/9999999999999")), 403); assert.equal(await code("GET", src.replace(/[^/]+\/[^/]+$/, "hls/%2e%2e/%2e%2e/secret")), 404);
  assert.equal(await code("POST", "/api/rooms", { headers: { Origin: "https://evil.example" }, data: {} }), 403); assert.equal(await code("POST", "/api/media/url", { data: { url: "https://www.netflix.com/watch/1" } }), 400); assert.equal(await code("POST", "/api/media/url", { data: { url: "javascript:alert(1)//.mp4" } }), 400);
  const [c, p] = await person(); await register(p, "Nosy"); const theirs = await (await p.request.get(URL_ + "/api/media")).json(); assert.equal(theirs.media.length, 0); assert.equal((await p.request.fetch(`${URL_}/api/media/${lib.media[0].id}`, { method: "DELETE" })).status(), 404); await c.close();
});
await step("password reset", async () => {
  const [c, p] = await person(); let log = ""; server.stdout!.on("data", (d) => { log += d; }); await p.goto(URL_ + "/forgot"); await p.getByLabel("Email").fill("aarav@example.com"); await btn(p, "Send reset link").click(); await p.getByText(/on its way/).waitFor(); await until(async () => /reset\?token=/.test(log), 5000, "mail");
  await p.goto(/http\S+reset\?token=\S+/.exec(log)![0]); await p.getByLabel("New password").fill("a brand new one"); await btn(p, "Save password").click(); await p.getByRole("heading", { name: /Aarav/ }).waitFor(); await b.goto(URL_ + "/library"); await b.getByRole("heading", { name: "Welcome back" }).waitFor(); await c.close();
});
server.kill(); await browser.close(); console.log("\nAll passed."); process.exit(0);
