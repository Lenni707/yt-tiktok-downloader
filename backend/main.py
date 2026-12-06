from __future__ import annotations

import asyncio
import os
import shutil
import time
from collections import defaultdict, deque
from pathlib import Path
from typing import Literal
from urllib.parse import quote

import yt_dlp
from fastapi import FastAPI, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from starlette.background import BackgroundTask

from backend.downloader import (
    FileTooLargeError,
    UnsupportedURLError,
    download_media,
    fetch_media_info,
    get_cookies_source_path,
    get_max_duration_seconds,
    get_max_file_size_mb,
)

RATE_LIMIT_INFO_PER_MIN = max(1, int(os.getenv("RATE_LIMIT_INFO_PER_MIN", "20")))
RATE_LIMIT_DOWNLOAD_PER_MIN = max(1, int(os.getenv("RATE_LIMIT_DOWNLOAD_PER_MIN", "5")))
MAX_CONCURRENT_DOWNLOADS = max(1, int(os.getenv("MAX_CONCURRENT_DOWNLOADS", "2")))
DOWNLOAD_SEMAPHORE = asyncio.Semaphore(MAX_CONCURRENT_DOWNLOADS)


class SlidingWindowRateLimiter:
    """In-memory per-IP sliding window rate limiter."""

    def __init__(self) -> None:
        self._hits: dict[str, deque[float]] = defaultdict(deque)

    def check(self, key: str, limit: int, window_seconds: int = 60) -> None:
        now = time.monotonic()
        bucket = self._hits[key]
        cutoff = now - window_seconds
        while bucket and bucket[0] <= cutoff:
            bucket.popleft()
        if len(bucket) >= limit:
            retry_after = max(1, int(window_seconds - (now - bucket[0])))
            raise HTTPException(
                status_code=429,
                detail=f"Rate limit exceeded. Please wait {retry_after}s and try again.",
                headers={"Retry-After": str(retry_after)},
            )
        bucket.append(now)

    def reset(self) -> None:
        self._hits.clear()


rate_limiter = SlidingWindowRateLimiter()


def _client_ip(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        return forwarded.split(",")[0].strip()
    real_ip = request.headers.get("x-real-ip")
    if real_ip:
        return real_ip.strip()
    return request.client.host if request.client else "unknown"


app = FastAPI(
    title="ClipGrab — YouTube & TikTok Downloader",
    version="1.1.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Content-Type"],
    expose_headers=["Content-Disposition"],
)


@app.middleware("http")
async def add_security_headers(request: Request, call_next) -> Response:
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "no-referrer")
    response.headers.setdefault(
        "Permissions-Policy", "camera=(), microphone=(), geolocation=()"
    )
    return response


class InfoRequest(BaseModel):
    url: str = Field(..., min_length=1, max_length=2048)


class DownloadRequest(BaseModel):
    url: str = Field(..., min_length=1, max_length=2048)
    mode: Literal["video", "audio"] = "video"
    quality: str = Field(default="best", max_length=16)
    audio_format: Literal["mp3", "m4a", "wav", "opus"] = "mp3"
    audio_quality: Literal["320", "192", "128"] = "192"


@app.get("/api/health")
async def health() -> dict[str, object]:
    return {
        "status": "ok",
        "yt_dlp_version": yt_dlp.version.__version__,
        "max_file_size_mb": get_max_file_size_mb(),
        "max_duration_seconds": get_max_duration_seconds(),
        "cookies_configured": get_cookies_source_path() is not None,
    }


@app.post("/api/info")
async def get_info(payload: InfoRequest, request: Request) -> dict:
    rate_limiter.check(f"info:{_client_ip(request)}", RATE_LIMIT_INFO_PER_MIN)
    try:
        return await run_in_threadpool(fetch_media_info, payload.url)
    except UnsupportedURLError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except FileTooLargeError as exc:
        raise HTTPException(status_code=413, detail=str(exc)) from exc
    except yt_dlp.utils.DownloadError as exc:
        raise HTTPException(
            status_code=422,
            detail=f"Could not fetch video info: {exc}",
        ) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=500,
            detail=f"Unexpected error while fetching info: {exc}",
        ) from exc


@app.post("/api/download")
async def download(payload: DownloadRequest, request: Request) -> FileResponse:
    rate_limiter.check(f"dl:{_client_ip(request)}", RATE_LIMIT_DOWNLOAD_PER_MIN)

    try:
        await asyncio.wait_for(DOWNLOAD_SEMAPHORE.acquire(), timeout=2.0)
    except asyncio.TimeoutError as exc:
        raise HTTPException(
            status_code=503,
            detail="Server is busy processing other downloads. Please try again shortly.",
        ) from exc

    try:
        result = await run_in_threadpool(
            download_media,
            payload.url,
            payload.mode,
            payload.quality,
            payload.audio_format,
            payload.audio_quality,
        )
    except UnsupportedURLError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except FileTooLargeError as exc:
        raise HTTPException(status_code=413, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except yt_dlp.utils.DownloadError as exc:
        raise HTTPException(
            status_code=422,
            detail=f"Download failed: {exc}",
        ) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=500,
            detail=f"Unexpected error during download: {exc}",
        ) from exc
    finally:
        DOWNLOAD_SEMAPHORE.release()

    ascii_fallback = result.filename.encode("ascii", "ignore").decode("ascii") or "download"
    encoded_name = quote(result.filename)
    headers = {
        "Content-Disposition": (
            f'attachment; filename="{ascii_fallback}"; '
            f"filename*=UTF-8''{encoded_name}"
        )
    }

    return FileResponse(
        path=result.file_path,
        media_type=result.media_type,
        headers=headers,
        background=BackgroundTask(shutil.rmtree, result.temp_dir, True),
    )


FRONTEND_DIR = Path(__file__).resolve().parent.parent / "frontend"
if FRONTEND_DIR.is_dir():
    app.mount("/", StaticFiles(directory=str(FRONTEND_DIR), html=True), name="frontend")
