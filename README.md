# ClipGrab — YouTube & TikTok Downloader

A containerized web app for downloading **YouTube** and **TikTok** videos or extracting audio only, with automatic URL detection and selectable download quality.

## Features

- **Automatic URL Detection**: Paste or type any YouTube (`youtube.com`, `youtu.be`, Shorts, Music) or TikTok (`tiktok.com`, `vm.tiktok.com`, `vt.tiktok.com`) link — the platform is detected immediately and available qualities are loaded automatically.
- **Video Quality Selection**: Dynamically detects available resolutions (e.g. `Best Available`, `4K`, `1440p`, `1080p`, `720p`, `480p`, `360p`) with estimated file sizes when available.
- **Extract Sound Only**: One-click toggle to extract audio in `MP3`, `M4A`, `Opus`, or `WAV` at `320 kbps`, `192 kbps`, or `128 kbps`.
- **Containerized & Hardened**: Ready to run with Docker / OrbStack & Docker Compose (`yt-dlp` + `FFmpeg` + `FastAPI` + frontend bundled in a non-root, read-only container with capped `tmpfs`).
- **File Size Limits & Safety Protections**:
  - Configurable max file size (`MAX_FILE_SIZE_MB`, default `250 MB`) enforced before, during, and after download (`HTTP 413` if exceeded).
  - Max duration cap (`MAX_DURATION_SECONDS`, default `3600s`) and automatic rejection of live streams.
  - Strict YouTube/TikTok domain allowlist (SSRF protection, blocks credentials & non-standard ports).
  - Per-IP sliding-window rate limiting (`RATE_LIMIT_INFO_PER_MIN=20`, `RATE_LIMIT_DOWNLOAD_PER_MIN=5`) and concurrent download semaphore (`MAX_CONCURRENT_DOWNLOADS=2`).
  - Security headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`) + container memory/CPU/PID limits.
- **GitHub Pages Frontend**: The static UI is deployed to GitHub Pages and can connect to your locally running or self-hosted Docker backend.

## Why a Backend Is Required (GitHub Pages Note)

GitHub Pages only hosts static files (`HTML`/`CSS`/`JS`). A pure no-backend browser app **cannot** reliably download YouTube or TikTok videos directly because:

1. **CORS restrictions**: Browsers block client-side JavaScript from fetching YouTube/TikTok pages and media streams directly.
2. **Stream merging & audio extraction**: High-resolution YouTube videos (1080p+) serve video and audio as separate streams that must be merged with `FFmpeg`, and audio extraction (`MP3`/`M4A`/`WAV`) requires transcoding.
3. **Platform anti-bot & signature challenges**: Extracting valid stream URLs requires a server-side extractor like `yt-dlp`.

Because of this, the GitHub Pages site serves the **web UI**, which connects to the **Docker backend** (defaulting to `http://localhost:8000` or any self-hosted URL you enter).

## Quick Start (Docker)

```bash
docker compose up --build
```

Then open [http://localhost:8000](http://localhost:8000) in your browser.

## Local Development (Without Docker)

Requires Python 3.11+ and `ffmpeg` installed on your system:

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r backend/requirements.txt
uvicorn backend.main:app --reload --port 8000
```

Run tests:

```bash
pytest
```

## Disclaimer

For personal and authorized use only. Respect copyright laws and each platform's terms of service.
