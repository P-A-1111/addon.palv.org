# BitChord Audio Gateway

A self-hosted addon gateway for the [BitChord](https://github.com/kushagrasinghx/BitChord) music player. It exposes a token-protected manifest with `search`, `stream`, and `isrc` resources, resolves tracks across multiple configured sources, and serves a small public website with documentation, status, help, and legal pages.

Live instance: [addon.palv.org](https://addon.palv.org)

> Audio quality depends on the source and the individual track. The gateway reports the format it can verify and falls back gracefully when a lossless or hi-res version is not available.

## Features

- **BitChord addon protocol** — `manifest.json`, search, stream resolution, and ISRC lookup behind a signed token.
- **Discord OAuth access flow** — users authenticate with Discord and receive a short-lived, HMAC-signed manifest token. No streaming-service credentials are stored in the client.
- **Multi-source resolution** — parallel source lookup with quality-aware ranking and automatic fallback when an upstream fails.
- **Honest quality labels** — lossless and hi-res badges are tied to the actual delivered format, verified by probing stream metadata where possible.
- **Admin panel** — operational dashboard for stats, sessions, and abuse controls.
- **Checkpoint / safelink flow** — a lightweight interstitial step before token delivery, with rate limiting per user.
- **Public pages** — home, about, docs, help, status, privacy, terms, contact, and DMCA pages in English.
- **SQLite storage** — embedded database for sessions, stats, and cache; no external database required.
- **Optional integrations** — Telegram MTProto source and weekly mirror jobs, both disabled unless configured.

## Tech stack

- **Runtime:** Node.js (`server.js`)
- **Application code:** TypeScript (`src/index.ts`), bundled with esbuild into `dist/worker_bundle.js`
- **Database:** SQLite via `sqlite3`, with a D1-compatible adapter layer
- **Frontend:** static HTML/CSS/JS in `public/`
- **Auth:** Discord OAuth2, HMAC-signed tokens, optional Cloudflare Turnstile

## Getting started

### Requirements

- Node.js 22 or newer
- A Discord application (for OAuth), if you enable Discord auth

### Install and run

```bash
git clone https://github.com/palv1111/addon.palv.org.git
cd addon.palv.org
npm install
cp .env.example .env
# edit .env with your own values
npm run build
npm start
```

The server listens on the port configured in `server.js` (default `3300`) and is normally placed behind a reverse proxy such as Angie, nginx, or Cloudflare.

## Configuration

All configuration is done through environment variables. See `.env.example` for the full list. The most important ones:

| Variable | Required | Purpose |
| --- | --- | --- |
| `TOKEN_SECRET` | Yes | Secret used to sign manifest tokens. Use a long random value. |
| `ADMIN_PASSWORD` | Yes | Password for the admin panel. |
| `DISCORD_CLIENT_ID` | For Discord auth | Discord OAuth application client ID. |
| `DISCORD_CLIENT_SECRET` | For Discord auth | Discord OAuth application client secret. |
| `BITCHORD_AUTH_MODE` | No | Auth mode: `none`, `discord`, or `turnstile`. |
| `TURNSTILE_SITEKEY` / `TURNSTILE_SECRET_KEY` | For Turnstile | Cloudflare Turnstile keys. |
| `DB_PATH` | No | Path to the SQLite database file. |
| `METING_MIRRORS` | No | Comma-separated mirror base URLs. |
| `DMCA_IDS` | No | Comma-separated track IDs to block for takedown requests. |

Never commit a real `.env` file. Secrets belong on the server only.

## Scripts

| Command | Description |
| --- | --- |
| `npm run build` | Build static assets and bundle `src/index.ts` with esbuild. |
| `npm start` | Start the gateway server. |
| `npm test` | Run the engine, Telegram, and mirror test scripts. |
| `npm run optimize-db` | Vacuum and optimize the SQLite database. |
| `npm run refresh-hi192` | Refresh the local hi-res catalog index. |
| `npm run telegram-login` | Create a Telegram MTProto session (optional integration). |

## Project structure

```text
.
├── server.js              # Node HTTP server entry point
├── src/
│   ├── index.ts           # Main gateway application
│   ├── assets.ts          # Embedded static assets
│   ├── sqlite_d1_adapter.js
│   ├── telegram_service.js
│   └── telegram_download.js
├── public/                # Public website pages, CSS, and JS
├── scripts/               # Build, test, and maintenance scripts
├── modules/               # BitChord module definitions
├── manifest.json          # Addon manifest template
├── schema.sql             # SQLite schema
└── .env.example           # Configuration template (no real secrets)
```

## How access works

1. The user opens the gateway website and signs in with Discord.
2. After a short checkpoint step, the gateway issues a signed manifest URL.
3. The user adds that URL as an addon in BitChord.
4. BitChord calls `search`, `stream`, and `isrc` resources with the token; tokens expire and can be renewed through the website.

## Security notes

- Tokens are HMAC-signed and time-limited; treat manifest URLs as credentials.
- Keep `TOKEN_SECRET`, `ADMIN_PASSWORD`, and OAuth secrets only in the server environment.
- Rotate any secret that has ever been pasted into a chat, issue, or commit.
- Put the gateway behind HTTPS and a reverse proxy with sensible rate limits.
- Blocked track IDs for takedown requests can be listed in `DMCA_IDS`.

## Deployment

The production instance runs as a container behind a reverse proxy with Cloudflare in front. Any host that can run Node.js 22, keep a persistent SQLite file, and terminate HTTPS can run the gateway. Build before deploying:

```bash
npm install --omit=dev
npm run build
npm start
```

## License

Private project. All rights reserved unless a license file is added to this repository.

## Disclaimer

This gateway is an interoperability layer for the BitChord player. It does not host audio files. Availability and quality of any track depend entirely on the configured upstream sources and the rights attached to them.
