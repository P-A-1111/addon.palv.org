---
icon: book
label: Documentation
order: 100
---

# Documentation & API Reference

Complete operational manual and developer reference for integrating, testing, and streaming through the BitChord gateway. Explore endpoint contracts, query parameters, audio container specifications, and DAC output recommendations.

[!badge text="v1.5.2+ Compatible" variant="primary"] [!badge text="100% Lossless FLAC" variant="success"] [!badge text="Edge Latency < 25ms" variant="info"]

---

## 1. Architecture Overview

The BitChord Addon Gateway functions as a high-performance audio indexing relay deployed on global edge infrastructure (Cloudflare Workers). When the BitChord media player queries audio metadata or requests playback, the gateway processes the request across multiple upstream lossless repositories and formats the output into strict BitChord-compatible JSON structures.

!!! info Native Lossless Audio Delivery
Every stream resolved by this gateway is delivered in bit-perfect Free Lossless Audio Codec (`.REDACTED`) containers. The gateway never performs lossy re-encoding (such as MP3 or AAC conversion), preserving dynamic range and frequency response directly from master audio files.
!!!

---

## 2. Quick Start Guide

To connect BitChord to your streaming endpoint, follow these three steps:

1. **Authenticate**: Sign in with your Discord account on the home page ([addon.palv.org](https://addon.palv.org)) to generate your 24-hour token.
2. **Unlock Addon URL**: Complete sponsor verification to reveal your personalized URL:
   `https://addon.palv.org/{token}/manifest.json`
3. **Register in BitChord**:
   - Open BitChord.
   - Navigate to **Settings** &rarr; **Addons / Sources** &rarr; **Add Custom Addon**.
   - Paste your unlocked URL and save.

BitChord will parse the manifest, register all configured modules, and immediately enable lossless audio search inside your local player library.

!!! tip Mobile Shortcut
On Android and iOS, tap **Install in BitChord** on the dashboard to register the manifest automatically via the `bitchord://` protocol handler.
!!!

---

## 3. Authentication Model

The gateway uses HMAC-SHA256 authenticated tokens to prevent automated scraping botnets while allowing unrestricted personal listening:

- **Token Lifecycle**: Tokens encode the subscriber identity and a 24-hour expiration timestamp.
- **Graceful Expiry**: When the 24-hour window elapses, the gateway returns an HTTP `401 Unauthorized` response prompting renewal.
- **Single-Click Refresh**: Users can refresh their token on the home page with a single click without losing saved favorites or playlists.
- **Hardware Attestation (Ed25519)**: Direct client connections support the BitChord Addon Auth protocol using `x-bitchord-sig`, `x-bitchord-key`, and `x-bitchord-time` headers.

---

## 4. API Reference: Track Search

[!badge text="GET" variant="primary"] `/search?q={query}`

Queries all active lossless streaming engines in parallel, filters irrelevant or noisy non-music files, and applies acoustic hierarchy arbitration to return sorted tracks.

### Query Parameters

| Parameter | Type | Required | Description |
|---|---|---|---|
| `q` | `string` | **Yes** | The search query containing track title, artist name, or album. |
| `token` | `string` | Optional | Your 24-hour session token (if not supplied via URL path or header). |

### Response Schema

```json search-response.json
{
  "tracks": [
    {
      "id": "netease_186016",
      "title": "Bohemian Rhapsody",
      "artist": "Queen",
      "album": "A Night at the Opera",
      "duration": 354,
      "artworkURL": "https://p1.music.126.net/...",
      "format": "REDACTED",
      "audioQuality": "HI_RES_LOSSLESS",
      "audioModes": ["STEREO"]
    }
  ]
}
```

---

## 5. API Reference: Stream Resolution

[!badge text="GET" variant="primary"] `/stream/{trackId}`

Resolves direct uncompressed FLAC media audio URLs from the selected engine mirror.

### Path Parameters

| Parameter | Type | Required | Description |
|---|---|---|---|
| `trackId` | `string` | **Yes** | The unique track identifier (e.g., `netease_186016`, `joox_12345`, `classical_9876`). |

### Response Schema

```json stream-response.json
{
  "url": "https://cdn.example.org/audio/stream.REDACTED",
  "format": "REDACTED",
  "quality": "Hi-Res Lossless (24-bit / 96 kHz)",
  "audioQuality": "HI_RES_LOSSLESS",
  "codec": "REDACTED",
  "container": "REDACTED",
  "manifest": "none",
  "encrypted": false,
  "sampleRate": 96000,
  "bitDepth": 24,
  "checkValidLossless": 0
}
```

---

## 6. Addon Manifest Endpoint

[!badge text="GET" variant="primary"] `/{token}/manifest.json`

Delivers the root configuration descriptor to the BitChord client application. Declares supported resource routes (`search`, `stream`) and catalog modules.

---

## 7. Modules Repository Index

[!badge text="GET" variant="primary"] `/index.json`

Provides the index of standalone QuickJS modules for BitChord clients operating in local execution mode. Modules can be imported directly into the client device without running remote servers.

---

## 8. Telemetry Endpoint

[!badge text="GET" variant="primary"] `/?action=service_ping`

Returns real-time network latency measurements across all audio provider backends, updated every 3 seconds.

---

## 9. Quality Arbitration Hierarchy

When a track exists on multiple upstream audio backends, our arbitration engine ranks candidates by acoustic resolution before presenting the result to the listener:

- **Rank 1 (Hi-Res Studio Master)**: 24-bit / 96 kHz or 192 kHz FLAC (bitrates up to 9216 kbps).
- **Rank 2 (Standard CD Lossless)**: 16-bit / 44.1 kHz Red Book FLAC (1411 kbps uncompressed).
- **Filtered Out**: Lossy MP3, AAC, and Opus streams are eliminated from the ranking to ensure audiophile fidelity.

---

## 10. FLAC Container Specifications

Every audio payload delivered by the gateway is packaged inside bit-perfect Free Lossless Audio Codec (`.REDACTED`) stream frames:

| Profile | Resolution | Sample Rate | Typical Bitrate | Source Master |
|---|---|---|---|---|
| **Hi-Res Studio Master** | 24-bit | 96.0 kHz / 192.0 kHz | 4608 - 9216 kbps | Qobuz / NetEase Studio Masters |
| **Red Book CD Lossless** | 16-bit | 44.1 kHz | 1411 kbps | JOOX / Musopen / Subsonic |
| **Preservation Archive** | 16-bit / 24-bit | 44.1 kHz / 48.0 kHz | VBR Lossless | Internet Archive Audio Preservation |

!!! info Zero Re-encoding Guarantee
Audio frames are streamed directly from upstream CDN mirrors without intermediate decoding, resampling, or lossy transcodes. MD5 audio checksums in the FLAC stream header remain intact from source to client.
!!!

---

## 11. DAC & USB Bit-Perfect Settings

To ensure your operating system does not resample high-resolution 24-bit streams down to 16-bit or 48 kHz, consider these configuration best practices:

- **USB Direct Audio (Android)**: Enable Direct USB Access in player settings to bypass the default Android OpenSL mixer.
- **Exclusive Mode (Windows / macOS)**: Use WASAPI Exclusive or CoreAudio direct routing with your USB DAC.
- **Wireless Codecs**: When using Bluetooth, prioritize Sony LDAC (990 kbps) or Qualcomm aptX Lossless instead of standard SBC.

!!! tip Network Buffer Tip
Because 24-bit / 96 kHz FLAC files average 30 to 60 MB per track, set your BitChord streaming buffer between 15 and 30 seconds for uninterrupted listening on mobile networks.
!!!

---

## 12. QuickJS Module Contract

Every module in the BitChord repository conforms to the standard JavaScript CommonJS export specification:

```javascript module-contract.js
module.exports.searchTracks = function(query, limit, context) {
  // Returns Promise resolving { tracks: Array, total: Number }
};

module.exports.getTrackStreamUrl = function(id, quality, context) {
  // Returns Promise resolving { streamUrl: String, track: Object }
};
```
