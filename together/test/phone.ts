/** The phone app: installable, opens offline, sheets, Back button, gestures and sideways viewing. */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
const U = "http://localhost:3997", tmp = mkdtempSync("/tmp/phone-"), film = path.join(tmp, "Film.mp4"), shots = process.env.SHOTS;
execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "gradients=s=640x360:r=24:d=90:c0=0x3a2360:c1=0xf58ab8:speed=0.02", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", film]);
const s = spawn("node", ["server/index.ts"], { env: { ...process.env, PORT: "3997", PUBLIC_URL: U, STUN_URLS: "", DATA_DIR: path.join(tmp, "d") }, stdio: ["ignore", "pipe", "inherit"] });
await new Promise((r) => s.stdout.once("data", r));
const br = await chromium.launch({ executablePath: process.env.CHROME, args: ["--autoplay-policy=no-user-gesture-required"] });
const ctx = await br.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }), p = await ctx.newPage();
p.on("pageerror", (e) => console.log("page error:", e.message));
const ok = (n: string) => console.log("ok  ", n), shot = async (n: string) => { if (shots) await p.screenshot({ path: path.join(shots, n + ".png") }); };
const time = () => p.evaluate(() => (document.querySelector("video.film") as HTMLVideoElement).currentTime);
try {
  await ctx.request.post(U + "/api/auth/register", { data: { name: "Meera", email: "m@x.co", password: "12345678" } });
  await p.goto(U); await p.evaluate(() => navigator.serviceWorker.ready);
  const cdp = await ctx.newCDPSession(p), { installabilityErrors: bad } = (await cdp.send("Page.getInstallabilityErrors")) as any;
  assert.deepEqual(bad.filter((e: any) => e.errorId !== "in-incognito"), []); const man = (await cdp.send("Page.getAppManifest")) as any; assert.deepEqual(man.errors, []); ok("Chrome accepts it as installable");
  await p.getByText("Get the Together app").waitFor(); await shot("app-home");
  await p.reload(); await ctx.setOffline(true); await p.reload(); await p.getByText("Can't reach Together").waitFor(); await ctx.setOffline(false); await p.getByRole("heading", { name: /Meera/ }).waitFor(); ok("opens offline, and recovers by itself");
  const push = (d: object) => ctx.request.post(U + "/api/push", { data: d }).then((r) => r.status()), keys = { p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString("base64url"), auth: Buffer.alloc(16).toString("base64url") };
  assert.equal(await push({ endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys }), 201); for (const e of ["http://127.0.0.1/", "https://evil.example/", "https://fcm.googleapis.com.evil.example/", "https://fcm.googleapis.com:8443/x"]) assert.equal(await push({ endpoint: e, keys }), 400); ok("push addresses are restricted to real push services");
  await p.goto(U + "/library"); await p.getByRole("button", { name: "Add a video" }).first().tap(); await p.waitForTimeout(400);
  const box = (await p.locator(".dialog").boundingBox())!; assert.ok(Math.abs(box.y + box.height - 844) < 2 && box.width === 390); await shot("app-sheet"); ok("dialogs are bottom sheets");
  await p.goBack(); await p.locator(".dialog").waitFor({ state: "detached" }); assert.ok(p.url().endsWith("/library")); ok("Back closes the sheet, not the page");
  await p.getByRole("button", { name: "Add a video" }).first().tap(); await p.locator("input[type=file]").setInputFiles(film); await p.locator("button.primary", { hasText: /^Upload$/ }).tap(); await p.getByText("1 min", { exact: false }).or(p.getByText("2 min")).first().waitFor({ timeout: 60_000 });
  await p.goto(U + "/create"); await p.getByText("Film", { exact: true }).tap(); await p.getByRole("button", { name: "Open the room" }).tap(); await p.getByRole("button", { name: "Play", exact: true }).tap();
  await p.waitForFunction(() => (document.querySelector("video.film") as HTMLVideoElement)?.currentTime > 1); const b = (await p.locator(".stage").boundingBox())!, t = await time();
  await p.touchscreen.tap(b.x + b.width * 0.85, b.y + 40); await p.waitForTimeout(80); await p.touchscreen.tap(b.x + b.width * 0.85, b.y + 40); await p.waitForTimeout(1200); assert.ok((await time()) > t + 9, "skip"); ok("double tap skips ten seconds");
  await p.waitForTimeout(3200); const idle = () => p.locator(".stage.idle").count(); assert.equal(await idle(), 1); await p.touchscreen.tap(b.x + b.width / 2, b.y + 60); await p.waitForTimeout(200); assert.equal(await idle(), 0); await p.touchscreen.tap(b.x + b.width / 2, b.y + 60); await p.waitForTimeout(200); assert.equal(await idle(), 1); assert.equal(await p.evaluate(() => (document.querySelector("video.film") as HTMLVideoElement).paused), false); ok("tap shows and hides controls without pausing");
  await p.setViewportSize({ width: 844, height: 390 }); await p.waitForTimeout(300); const l = (await p.locator(".stage").boundingBox())!; assert.deepEqual([l.width, l.height], [844, 390]); await p.touchscreen.tap(420, 150); await p.waitForTimeout(400); await shot("app-landscape"); ok("sideways fills the screen");
  await p.setViewportSize({ width: 390, height: 844 }); await p.waitForTimeout(300); await p.getByRole("button", { name: "Host controls" }).tap(); await p.waitForTimeout(400); await p.getByRole("button", { name: "End watch party" }).tap(); await p.waitForTimeout(400); await p.getByRole("button", { name: "End watch party" }).tap(); await p.getByRole("heading", { name: /Meera/ }).waitFor(); await p.waitForTimeout(500); assert.equal(new URL(p.url()).pathname, "/"); ok("ending from a sheet lands on Home");
  console.log("All passed.");
} catch (e) { await p.screenshot({ path: "/tmp/phone-fail.png" }); console.log("FAIL", e); process.exitCode = 1; }
s.kill(); await br.close(); process.exit();
