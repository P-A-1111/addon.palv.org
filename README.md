# palv addon

BitChord addon gateway running at [addon.palv.org](https://addon.palv.org).
Discord sign-in issues a personal 24-hour manifest with three resources:
`search`, `stream` and `isrc`. A module index (`index.json`) offers one
standalone module, Classical Archive.

Part of the [P-A-1111](https://github.com/P-A-1111) organization.

## Sources and honest quality

Only sources that deliver complete tracks are kept. Labels come from the
delivered file, never from the catalog entry alone.

| Source | What it delivers | Quality rule |
| --- | --- | --- |
| NetEase | Primary catalog search; stream resolved through mirrors configured on the server | The delivered file is probed before any lossless/hi-res label is shown. Some tracks fall back to a lower format. |
| Classical Archive | Complete FLAC files from Internet Archive classical items (classical queries) | Lossless FLAC. Hi-res only when the file header proves it. |
| Hi-Res Archive Catalog | Small local catalog (`config/hi192.json`) of Archive FLAC files | 24-bit/192 kHz verified from the STREAMINFO header at catalog build time. |

Removed on purpose: sources that were broken, showcase-only, preview-only
or mismatched tracks are not listed anywhere as active. There is no Atmos
source, and nothing is labeled hi-res by default.

## Install and run

Requires Node.js 22+.

```bash
npm ci
cp .env.example .env   # fill in real values on the server only
npm run build
npm start
```

The server listens on `HOST:PORT` (default `127.0.0.1:3300`) and serves the
bundled worker in `dist/worker_bundle.js`. Put it behind your reverse proxy.

Configuration is environment-only; see `.env.example` for the full list.
Two rules that matter:

- **Meting mirrors** (`METING_MIRRORS`) are deployment configuration. Real
  mirror endpoints live only in the server `.env` — never in this repo,
  its README, tests or commits. With no mirrors configured, NetEase stream
  resolution fails cleanly instead of guessing.
- **The database** (`DB_PATH`) lives outside the repo. Database files,
  dumps and `.env` are gitignored; never commit them.

## Use

1. Open [addon.palv.org](https://addon.palv.org) and sign in with Discord.
2. Complete the checkpoint step if shown; you get a personal manifest URL
   valid for 24 hours.
3. Add that URL in BitChord under Settings → Addons / Sources.

API shape (token required for search/stream/isrc):

- `GET /<token>/manifest.json` — personal manifest (`search`, `stream`, `isrc`)
- `GET /index.json` — module index (Classical Archive module)
- `GET /<token>/search?q=...` — track search
- `GET /<token>/stream/<trackId>` — resolved stream URL with verified quality
- `GET /<token>/isrc?isrc=...` — ISRC lookup
- `GET /api/stats` — public counters and source distribution

## Scripts

| Script | Purpose |
| --- | --- |
| `npm run build` | Generate embedded assets and bundle the worker |
| `npm start` | Run the server |
| `npm test` | Security and contract tests (`scripts/test_security.js`) |
| `npm run optimize-db` | SQLite maintenance on `DB_PATH` (or a path argument) |
| `npm run refresh-hi192` | Rebuild the verified hi-res catalog (`config/hi192.json`) |

`scripts/build_assets.js` runs as part of the build and embeds the public
pages, CSS/JS, manifest, index and the Classical module into the bundle.

## Security

- Admin actions are POST-only with CSRF tokens; a POST that cannot be
  parsed or verified fails closed and never reaches the mutation handler.
- OAuth state cookies are never cleared by a mismatched or successful
  callback, so parallel sign-in attempts do not kill each other.
- Stream probing validates redirect hops and rejects private/reserved
  targets, including IPv4-mapped IPv6 forms.
- Tokens are HMAC-signed and expire in 24 hours; bans and revocations are
  enforced server-side.
- No tracking scripts, no telemetry beacons. Server logs are operational
  only (hashed IP, path, status, latency) and never contain tokens,
  mirrors or secrets.

## Bots and contribution

Automated clients: respect rate limits, do not scrape the manifest/search
endpoints, and do not redistribute resolved stream URLs. Datacenter/proxy
traffic is restricted on the authenticated routes.

Contributions are welcome via pull requests to this repository. Keep the
rules above: real sources only, honest quality labels, no mirror endpoints
or secrets in code, tests or docs, and English in code, comments and UI.
Run `npm test` and `npm run build` before opening a PR.
