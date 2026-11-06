# BitChord Streaming Modules & Addon Protocol
### Gateway: [addon.palv.org](https://addon.palv.org)
---

Credentialless Tidal and Archive.org streaming modules and Addon Protocol for [BitChord](https://github.com/kushagrasinghx/BitChord) (`v1.5.2` and newer).

---

## 🚀 How to Add in BitChord

### Method 1: Authenticated Gateway (Recommended)
1. Visit **https://addon.palv.org** in your browser.
2. Sign in with Discord and complete the human check to generate your 24-hour endpoint.
3. In **BitChord > Settings > Sources > Add Source**, paste your generated URL:
   ```text
   https://addon.palv.org/{token}
   ```

### Method 2: Direct Manifest / Module Source
When adding a direct repository manifest in **BitChord > Settings > Sources**:

- **Direct Gateway URL:**
  ```text
  https://addon.palv.org/manifest.json
  ```
- **Alternative Index:**
  ```text
  https://addon.palv.org/index.json
  ```
- **GitHub Raw URL:**
  ```text
  https://raw.githubusercontent.com/palv1111/bitchord-streaming-modules/main/manifest.json
  ```

---

## Endpoints

| Endpoint | Method | Description |
|---|---|---|
| `/ping` | `GET` | Latency and healthcheck probe |
| `/manifest.json` | `GET` | Repository module catalog |
| `/{token}/manifest.json` | `GET` | Addon protocol discover manifest |
| `/{token}/search?q={query}` | `GET` | Multi-engine search (Tidal + Internet Archive) |
| `/{token}/stream/{trackId}` | `GET` | Direct lossless audio stream resolver |
| `/admin` | `GET/POST` | Administrative session monitor and ban controls |

---

## Included Modules

### 1. Tidal FLAC via tracks.monochrome.st (`bitchord-tidal-REDACTED`)
- **Credentialless:** Public read-only Tidal index. No account, no token.
- **Stream:** Direct `/track/{id}?quality=LOSSLESS` proxy URL, claimed only after a 4-byte `fLaC` Range-probe check.
- **Timeouts:** 6s search / 6s probe, retried only on fast 5xx.

### 2. Internet Archive FLAC (`archive-REDACTED`)
- **Credentialless:** Public `advancedsearch.php` + `metadata/{id}` + `/download/{id}/{file}`.
- **Stream:** Direct `REDACTED/download` URL, 4-byte `fLaC` check.

---

## Contract Verification

Both `index.json` and `manifest.json` conform to the BitChord QuickJS and Addon specifications:

```bash
python test_contract.py
```
