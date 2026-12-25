# Play with friends

Up to 8 players per room. Host a room, then share the QR code or the link.

## 1. Same Wi-Fi or phone hotspot

```
npm install
npm run dev
```

1. Open http://localhost:5173 on this PC and choose **Host a room**.
2. Friends on the same Wi-Fi scan the QR code. It already contains this PC's address.

If a phone can't connect:

- Windows Firewall asks about Node the first time. Allow **private networks**.
- Guest and school Wi-Fi often keep devices apart. Use a phone hotspot instead.

For smoother phones, use the built game: `npm run build`, then `npm run start`, then http://localhost:3000.

## 2. Friends anywhere, from your PC

Install [cloudflared](https://developers.cloudflare.com/tunnel/downloads/). No account is needed. Then use two terminals:

```
npm run build
npm run start
```

```
cloudflared tunnel --url http://localhost:3000
```

cloudflared prints an address like `https://some-random-words.trycloudflare.com`.

**Open that https address yourself too, and host the room there.** The QR code and link are made from the address you host on. A room hosted on `localhost` gives a link that only works on your Wi-Fi.

Anyone with the address can open the game while the tunnel runs. Close the terminal to stop it. The address changes every time.

## 3. Always online

The `Dockerfile` builds everything. The host supplies https, and the invite links follow it.

| Setting | Value |
|---|---|
| Port | `PORT` if the host sets it, otherwise 3000 |
| Health check path | `/api/health` |
| Number of instances | **exactly one** |

Rooms live in memory, so with two instances friends could land on different ones and not find the room. A restart or new deploy ends all rooms.

- **Render:** New, Web Service, pick the repository. It finds the Dockerfile. Set the health check path. The free plan sleeps after 15 minutes without players and takes about a minute to wake.
- **Railway:** New Project, Deploy from GitHub repo. Then create a public domain in the service's network settings.
- **Fly.io:** `fly launch --ha=false` (without the flag it starts two machines). Check that `internal_port` in `fly.toml` is 3000.

Prices and free plans change, so check them first. Choose a region close to the players.

To try the image on your own PC:

```
docker build -t apex-rush .
docker run --rm -p 3000:3000 apex-rush
```

The server sends visitors of a public address from http to https. If your proxy only speaks http, set `FORCE_HTTPS=0`.

## On phones

- Turn the phone sideways.
- Sound starts with the first tap. If the speaker icon pulses blue during a race, tap anywhere once.
- On an iPhone with iOS 17 or later the game plays even with the silent switch on, and music from other apps stops. On older ones, turn the switch off.
- Keep the game open during a race. A player who sends nothing for about 12 seconds, for example with a locked phone, leaves the race.
- If it stutters, choose **Low** under Settings.
