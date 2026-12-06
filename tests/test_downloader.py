import pytest
from fastapi.testclient import TestClient

from backend.downloader import (
    FileTooLargeError,
    UnsupportedURLError,
    _extract_video_qualities,
    _sanitize_filename,
    _validate_media_limits,
    detect_platform,
)
from backend.main import app, rate_limiter


@pytest.fixture(autouse=True)
def reset_limits() -> None:
    rate_limiter.reset()


@pytest.mark.parametrize(
    "url,expected",
    [
        ("https://www.youtube.com/watch?v=dQw4w9WgXcQ", "youtube"),
        ("https://youtu.be/dQw4w9WgXcQ", "youtube"),
        ("https://youtube.com/shorts/abc123", "youtube"),
        ("music.youtube.com/watch?v=abc123", "youtube"),
        ("https://www.tiktok.com/@creator/video/1234567890", "tiktok"),
        ("https://vm.tiktok.com/ZM8xxxxxx/", "tiktok"),
        ("https://vt.tiktok.com/ZS8xxxxxx/", "tiktok"),
    ],
)
def test_detect_platform_valid(url: str, expected: str) -> None:
    platform, normalized = detect_platform(url)
    assert platform == expected
    assert normalized.startswith("https://")


@pytest.mark.parametrize(
    "bad_url",
    [
        "",
        "   ",
        "https://example.com/video",
        "https://vimeo.com/12345",
        "http://127.0.0.1:8000/api/health",
        "https://user:pass@youtube.com/watch?v=abc",
        "https://youtube.com:8443/watch?v=abc",
        "not a url",
    ],
)
def test_detect_platform_invalid(bad_url: str) -> None:
    with pytest.raises(UnsupportedURLError):
        detect_platform(bad_url)


def test_extract_video_qualities_sorts_and_flags_oversized(monkeypatch) -> None:
    monkeypatch.setenv("MAX_FILE_SIZE_MB", "15")
    formats = [
        {"vcodec": "none", "acodec": "mp4a", "filesize": 2_000_000},
        {"vcodec": "avc1", "acodec": "none", "height": 1080, "fps": 60, "filesize": 20_000_000},
        {"vcodec": "avc1", "acodec": "none", "height": 1080, "fps": 30, "filesize": 15_000_000},
        {"vcodec": "avc1", "acodec": "mp4a", "height": 720, "fps": 30, "filesize": 10_000_000},
    ]
    qualities = _extract_video_qualities(formats)
    values = [q["value"] for q in qualities]
    assert values == ["best", "1080", "720"]
    assert "60fps" in qualities[1]["label"]
    assert qualities[1]["exceeds_limit"] is True
    assert qualities[2]["exceeds_limit"] is False


def test_validate_media_limits(monkeypatch) -> None:
    monkeypatch.setenv("MAX_DURATION_SECONDS", "600")
    with pytest.raises(FileTooLargeError):
        _validate_media_limits({"is_live": True, "duration": 100})
    with pytest.raises(FileTooLargeError):
        _validate_media_limits({"is_live": False, "duration": 900})
    _validate_media_limits({"is_live": False, "duration": 300})


def test_sanitize_filename() -> None:
    assert _sanitize_filename('My / Video: "Test"?*') == "My _ Video_ _Test_"


def test_api_health_security_headers_and_validation() -> None:
    client = TestClient(app)

    res = client.get("/api/health")
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "ok"
    assert body["max_file_size_mb"] == 250
    assert res.headers["x-content-type-options"] == "nosniff"
    assert res.headers["x-frame-options"] == "DENY"

    bad_info = client.post("/api/info", json={"url": "https://example.com"})
    assert bad_info.status_code == 400

    bad_dl = client.post(
        "/api/download",
        json={"url": "https://example.com", "mode": "video", "quality": "720"},
    )
    assert bad_dl.status_code == 400
