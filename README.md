# ytdownload

A containerized YouTube and TikTok video/audio downloader with automatic URL detection, quality selection, audio-only extraction, and built-in size & abuse protections.

## Features

- **Automatic URL detection**: Paste or type a YouTube (`youtube.com`, `youtu.be`, Shorts, Music) or TikTok (`tiktok.com`, `vm.tiktok.com`, `vt.tiktok.com`) URL.
- **Quality selection**: Fetches available resolutions dynamically (with estimated file sizes).
- **Audio-only extraction**: Extract `MP3`, `M4A`, `Opus`, or `WAV` at `320`, `192`, or `128 kbps`.
- **Safety & size limits**:
  - `MAX_FILE_SIZE_MB=250` enforced pre-flight, mid-download, and post-download (`HTTP 413`).
  - `MAX_DURATION_SECONDS=3600` cap and live-stream rejection.
  - Strict domain allowlist, per-IP rate limiting, concurrency limit, security headers, and hardened read-only container with capped `tmpfs`.

## Run with Docker

```bash
docker compose up -d --build
```

Runs on `http://localhost:8000` (or behind Caddy at `https://ytdownload.okoloki.com`).
