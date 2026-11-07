---
icon: question
label: Help & FAQ
order: 90
---

# Help Center & Frequently Asked Questions

Find clear answers to questions regarding BitChord addon installation, token renewal, bit-perfect FLAC audio playback, DAC settings, and network troubleshooting.

[!badge text="Support Center" variant="primary"] [!badge text="Community Verified" variant="success"]

---

## 1. General Questions

### What is prodpwh's BitChord Addon Gateway?

It is an open, credential-free indexing relay designed for the [BitChord](https://github.com/kushagrasinghx/BitChord) player. It aggregates high-resolution lossless FLAC audio streams from verified digital music repositories and presents them directly to your device without requiring paid subscriptions.

### Is the gateway free to use?

Yes. The gateway is 100% free of charge. Server costs and edge bandwidth are sustained through non-intrusive advertisements and community support.

---

## 2. Installation & Setup

### How do I add this gateway to the BitChord app?

Follow these steps:

1. On the home page ([addon.palv.org](https://addon.palv.org)), authenticate with your Discord account to generate your personal 24-hour token.
2. Click **Unlock Addon URL** and complete the quick sponsor verification.
3. Copy the revealed Addon URL:
   `https://addon.palv.org/{token}/manifest.json`
4. Open the BitChord app on your device.
5. Navigate to **Settings** &rarr; **Addons / Sources** &rarr; **Add Custom Addon**.
6. Paste your Addon URL and confirm. BitChord will immediately load your high-resolution audio library.

!!! tip Mobile Shortcut
If you are using BitChord on Android or iOS, tap the **Install in BitChord** button on the home dashboard to register the manifest automatically via the `bitchord://` protocol handler.
!!!

---

## 3. Audio Quality & FLAC

### Why does the gateway only stream FLAC?

Lossy compression formats (such as MP3, AAC, and OGG) achieve smaller file sizes by discarding subtle acoustic nuances, spatial depth, and high frequencies. By streaming 100% uncompressed Free Lossless Audio Codec (`.REDACTED`), the audio reaching your headphones or speakers is an exact bit-for-bit duplicate of the studio recording.

### How do I ensure bit-perfect output to my DAC?

Operating system audio mixers often resample all audio streams to a fixed 48 kHz rate:

- **Android**: Enable **Direct USB Audio** in BitChord settings to bypass the Android mixer.
- **Windows**: Use **WASAPI Exclusive Mode** in the audio output configuration.
- **macOS**: BitChord routes through CoreAudio with integer mode matching the source DAC sample rate.

!!! info Hi-Res Sample Rates
Our engines provide both standard Red Book CD quality (16-bit / 44.1 kHz) and Studio Master quality (24-bit / 96 kHz or 192 kHz). The BitChord player displays the active bit depth and sample rate on the playback screen.
!!!

---

## 4. Tokens & Sessions

### Why do session tokens expire after 24 hours?

Time-limited sessions prevent automated scraping scripts and botnets from overloading edge servers and consuming bandwidth intended for genuine listeners. There is no listening quota or bandwidth limit during your active 24-hour window.

### How do I renew an expired token?

Visit the home page in your browser. Because your Discord authentication session is preserved in your browser, click the session refresh button to extend your token for another 24 hours. Your saved playlists and favorites in BitChord remain completely intact.

---

## 5. Troubleshooting

### A track is stuttering or buffering frequently. What can I do?

High-resolution 24-bit FLAC streams average 30 to 80 megabytes per song. If your internet connection experiences latency spikes, increase BitChord's playback buffer in **Audio Settings** to 20 or 30 seconds for continuous, gapless playback.

### Why did I receive a VPN / Proxy warning?

To mitigate distributed denial-of-service attempts and malicious botnets, connections originating from known commercial hosting datacenters and proxy providers are restricted. Please disconnect your commercial VPN and reconnect using your home broadband or mobile carrier network.

### A specific search query returns no results. Why?

Our search pipeline uses strict token disambiguation to prevent mismatched tracks or generic spoken podcasts from masquerading as songs. If a track is not available in lossless FLAC format within any configured catalog, it will not be displayed.

---

## 6. Community Support

Need additional assistance or want to report an issue?
- Explore our [API Documentation](./) for technical endpoint specifications.
- Check our [Contact Page](https://addon.palv.org/contact) for support email details and community discussion channels.
