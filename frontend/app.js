(() => {
  const YOUTUBE_HOSTS = new Set([
    "youtube.com",
    "www.youtube.com",
    "m.youtube.com",
    "music.youtube.com",
    "youtu.be",
    "www.youtu.be",
  ]);

  const TIKTOK_HOSTS = new Set([
    "tiktok.com",
    "www.tiktok.com",
    "m.tiktok.com",
    "vm.tiktok.com",
    "vt.tiktok.com",
  ]);

  const urlInput = document.getElementById("urlInput");
  const pasteBtn = document.getElementById("pasteBtn");
  const clearBtn = document.getElementById("clearBtn");
  const platformBadge = document.getElementById("platformBadge");
  const infoLoading = document.getElementById("infoLoading");
  const messageBox = document.getElementById("messageBox");
  const previewCard = document.getElementById("previewCard");
  const previewThumb = document.getElementById("previewThumb");
  const previewDuration = document.getElementById("previewDuration");
  const previewTitle = document.getElementById("previewTitle");
  const previewUploader = document.getElementById("previewUploader");

  const modeVideoBtn = document.getElementById("modeVideoBtn");
  const modeAudioBtn = document.getElementById("modeAudioBtn");
  const videoOptions = document.getElementById("videoOptions");
  const audioOptions = document.getElementById("audioOptions");
  const videoQualitySelect = document.getElementById("videoQualitySelect");
  const audioFormatSelect = document.getElementById("audioFormatSelect");
  const audioQualitySelect = document.getElementById("audioQualitySelect");

  const downloadBtn = document.getElementById("downloadBtn");
  const downloadBtnText = document.getElementById("downloadBtnText");
  const limitHint = document.getElementById("limitHint");

  let currentMode = "video";
  let currentPlatform = null;
  let isDownloading = false;
  let debounceTimer = null;
  let activeInfoAbort = null;
  let lastFetchedUrl = "";

  async function loadLimits() {
    try {
      const res = await fetch("/api/health");
      if (!res.ok) return;
      const data = await res.json();
      if (data.max_file_size_mb && limitHint) {
        const mins = data.max_duration_seconds ? Math.round(data.max_duration_seconds / 60) : 60;
        limitHint.textContent = `${data.max_file_size_mb} MB max · ${mins} min max`;
      }
    } catch {
      // Ignore transient health check failure
    }
  }

  function detectPlatformClient(raw) {
    const trimmed = raw.trim();
    if (!trimmed) return null;

    const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    try {
      const parsed = new URL(normalized);
      const host = parsed.hostname.toLowerCase();
      if (YOUTUBE_HOSTS.has(host)) return { platform: "youtube", url: normalized };
      if (TIKTOK_HOSTS.has(host)) return { platform: "tiktok", url: normalized };
      return { platform: "invalid", url: normalized };
    } catch {
      return { platform: "invalid", url: normalized };
    }
  }

  function updatePlatformBadge(detected) {
    platformBadge.className = "tag";
    if (!detected) {
      platformBadge.classList.add("tag-idle");
      platformBadge.textContent = "YouTube / TikTok";
      currentPlatform = null;
      return;
    }

    if (detected.platform === "youtube") {
      platformBadge.classList.add("tag-youtube");
      platformBadge.textContent = "YouTube";
      currentPlatform = "youtube";
    } else if (detected.platform === "tiktok") {
      platformBadge.classList.add("tag-tiktok");
      platformBadge.textContent = "TikTok";
      currentPlatform = "tiktok";
    } else {
      platformBadge.classList.add("tag-invalid");
      platformBadge.textContent = "Unsupported";
      currentPlatform = null;
    }
  }

  function showMessage(text, type = "error") {
    messageBox.textContent = text;
    messageBox.className = `notice notice-${type}`;
  }

  function hideMessage() {
    messageBox.className = "notice hidden";
    messageBox.textContent = "";
  }

  function formatDuration(seconds) {
    if (!seconds || Number.isNaN(seconds)) return "";
    const total = Math.floor(seconds);
    const hrs = Math.floor(total / 3600);
    const mins = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    const pad = (n) => String(n).padStart(2, "0");
    return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${mins}:${pad(secs)}`;
  }

  function resetPreview() {
    previewCard.classList.add("hidden");
    previewThumb.removeAttribute("src");
    previewTitle.textContent = "";
    previewUploader.textContent = "";
    previewDuration.classList.add("hidden");
    lastFetchedUrl = "";
  }

  function populateVideoQualities(qualities) {
    videoQualitySelect.innerHTML = "";
    for (const q of qualities) {
      const opt = document.createElement("option");
      opt.value = q.value;
      let text = q.filesize_label ? `${q.label} (${q.filesize_label})` : q.label;
      if (q.exceeds_limit) {
        text += " — over limit";
        opt.disabled = true;
      }
      opt.textContent = text;
      videoQualitySelect.appendChild(opt);
    }
  }

  async function fetchVideoInfo(url) {
    if (url === lastFetchedUrl) return;
    if (activeInfoAbort) activeInfoAbort.abort();
    activeInfoAbort = new AbortController();

    hideMessage();
    infoLoading.classList.remove("hidden");

    try {
      const res = await fetch("/api/info", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
        signal: activeInfoAbort.signal,
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.detail || `Could not inspect URL (HTTP ${res.status})`);
      }

      lastFetchedUrl = url;
      previewTitle.textContent = data.title || "Untitled";
      previewUploader.textContent = data.uploader || "";
      if (data.thumbnail) {
        previewThumb.src = data.thumbnail;
      }

      const dur = formatDuration(data.duration);
      if (dur) {
        previewDuration.textContent = dur;
        previewDuration.classList.remove("hidden");
      } else {
        previewDuration.classList.add("hidden");
      }

      if (Array.isArray(data.video_qualities) && data.video_qualities.length > 0) {
        populateVideoQualities(data.video_qualities);
      }

      previewCard.classList.remove("hidden");
    } catch (err) {
      if (err.name === "AbortError") return;
      resetPreview();
      showMessage(err.message || "Could not load video details.", "error");
    } finally {
      infoLoading.classList.add("hidden");
      updateDownloadButtonState();
    }
  }

  function updateDownloadButtonState() {
    const hasValidUrl = currentPlatform === "youtube" || currentPlatform === "tiktok";
    downloadBtn.disabled = !hasValidUrl || isDownloading;

    if (isDownloading) {
      downloadBtnText.textContent =
        currentMode === "audio" ? "Extracting audio..." : "Downloading...";
    } else if (currentMode === "audio") {
      downloadBtnText.textContent = `Extract ${audioFormatSelect.value.toUpperCase()}`;
    } else {
      downloadBtnText.textContent = "Download MP4";
    }
  }

  function setMode(mode) {
    currentMode = mode;
    const isAudio = mode === "audio";
    modeVideoBtn.classList.toggle("active", !isAudio);
    modeAudioBtn.classList.toggle("active", isAudio);
    modeVideoBtn.setAttribute("aria-selected", String(!isAudio));
    modeAudioBtn.setAttribute("aria-selected", String(isAudio));
    videoOptions.classList.toggle("hidden", isAudio);
    audioOptions.classList.toggle("hidden", !isAudio);
    updateDownloadButtonState();
  }

  function parseFilenameFromHeader(headerValue, fallback) {
    if (!headerValue) return fallback;
    const utf8Match = headerValue.match(/filename\*=UTF-8''([^;]+)/i);
    if (utf8Match && utf8Match[1]) {
      try {
        return decodeURIComponent(utf8Match[1]);
      } catch {
        // fallback below
      }
    }
    const asciiMatch = headerValue.match(/filename="([^"]+)"/i);
    return asciiMatch && asciiMatch[1] ? asciiMatch[1] : fallback;
  }

  async function handleDownload() {
    const detected = detectPlatformClient(urlInput.value);
    if (!detected || (detected.platform !== "youtube" && detected.platform !== "tiktok")) {
      showMessage("Enter a valid YouTube or TikTok URL.", "error");
      return;
    }

    isDownloading = true;
    hideMessage();
    updateDownloadButtonState();

    const payload = {
      url: detected.url,
      mode: currentMode,
      quality: videoQualitySelect.value,
      audio_format: audioFormatSelect.value,
      audio_quality: audioQualitySelect.value,
    };

    try {
      const res = await fetch("/api/download", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.detail || `Download failed (HTTP ${res.status})`);
      }

      const blob = await res.blob();
      const defaultExt = currentMode === "audio" ? audioFormatSelect.value : "mp4";
      const filename = parseFilenameFromHeader(
        res.headers.get("Content-Disposition"),
        `download.${defaultExt}`
      );

      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = blobUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);

      showMessage(`Saved ${filename}`, "success");
    } catch (err) {
      showMessage(err.message || "Download failed.", "error");
    } finally {
      isDownloading = false;
      updateDownloadButtonState();
    }
  }

  function handleUrlChange(immediate = false) {
    const val = urlInput.value.trim();
    clearBtn.classList.toggle("hidden", !val);
    hideMessage();

    const detected = detectPlatformClient(val);
    updatePlatformBadge(detected);
    updateDownloadButtonState();

    clearTimeout(debounceTimer);

    if (!detected || (detected.platform !== "youtube" && detected.platform !== "tiktok")) {
      resetPreview();
      return;
    }

    const delay = immediate ? 50 : 450;
    debounceTimer = setTimeout(() => {
      fetchVideoInfo(detected.url);
    }, delay);
  }

  urlInput.addEventListener("input", () => handleUrlChange(false));
  urlInput.addEventListener("paste", () => setTimeout(() => handleUrlChange(true), 20));

  pasteBtn.addEventListener("click", async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        urlInput.value = text.trim();
        handleUrlChange(true);
      }
    } catch {
      showMessage("Clipboard access denied — paste with Cmd/Ctrl+V.", "error");
    }
  });

  clearBtn.addEventListener("click", () => {
    urlInput.value = "";
    handleUrlChange(true);
    urlInput.focus();
  });

  modeVideoBtn.addEventListener("click", () => setMode("video"));
  modeAudioBtn.addEventListener("click", () => setMode("audio"));
  audioFormatSelect.addEventListener("change", updateDownloadButtonState);
  downloadBtn.addEventListener("click", handleDownload);

  loadLimits();
})();
