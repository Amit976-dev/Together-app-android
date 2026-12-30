# Together

A private, two-seat watch party: synced films, screen sharing, voice and video, chat.

## Run it on your computer

You need [Node.js 22.18 or newer](https://nodejs.org) and [FFmpeg](https://ffmpeg.org/download.html).

```
npm install
npm run build
npm start
```

Open http://localhost:3000. To try both seats, use a normal window and a private window.
Browsers only allow cameras and screen sharing on `localhost` or `https`, so your partner needs the online version below.

## Put it online

You need a Linux server with Docker (2 CPUs and 4 GB memory is comfortable; converting films is the heavy part) and a domain pointing at it.

1. Open ports 80, 443, 3478 (TCP and UDP) and 49160-49200 (UDP).
2. Copy the project over. Create `.env`:
   ```
   DOMAIN=watch.example.com
   TURN_SECRET=<output of: openssl rand -hex 32>
   ```
3. `docker compose up -d --build`, then open `https://watch.example.com`.

If the server sits behind NAT (AWS, Google Cloud), add `--external-ip=<public ip>` to the `turn` command.
Optional extras (Google sign-in, reset emails, GIF search, CDN) are described in `.env.example`.
Everything to back up is in the `data` volume.

**Vercel:** it doesn't host long-lived WebSockets with local storage, so run the whole app as the one container above.

## Install it as a phone app

Do this on the online (`https`) version; phones refuse to install from plain `http`.

- **Android (Chrome):** open the site, log in, tap **Install** on the home page.
- **iPhone (Safari):** tap Share, then **Add to Home Screen**. Open it from the new icon.

Then turn on **Settings > Notifications** for movie night invites and messages while the app is closed. On iPhone this only works from the installed app (iOS 16.4 or newer). The keys are created by themselves in `data/vapid.json`; keep that file, or everyone has to turn notifications on again.

In a room: tap to show or hide controls, double tap a side to skip 10 seconds, turn the phone sideways to fill the screen.

## Android APK

`android/` is a small native app around the site: camera and microphone permissions, file picking, sideways full screen, staying awake in a room, and invite notifications.

**Build it on GitHub (free, no computer set-up).** Put this project in a **private** repository; it contains the app's signing key. Open **Actions > Build APK > Run workflow**, optionally type your server address, and download `Together-apk` when it finishes.

**Or on a computer** with the Android SDK (`platforms;android-35` and build-tools) and Java 17: `android/build.sh https://watch.example.com`. The result is `android/out/Together.apk`.

Keep `android/signing/`. Android only accepts updates signed with the same key.

- Without a built-in address the app asks for one on first launch. A computer on the same Wi-Fi works too, such as `192.168.1.5:3000`, but Android blocks camera and microphone there because it isn't https.
- Closed-app notifications cover movie night invites and can take about 15 minutes. The home-screen version from the site gets them at once, and chat messages too.
- Google sign-in is hidden in the APK because Google blocks it inside apps like this. Use email and password.

## How sync works

- The server owns the playback state (`server/rooms.ts`). Every change carries room, user, type, position, state, time and sequence number.
- Each browser measures its clock offset to the server and works out where the film should be (`shared/sync.ts`).
- Under 0.1 s apart: nothing. Under 1 s: up to 10% speed change. Over 1 s: one jump, at most every 3 s.
- If one side stalls for 0.45 s, both pause and resume together. After 15 s the other person carries on.
- Rooms, seats and positions are saved, so a refresh, dropped connection or server restart comes back to the same spot.

## Calls and screen sharing

`web/lib/rtc.ts` connects the two browsers directly. With two people an SFU would add a hop and delay without saving bandwidth, so there isn't one; TURN relays when a direct route is blocked. Every 2 s it reads loss, round trip and bandwidth, and `shared/adapt.ts` picks the resolution (1080p down to 270p). The film gets priority over the faces, and each has its own limit in the Quality panel.

## Where things are

| Folder | What |
|---|---|
| `server/` | HTTP, WebSockets, accounts, uploads, FFmpeg, `schema.sql` |
| `shared/` | Sync and quality logic, used by both sides and unit tested |
| `web/` | React app |
| `test/` | Unit tests, and a two-browser test with a deliberately bad network |

## Tests

```
npm test                          # sync and quality logic
npx playwright install chromium
npm run test:e2e                  # two browsers, about 6 minutes
npm run typecheck
```

By hand, try: one phone on mobile data; switching Wi-Fi off and on mid-film; sharing a browser tab with sound; Safari on iPhone. The Quality panel shows ping, loss, jitter, frame drops, buffer and the gap between you.

## Good to know

- Phones and tablets, including the installed app, can watch a shared screen but can't share their own. That would need a separate native app.
- Netflix, Prime Video, Disney+ and similar protect their video. A shared screen may be black, and Together doesn't try to get around that.
- Mac browsers share sound from a tab, not usually from a whole screen.
- Data lives in one SQLite file and one server process, which suits rooms of two. To run several servers, move room state to Redis and the tables to PostgreSQL; all SQL goes through `server/db.ts`.
- Chat is stored on your server, readable by whoever runs it. Calls and shared screens are encrypted between the two browsers.
