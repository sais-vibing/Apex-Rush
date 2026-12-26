# Play with friends

Up to 8 players per room. Host a room, then share the QR code or the link.

## 1. Friends anywhere, right now

```
npm install
npm run online
```

`npm install` is needed only once. The first start also downloads Cloudflare's free tunnel program (about 60 MB, no account, no admin rights).

1. Wait for the address. It looks like `https://some-random-words.trycloudflare.com`.
2. Open that address, or http://localhost:3000 on this PC, and choose **Host a room**.
3. Check that the lobby says **PUBLIC ONLINE**. Then share the QR code or the link. They work on 5G, college Wi-Fi and in other cities.

- Keep the window open. **Ctrl+C** ends the game for everyone.
- The address changes with every start, so send a new link each time.
- If port 3000 is taken, the game uses the next free one and says so.
- Anyone who has the address can open the game while it runs.
- **No public address?** Some networks block tunnels. Connect this PC to a phone hotspot and start again.
- If the lobby says **LOCAL WI-FI ONLY**, the tunnel isn't open yet or has closed. The QR code changes by itself once it is.

## 2. Always online, without your PC

The file `render.yaml` sets everything up on [Render](https://render.com): Singapore, free plan, one instance.

1. Push the project to GitHub.
2. In Render choose **New**, then **Blueprint**, and connect `sais-vibing/Apex-Rush`.
3. Choose **Apply** and wait for the build. Your link is `https://...onrender.com`. It stays the same.

What the free plan means:

- After 15 minutes without anyone playing, the server goes to sleep. The next visitor waits about a minute.
- Render may restart it at any time, and every push to GitHub deploys again. Both end all races.

**Other hosts** (Railway, Fly.io and so on) can use the `Dockerfile`: port from `PORT` or 3000, health check `/api/health`, and **exactly one instance**. Rooms live in memory, so with two instances friends could land on different ones. On Fly.io use `fly launch --ha=false`.

Prices and free plans change, so check them first.

To try the image on your own PC:

```
docker build -t apex-rush .
docker run --rm -p 3000:3000 apex-rush
```

The server sends visitors of a public address from http to https. If your proxy only speaks http, set `FORCE_HTTPS=0`.

Invites use the address the game is opened at. If the game runs behind another public address, set `PUBLIC_URL=https://race.example.com`.

## 3. Same Wi-Fi or phone hotspot, without the internet

```
npm run build
npm run start
```

1. Open http://localhost:3000 on this PC and choose **Host a room**.
2. Friends on the same Wi-Fi scan the QR code. It already contains this PC's address.

If a phone can't connect:

- Windows Firewall asks about Node the first time. Allow **private networks**.
- Guest and college Wi-Fi often keep devices apart. Use `npm run online` or a phone hotspot instead.

## The ping

The lobby shows the delay between each player and the server, and the race shows your own.

| Dot | Delay | What you notice |
|---|---|---|
| Green | under 80 ms | nothing |
| Amber | under 200 ms | opponents are really a little further ahead than they look |
| Red | 200 ms and more | contact with other cars feels wrong |

## On phones

- Turn the phone sideways.
- Sound starts with the first tap. If the speaker icon pulses blue during a race, tap anywhere once.
- On an iPhone with iOS 17 or later the game plays even with the silent switch on, and music from other apps stops. On older ones, turn the switch off.
- Keep the game open during a race. A player who sends nothing for about 12 seconds, for example with a locked phone, leaves the race.
- If it stutters, choose **Low** under Settings.
