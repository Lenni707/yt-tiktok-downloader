from __future__ import annotations

import os
import re
import shutil
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal
from urllib.parse import urlparse

import yt_dlp

Platform = Literal["youtube", "tiktok"]

YOUTUBE_HOSTS = {
    "youtube.com",
    "www.youtube.com",
    "m.youtube.com",
    "music.youtube.com",
    "youtu.be",
    "www.youtu.be",
}

TIKTOK_HOSTS = {
    "tiktok.com",
    "www.tiktok.com",
    "m.tiktok.com",
    "vm.tiktok.com",
    "vt.tiktok.com",
}

ALLOWED_AUDIO_FORMATS = {"mp3", "m4a", "wav", "opus"}
ALLOWED_AUDIO_QUALITIES = {"320", "192", "128"}


def get_max_file_size_mb() -> int:
    return max(1, int(os.getenv("MAX_FILE_SIZE_MB", "250")))


def get_max_file_size_bytes() -> int:
    return get_max_file_size_mb() * 1024 * 1024


def get_max_duration_seconds() -> int:
    return max(10, int(os.getenv("MAX_DURATION_SECONDS", "3600")))


def get_cookies_source_path() -> Path | None:
    raw = os.getenv("YTDLP_COOKIES_FILE", "").strip()
    if not raw:
        return None
    path = Path(raw)
    return path if path.is_file() and path.stat().st_size > 0 else None


def _prepare_temp_cookies() -> Path | None:
    """Copy read-only cookies.txt to a per-request temp file so yt-dlp works on read-only mounts."""
    src = get_cookies_source_path()
    if not src:
        return None
    fd, tmp_name = tempfile.mkstemp(prefix="yt_cookies_", suffix=".txt")
    os.close(fd)
    dst = Path(tmp_name)
    shutil.copyfile(src, dst)
    return dst


def _apply_common_ydl_opts(opts: dict[str, Any], cookie_path: Path | None) -> dict[str, Any]:
    if cookie_path:
        opts["cookiefile"] = str(cookie_path)
    proxy = os.getenv("YTDLP_PROXY", "").strip()
    if proxy:
        opts["proxy"] = proxy
    return opts


class UnsupportedURLError(ValueError):
    """Raised when the provided URL is invalid or not YouTube/TikTok."""


class FileTooLargeError(ValueError):
    """Raised when media exceeds the configured file size or duration limit."""


def detect_platform(raw_url: str) -> tuple[Platform, str]:
    """Validate URL strictly (SSRF-safe allowlist) and detect YouTube vs TikTok."""
    url = raw_url.strip()
    if not url:
        raise UnsupportedURLError("Please enter a URL.")
    if len(url) > 2048:
        raise UnsupportedURLError("URL is too long.")

    if not re.match(r"^https?://", url, re.IGNORECASE):
        url = f"https://{url}"

    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()

    if parsed.scheme not in {"http", "https"} or not host:
        raise UnsupportedURLError("Invalid URL format.")

    # Block embedded credentials and non-standard ports
    if parsed.username or parsed.password:
        raise UnsupportedURLError("URLs with embedded credentials are not allowed.")
    if parsed.port not in (None, 80, 443):
        raise UnsupportedURLError("Non-standard ports are not allowed.")

    if host in YOUTUBE_HOSTS:
        return "youtube", url
    if host in TIKTOK_HOSTS:
        return "tiktok", url

    raise UnsupportedURLError(
        "Unsupported URL. Please provide a valid YouTube or TikTok link."
    )


def _format_filesize(size_bytes: int | float | None) -> str | None:
    if not size_bytes or size_bytes <= 0:
        return None
    units = ["B", "KB", "MB", "GB"]
    size = float(size_bytes)
    for unit in units:
        if size < 1024 or unit == units[-1]:
            return f"~{size:.1f} {unit}" if unit != "B" else f"{int(size)} B"
        size /= 1024
    return None


def _extract_video_qualities(formats: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Build a deduplicated, descending list of selectable video resolutions."""
    max_bytes = get_max_file_size_bytes()
    best_by_height: dict[int, dict[str, Any]] = {}
    best_audio_size = 0

    for fmt in formats:
        vcodec = fmt.get("vcodec")
        acodec = fmt.get("acodec")
        size = fmt.get("filesize") or fmt.get("filesize_approx") or 0

        if vcodec == "none" and acodec not in (None, "none"):
            if size > best_audio_size:
                best_audio_size = size
            continue

        height = fmt.get("height")
        if not height or vcodec in (None, "none"):
            continue

        existing = best_by_height.get(height)
        has_audio = acodec not in (None, "none")
        est_size = size if has_audio else (size + best_audio_size if size else 0)
        fps = fmt.get("fps") or 0

        candidate = {
            "height": int(height),
            "fps": int(round(fps)) if fps else None,
            "filesize": est_size or None,
        }

        if existing is None:
            best_by_height[height] = candidate
        else:
            if (candidate["fps"] or 0) > (existing["fps"] or 0) or (
                candidate["filesize"] and not existing["filesize"]
            ):
                best_by_height[height] = candidate

    qualities: list[dict[str, Any]] = [
        {
            "value": "best",
            "label": "Best Available",
            "height": None,
            "filesize_label": None,
            "exceeds_limit": False,
        }
    ]

    for height in sorted(best_by_height.keys(), reverse=True):
        item = best_by_height[height]
        label = f"{height}p"
        if height >= 2160:
            label += " (4K)"
        elif height >= 1440:
            label += " (2K)"
        elif height == 1080:
            label += " (Full HD)"
        elif height == 720:
            label += " (HD)"
        if item["fps"] and item["fps"] >= 50:
            label += f" {item['fps']}fps"

        est_bytes = item["filesize"]
        qualities.append(
            {
                "value": str(height),
                "label": label,
                "height": height,
                "filesize_label": _format_filesize(est_bytes),
                "exceeds_limit": bool(est_bytes and est_bytes > max_bytes),
            }
        )

    if len(qualities) == 1:
        for h in [1080, 720, 480, 360]:
            qualities.append(
                {
                    "value": str(h),
                    "label": f"{h}p",
                    "height": h,
                    "filesize_label": None,
                    "exceeds_limit": False,
                }
            )

    return qualities


def _validate_media_limits(info: dict[str, Any]) -> None:
    """Reject active livestreams and excessively long videos."""
    if info.get("is_live"):
        raise FileTooLargeError("Live streams cannot be downloaded.")

    duration = info.get("duration")
    max_duration = get_max_duration_seconds()
    if duration and duration > max_duration:
        mins = max_duration // 60
        raise FileTooLargeError(
            f"Media is too long ({int(duration // 60)} min). Maximum allowed duration is {mins} minutes."
        )


def fetch_media_info(raw_url: str) -> dict[str, Any]:
    """Fetch metadata and available qualities without downloading the media."""
    platform, url = detect_platform(raw_url)
    cookie_path = _prepare_temp_cookies()

    ydl_opts: dict[str, Any] = _apply_common_ydl_opts(
        {
            "quiet": True,
            "no_warnings": True,
            "noplaylist": True,
            "skip_download": True,
            "socket_timeout": 20,
        },
        cookie_path,
    )

    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(url, download=False)
    finally:
        if cookie_path:
            cookie_path.unlink(missing_ok=True)

    if not info:
        raise RuntimeError("Could not extract media information.")

    if "entries" in info and info["entries"]:
        info = next((e for e in info["entries"] if e), info)

    _validate_media_limits(info)

    formats = info.get("formats") or []
    video_qualities = _extract_video_qualities(formats)

    return {
        "platform": platform,
        "url": url,
        "id": info.get("id"),
        "title": info.get("title") or "Untitled Media",
        "uploader": info.get("uploader") or info.get("channel") or info.get("creator"),
        "duration": info.get("duration"),
        "thumbnail": info.get("thumbnail"),
        "max_file_size_mb": get_max_file_size_mb(),
        "max_duration_seconds": get_max_duration_seconds(),
        "video_qualities": video_qualities,
        "audio_formats": ["mp3", "m4a", "wav", "opus"],
        "audio_qualities": [
            {"value": "320", "label": "320 kbps (High)"},
            {"value": "192", "label": "192 kbps (Standard)"},
            {"value": "128", "label": "128 kbps (Compact)"},
        ],
    }


@dataclass
class DownloadResult:
    file_path: Path
    temp_dir: Path
    filename: str
    media_type: str
    file_size_bytes: int


def _sanitize_filename(name: str, fallback: str = "download") -> str:
    cleaned = re.sub(r'[\\/*?:"<>|\r\n\t]+', "_", name).strip(" .")
    return cleaned[:140] or fallback


def download_media(
    raw_url: str,
    mode: Literal["video", "audio"] = "video",
    quality: str = "best",
    audio_format: str = "mp3",
    audio_quality: str = "192",
) -> DownloadResult:
    """Download video or extract audio with strict size and safety limits."""
    _, url = detect_platform(raw_url)

    if mode not in {"video", "audio"}:
        raise ValueError("Mode must be 'video' or 'audio'.")

    if mode == "audio":
        if audio_format not in ALLOWED_AUDIO_FORMATS:
            raise ValueError(f"Unsupported audio format: {audio_format}")
        if audio_quality not in ALLOWED_AUDIO_QUALITIES:
            raise ValueError(f"Unsupported audio quality: {audio_quality}")

    max_bytes = get_max_file_size_bytes()
    max_mb = get_max_file_size_mb()
    cookie_path = _prepare_temp_cookies()

    try:
        # Pre-flight metadata check (rejects livestreams & overly long videos before downloading)
        preflight_opts: dict[str, Any] = _apply_common_ydl_opts(
            {
                "quiet": True,
                "no_warnings": True,
                "noplaylist": True,
                "skip_download": True,
                "socket_timeout": 20,
            },
            cookie_path,
        )
        with yt_dlp.YoutubeDL(preflight_opts) as ydl:
            pre_info = ydl.extract_info(url, download=False)
        if pre_info:
            if "entries" in pre_info and pre_info["entries"]:
                pre_info = next((e for e in pre_info["entries"] if e), pre_info)
            _validate_media_limits(pre_info)

        temp_dir = Path(tempfile.mkdtemp(prefix="yt_tiktok_dl_"))
        output_template = str(temp_dir / "%(title).120B.%(ext)s")

        def _size_guard_hook(status: dict[str, Any]) -> None:
            total = status.get("total_bytes") or status.get("total_bytes_estimate") or 0
            downloaded = status.get("downloaded_bytes") or 0
            if total > max_bytes or downloaded > max_bytes:
                raise FileTooLargeError(
                    f"File exceeds the {max_mb} MB size limit. Try selecting a lower quality or Audio Only."
                )

        ydl_opts: dict[str, Any] = _apply_common_ydl_opts(
            {
                "outtmpl": output_template,
                "noplaylist": True,
                "quiet": True,
                "no_warnings": True,
                "restrictfilenames": False,
                "socket_timeout": 30,
                "max_filesize": max_bytes,
                "progress_hooks": [_size_guard_hook],
            },
            cookie_path,
        )

        if mode == "audio":
            ydl_opts["format"] = "bestaudio/best"
            ydl_opts["postprocessors"] = [
                {
                    "key": "FFmpegExtractAudio",
                    "preferredcodec": audio_format,
                    "preferredquality": audio_quality,
                }
            ]
        else:
            if quality == "best" or not quality.isdigit():
                fmt = (
                    f"bestvideo[ext=mp4][filesize<={max_bytes}]+bestaudio[ext=m4a]/"
                    f"bestvideo[filesize<={max_bytes}]+bestaudio/"
                    f"best[ext=mp4][filesize<={max_bytes}]/best[filesize<={max_bytes}]/"
                    "bestvideo[ext=mp4]+bestaudio[ext=m4a]/bestvideo+bestaudio/best"
                )
            else:
                h = int(quality)
                fmt = (
                    f"bestvideo[height<={h}][ext=mp4]+bestaudio[ext=m4a]/"
                    f"bestvideo[height<={h}]+bestaudio/"
                    f"best[height<={h}][ext=mp4]/best[height<={h}]/best"
                )
            ydl_opts["format"] = fmt
            ydl_opts["merge_output_format"] = "mp4"

        try:
            with yt_dlp.YoutubeDL(ydl_opts) as ydl:
                info = ydl.extract_info(url, download=True)

            files = [p for p in temp_dir.iterdir() if p.is_file()]
            if not files:
                raise FileTooLargeError(
                    f"No downloadable stream fits within the {max_mb} MB limit. Try a lower quality."
                )

            output_file = max(files, key=lambda p: p.stat().st_size)
            final_size = output_file.stat().st_size

            if final_size > max_bytes:
                raise FileTooLargeError(
                    f"Downloaded file ({final_size / (1024 * 1024):.1f} MB) exceeds the {max_mb} MB limit. Try a lower quality."
                )

            title = (info or {}).get("title") or output_file.stem
            ext = output_file.suffix.lstrip(".").lower() or (
                audio_format if mode == "audio" else "mp4"
            )
            safe_filename = f"{_sanitize_filename(title)}.{ext}"

            media_types = {
                "mp4": "video/mp4",
                "webm": "video/webm",
                "mkv": "video/x-matroska",
                "mp3": "audio/mpeg",
                "m4a": "audio/mp4",
                "wav": "audio/wav",
                "opus": "audio/opus",
            }

            return DownloadResult(
                file_path=output_file,
                temp_dir=temp_dir,
                filename=safe_filename,
                media_type=media_types.get(ext, "application/octet-stream"),
                file_size_bytes=final_size,
            )
        except Exception:
            shutil.rmtree(temp_dir, ignore_errors=True)
            raise
    finally:
        if cookie_path:
            cookie_path.unlink(missing_ok=True)
