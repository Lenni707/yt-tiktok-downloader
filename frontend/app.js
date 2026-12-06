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

  const STORAGE_KEY = "clipgrab_backend_url";

  // DOM elements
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

  const backendStatusBtn = document.getElementById("backendStatusBtn");
  const backendStatusText = document.getElementById("backendStatusText");
  const backendPanel = document.getElementById("backendPanel");
  const backendUrlInput = document.getElementById("backendUrlInput");
  const saveBackendBtn = document.getElementById("saveBackendBtn");
  const closeBackendPanel = document.getElementById("closeBackendPanel");
  const limitHint = document.getElementById("limitHint");

  // State
  let currentMode = "video";
  let currentPlatform = null;
  let backendConnected = false;
  let isDownloading = false;
  let debounceTimer = null;
  let activeInfoAbort = null;
  let lastFetchedUrl = "";

  function isStaticHosting() {
    return (
      window.location.hostname.endsWith("github.io") ||
      window.location.protocol === "file:"
    );
  }

  const DEFAULT_REMOTE_BACKEND = "https://clipgrab.158.180.37.39.sslip.io";

  function getApiBase() {
    const saved = (localStorage.getItem(STORAGE_KEY) || "").trim().replace(/\/+$/, "");
    if (saved) return saved;
    if (isStaticHosting()) return DEFAULT_REMOTE_BACKEND;
    return ""; // Same-origin when served by Docker/FastAPI
  }

  function setStatus(state, text) {
    backendStatusBtn.classList.remove("status-checking", "status-ok", "status-err");
    backendStatusBtn.classList.add(`status-${state}`);
    backendStatusText.textContent = text;
  }

  async function checkBackendHealth(openPanelOnFail = false) {
    const base = getApiBase();
    backendUrlInput.value = base || window.location.origin;
    setStatus("checking", "Checking backend...");

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3500);
      const res = await fetch(`${base}/api/health`, { signal: controller.signal });
      clearTimeout(timeout);

      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (data.status !== "ok") throw new Error("Unexpected health response");

      backendConnected = true;
      if (data.max_file_size_mb && limitHint) {
        const mins = data.max_duration_seconds ? Math.round(data.max_duration_seconds / 60) : 60;
        limitHint.textContent = `Limits: ${data.max_file_size_mb} MB max • ${mins} min max`;
      }
      setStatus("ok", "Backend Connected");
      backendPanel.classList.add("hidden");
      updateDownloadButtonState();
      return true;
    } catch {
      backendConnected = false;
      setStatus("err", "Backend Offline");
      if (openPanelOnFail) {
        backendPanel.classList.remove("hidden");
      }
      updateDownloadButtonState();
      return false;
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
    platformBadge.className = "platform-badge";
    if (!detected) {
      platformBadge.classList.add("badge-idle");
      platformBadge.textContent = "Auto-detect";
      currentPlatform = null;
      return;
    }

    if (detected.platform === "youtube") {
      platformBadge.classList.add("badge-youtube");
      platformBadge.textContent = "YouTube Detected";
      currentPlatform = "youtube";
    } else if (detected.platform === "tiktok") {
      platformBadge.classList.add("badge-tiktok");
      platformBadge.textContent = "TikTok Detected";
      currentPlatform = "tiktok";
    } else {
      platformBadge.classList.add("badge-invalid");
      platformBadge.textContent = "Unsupported URL";
      currentPlatform = null;
    }
  }

  function showMessage(text, type = "error") {
    messageBox.textContent = text;
    messageBox.className = `message-box message-${type}`;
  }

  function hideMessage() {
    messageBox.className = "message-box hidden";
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
        text += " — exceeds limit";
        opt.disabled = true;
      }
      opt.textContent = text;
      videoQualitySelect.appendChild(opt);
    }
  }

  async function fetchVideoInfo(url) {
    if (!backendConnected) {
      showMessage(
        "Backend is offline. Start the Docker container (docker compose up --build) and connect above.",
        "error"
      );
      backendPanel.classList.remove("hidden");
      return;
    }

    if (url === lastFetchedUrl) return;
    if (activeInfoAbort) activeInfoAbort.abort();
    activeInfoAbort = new AbortController();

    hideMessage();
    infoLoading.classList.remove("hidden");

    try {
      const res = await fetch(`${getApiBase()}/api/info`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
        signal: activeInfoAbort.signal,
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.detail || `Failed to inspect URL (HTTP ${res.status})`);
      }

      lastFetchedUrl = url;
      previewTitle.textContent = data.title || "Untitled Media";
      previewUploader.textContent = data.uploader ? `by ${data.uploader}` : "";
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
    downloadBtn.disabled = !hasValidUrl || !backendConnected || isDownloading;

    if (isDownloading) {
      downloadBtnText.textContent =
        currentMode === "audio" ? "Extracting Sound..." : "Downloading & Merging...";
    } else {
      downloadBtnText.textContent =
        currentMode === "audio" ? "Extract & Download Sound" : "Download Video";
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
      showMessage("Please enter a valid YouTube or TikTok URL.", "error");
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
      const res = await fetch(`${getApiBase()}/api/download`, {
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
        `clipgrab-download.${defaultExt}`
      );

      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = blobUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);

      showMessage(`Saved "${filename}"`, "success");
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

    const delay = immediate ? 50 : 500;
    debounceTimer = setTimeout(() => {
      fetchVideoInfo(detected.url);
    }, delay);
  }

  // Event Listeners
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
      showMessage("Clipboard access denied — paste directly into the box with Ctrl/Cmd+V.", "error");
    }
  });

  clearBtn.addEventListener("click", () => {
    urlInput.value = "";
    handleUrlChange(true);
    urlInput.focus();
  });

  modeVideoBtn.addEventListener("click", () => setMode("video"));
  modeAudioBtn.addEventListener("click", () => setMode("audio"));
  downloadBtn.addEventListener("click", handleDownload);

  backendStatusBtn.addEventListener("click", () => {
    backendPanel.classList.toggle("hidden");
  });

  closeBackendPanel.addEventListener("click", () => {
    backendPanel.classList.add("hidden");
  });

  saveBackendBtn.addEventListener("click", async () => {
    const val = backendUrlInput.value.trim().replace(/\/+$/, "");
    if (val) {
      localStorage.setItem(STORAGE_KEY, val);
    } else {
      localStorage.removeItem(STORAGE_KEY);
    }
    const ok = await checkBackendHealth(true);
    if (ok && urlInput.value.trim()) {
      handleUrlChange(true);
    }
  });

  // Initial check
  checkBackendHealth(isStaticHosting());
})();
