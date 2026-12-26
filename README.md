# 🪳 Cockroach Multi-Session WhatsApp Bot

XLICON-V2-MD ke plugins/handler par based. **Bohat se numbers** aik hi server par:
har number ka alag session folder (`sessions/<number>/`), alag socket, alag message store.

## Pairing (web)
Bot ka URL kholo → number likho → pairing code → WhatsApp Linked Devices mein code.
API (cockroach-pair-site compatible):
- `POST /api/pair {number}` → `{code, requestId, status}`
- `GET /api/status?id=<requestId>` → `{status: pairing|ready|timeout}`
- Pair site connect: `https://cockroach-pair-site.vercel.app/?backend=https://BOT-URL`

## Limits / RAM guard
- `MAX_SESSIONS` (default 10) — is se zyada numbers nahi lagenge
- `MAX_RAM_MB` (default 1200) — RAM full ho to naya pairing ruk jata hai,
  purana pairing session band ho jata hai. Connected numbers band nahi hotay.
- BotKeep free: 1.5GB RAM total → MAX_SESSIONS=8, MAX_RAM_MB=1200 rakho.
  Halka session ~60-120MB leta hai, media commands par zyada.
- SkyHost free: 1GB RAM total, idle sleep ho sakta hai → MAX_SESSIONS=5, MAX_RAM_MB=750.
  Worker/web service, 1 replica, Recreate strategy, session volume lagao warna
  redeploy par sab numbers dobara pair karne parenge.

## Admin
- `ADMIN_NUMBERS` env (comma se) — owner commands in numbers ke liye.
  Har paired user apne number se apna bot chala sakta hai.
- `GET /api/sessions` + header `X-Admin-Token: <ADMIN_TOKEN>` — list
- `POST /api/disconnect {number}` + admin token — number hatao
- Safety: `exec`, `Addowner`, `setprefix` plugins hataye gaye hain
  (multi-user mein har user server code chala sakta tha).

## Deploy
BotKeep: GitHub repo se server banao, Node 22, startup `node index.js`,
env MAX_SESSIONS / MAX_RAM_MB / ADMIN_TOKEN set karo, web gateway on karo.
SkyHost: GitHub repo, web service, port env auto, volume `sessions/` par.

## Warning
Har number apni marzi se pair kare. Spam/bulk message se number ban ho sakta hai.
Session folders = WhatsApp login, kisi ko mat do.
