import { api } from "/scripts/api.js";
import { app } from "/scripts/app.js";

const LEVELS = [
  { bit: 1, label: "PG" },
  { bit: 2, label: "PG-13" },
  { bit: 4, label: "R" },
  { bit: 8, label: "X" },
  { bit: 16, label: "XXX" },
];
const BASE_MODELS = ["Illustrious", "Pony", "NoobAI", "SDXL 1.0", "SD 1.5", "SD 3.5", "Flux.1 D", "Other"];
const CATEGORIES = ["Character", "Style", "Concept", "Clothing", "Background", "Tool", "Poses", "Action"];
const MODEL_SORTS = ["Highest Rated", "Most Downloaded", "Newest"];
const PHOTO_SORTS = ["Most Reactions", "Most Comments", "Most Collected", "Newest", "Oldest"];
const PERIODS = ["AllTime", "Year", "Month", "Week", "Day"];
const KINDS = [
  { id: "checkpoints", label: "Checkpoint" },
  { id: "unet", label: "UNet" },
  { id: "loras", label: "LoRA" },
];
const LOCAL_PAGE_SIZE = 120;
const ASSET_PAGE_SIZE = 120;
const PREFS_KEY = "node-gallery-prefs-v1";

// Download failure classification labels + actionable advice (clean-room parity).
const DOWNLOAD_ERROR_LABEL = {
  early_access: "Early access", auth: "API key / permission", not_found: "File not found",
  rate_limited: "Rate limited", civitai: "Civitai error", network: "Network", disk: "Disk",
  cancelled: "Cancelled", unknown: "Error",
};
const DOWNLOAD_ERROR_ADVICE = {
  early_access: "Unlock this model on Civitai (Buzz), then retry.",
  auth: "Check your Civitai API key in Settings, or the model may require a logged-in account.",
  not_found: "The file may have moved or been removed on Civitai.",
  rate_limited: "Civitai is throttling requests. Wait a moment and retry.",
  civitai: "Civitai had a server problem. Retry in a moment.",
  network: "Check your connection and retry.",
  disk: "Free up disk space or pick a different download folder, then retry.",
};

const apps = new WeakMap();

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function svg(path) {
  const holder = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  holder.setAttribute("viewBox", "0 0 20 20");
  holder.setAttribute("fill", "none");
  holder.setAttribute("stroke", "currentColor");
  holder.setAttribute("stroke-width", "1.7");
  holder.innerHTML = path;
  return holder;
}

function button(label, onClick, className = "") {
  const btn = el("button", `ng-button ${className}`.trim(), label);
  btn.type = "button";
  btn.addEventListener("click", onClick);
  return btn;
}

function iconButton(label, title, onClick) {
  const btn = el("button", "ng-icon-button", label);
  btn.type = "button";
  btn.title = title;
  btn.addEventListener("click", onClick);
  return btn;
}

function stripHtml(html) {
  if (!html) return "";
  const div = document.createElement("div");
  div.innerHTML = String(html);
  return (div.textContent || "").trim();
}

function num(value) {
  const n = Number(value || 0);
  if (!Number.isFinite(n) || n <= 0) return "";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

function sizeLabel(kb) {
  const n = Number(kb || 0);
  if (!n) return "";
  return n >= 1024 ? `${(n / 1024).toFixed(1)} MB` : `${Math.round(n)} KB`;
}

function fileLabel(name) {
  return String(name || "").replaceAll("\\", "/").split("/").pop() || "";
}

function baseName(value) {
  return String(value || "").replaceAll("\\", "/").split("/").pop().toLowerCase();
}

function normalizeName(value) {
  return baseName(value).replace(/\.(safetensors|ckpt|pt|bin|pth)$/i, "").replace(/[_\-\s]+/g, " ").trim().toLowerCase();
}

function clampLevels(levels) {
  const set = new Set((Array.isArray(levels) ? levels : []).map(Number).filter((bit) => LEVELS.some((level) => level.bit === bit)));
  // Never allow an empty selection: with nothing checked the Photos grid
  // (and its empty-state) would hide every rated photo. Fall back to PG.
  if (!set.size) return [1];
  return LEVELS.filter((level) => set.has(level.bit)).map((level) => level.bit);
}

function levelMask(levels) {
  return (Array.isArray(levels) ? levels : []).reduce((mask, bit) => mask | Number(bit || 0), 0);
}

function photoThumb(photo, width = 450) {
  const original = String(photo?.url || "");
  if (/\.gif(?:$|[?#])/i.test(original)) return original;
  const url = String(photo?.thumbnail?.url || original);
  if (!url) return "";
  return `${url}${url.includes("?") ? "&" : "?"}width=${width}`;
}

// Civitai.red mirror for direct opening (user preference); API stays civitai.com.
function civitaiRed(url) {
  return String(url || "").replace(/civitai\.com/gi, "civitai.red");
}
function civitaiModelUrl(id, versionId) {
  const base = `https://civitai.red/models/${id}`;
  return versionId ? `${base}?modelVersionId=${versionId}` : base;
}
// Actual file download source (exact file.downloadUrl rewritten to
// civitai.red; fallback civitai.red/api/download/models/<versionId>).
function fileDownloadUrl(file, version, model) {
  const direct = String(file?.downloadUrl || file?.url || "").trim();
  if (direct.startsWith("http")) return civitaiRed(direct);
  const versionId = version?.id ?? file?.modelVersionId ?? model?.id;
  return versionId ? `https://civitai.red/api/download/models/${versionId}` : "";
}

function modelImage(model, width = 450) {
  const versions = Array.isArray(model?.modelVersions) ? model.modelVersions : [];
  for (const version of versions) {
    for (const image of version?.images || []) {
      if (image?.url && !/video/i.test(String(image.type || ""))) {
        return `${image.url}${image.url.includes("?") ? "&" : "?"}width=${width}`;
      }
    }
  }
  return "";
}

function modelTypeIsLora(model) {
  const type = String(model?.type || "").toUpperCase();
  return type.includes("LORA") || type === "LOCON" || type === "DORA";
}

function versionOf(model, index = 0) {
  const versions = Array.isArray(model?.modelVersions) ? model.modelVersions : [];
  return versions[Math.max(0, Math.min(index, versions.length - 1))] || {};
}

function primaryFile(version, index = 0) {
  const files = Array.isArray(version?.files) ? version.files : [];
  if (!files.length) return {};
  const primary = files.find((file) => file?.primary);
  if (index === 0 && primary) return primary;
  return files[Math.max(0, Math.min(index, files.length - 1))] || {};
}

function loadPrefs() {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY) || "{}");
    return saved && typeof saved === "object" ? saved : {};
  } catch {
    return {};
  }
}

function savePrefs(prefs) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* ignore */
  }
}

class GalleryApp {
  constructor(node) {
    this.node = node;
    this.prefs = loadPrefs();
    this.settings = null;
    this.view = this.prefs.view || "discover";
    this.kind = KINDS.some((item) => item.id === this.prefs.kind) ? this.prefs.kind : "loras";
    this.query = this.prefs.query || "";
    this.sort = this.prefs.sort || (this.view === "videos" || this.view === "photos" ? PHOTO_SORTS[0] : MODEL_SORTS[0]);
    if ((this.view === "photos" || this.view === "videos") && !PHOTO_SORTS.includes(this.sort)) this.sort = PHOTO_SORTS[0];
    if (this.view !== "photos" && this.view !== "videos" && !MODEL_SORTS.includes(this.sort)) this.sort = MODEL_SORTS[0];
    this.period = this.prefs.period || "AllTime";
    // Fresh installs default to PG only so the Photos tab is never empty
    // and new users start on safe content. PG-13 and up are one click away.
    this.levels = clampLevels(this.prefs.levels || [1]);
    this.hideInstalled = Boolean(this.prefs.hideInstalled);
    this.hideEarlyAccess = Boolean(this.prefs.hideEarlyAccess);
    this.hideVideos = Boolean(this.prefs.hideVideos);
    this.assetKind = this.prefs.assetKind || "";
    this.assetFolder = this.prefs.assetFolder || "";
    this.assets = []; this.assetFolders = []; this.assetKinds = {}; this.assetRoot = ""; this.assetViewer = false; this.assetExpandedFolders = {}; this.assetLoading = false;
    this.photoMedia = this.prefs.photoMedia || ""; // "" | "video" | "image"
    this.photoBlur = this.prefs.photoBlur === undefined ? true : Boolean(this.prefs.photoBlur);
    this.photoGroupVideos = Boolean(this.prefs.photoGroupVideos);
    this.baseModel = this.prefs.baseModel || "";
    this.category = this.prefs.category || "";
    this.tag = this.prefs.tag || "";
    this.localBase = this.prefs.localBase || "";
    this.localTag = this.prefs.localTag || "";
    this.localFolder = this.prefs.localFolder || "";
    // Folder selection is remembered per asset kind: a LoRA folder (e.g.
    // "characters/...") must not stick when switching to Checkpoints, where
    // it would filter the whole grid out.
    this.localFolders = (this.prefs.localFolders && typeof this.prefs.localFolders === "object") ? { ...this.prefs.localFolders } : {};
    if (typeof this.prefs.localFolder === "string" && this.prefs.localFolder && !this.localFolders[this.kind]) {
      this.localFolders[this.kind] = this.prefs.localFolder;
    }
    this.expandedFolders = (this.prefs.expandedFolders && typeof this.prefs.expandedFolders === "object") ? { ...this.prefs.expandedFolders } : {};
    this.favoriteFolder = this.prefs.favoriteFolder || "";
    this.downloadSubfolder = this.prefs.downloadSubfolder || ""; // subfolder under the model root
    this.downloadRoot = ""; // per-kind root override (blank = ComfyUI default)
    this.dlType = ""; // download path editor: root kind override ("" = auto from model)
    this.dlBase = this.prefs.dlBase || ""; // base-model dir segment
    this.dlCategory = this.prefs.dlCategory || ""; // category dir segment
    this.dlFile = ""; // filename override ("" = Civitai file name)
    this.dlAbs = ""; // absolute folder override ("" = under the model root)
    this.dlPathOpen = true; // path editor expanded
    this.mutedCreators = Array.isArray(this.prefs.mutedCreators) ? this.prefs.mutedCreators : [];
    this.revealed = new Set();
    this.photoBase = "";
    this.discoverItems = [];
    this.discoverCursor = "";
    this.discoverLoading = false;
    this.discoverQueued = false;
    this.discoverError = "";
    this.photoItems = [];
    this.photoCursor = "";
    this.photoLoading = false;
    this.photoQueued = false;
    this.photoError = "";
    this.photoResourceDetails = {};
    this.photoResourceLoadingId = "";
    this.savePromptFor = null;
    this.localItems = { loras: null, checkpoints: null, unet: null };
    this.localLimit = LOCAL_PAGE_SIZE;
    this.assetLimit = ASSET_PAGE_SIZE;
    this.localLoadingKinds = new Set();
    this.localAllRequested = false;
    this.favoriteStore = { folders: [], items: [] };
    this.favoriteLoading = false;
    this.downloadItems = [];
    this.downloadTimer = 0;
    this.downloadsLoading = false;
    this.downloadRefreshQueued = false;
    this.completedDownloads = new Set();
    this.downloadBaselineReady = false;
    this.selected = { model: null, local: null, photo: null, favorite: null, asset: null };
    this.versionIndex = 0;
    this.fileIndex = 0;
    this.timer = 0;
    this.toastTimer = 0;
    this.build();
    this.bind();
  }

  // ---------------------------------------------------------------- shell

  build() {
    this.root = el("div", "ng-overlay");
    this.root.hidden = true;
    this.root.setAttribute("role", "dialog");
    this.root.setAttribute("aria-modal", "true");
    this.root.setAttribute("aria-label", "ModelVault");

    const shell = el("div", "ng-app");
    const topbar = el("header", "ng-topbar");
    const brand = el("div", "ng-brand");
    brand.append(svg('<rect x="2.5" y="2.5" width="15" height="15" rx="4"/><path d="M6.5 8h7M6.5 11.5h7M6.5 15h7" stroke-width="2.4" stroke-linecap="round"/>'), el("span", "", "ModelVault"));

    this.tabs = el("nav", "ng-tabs");
    this.tabButtons = {};
    for (const [id, label, icon] of [
      ["discover", "Discover", '<circle cx="10" cy="10" r="7"/><path d="m13 7-2 4-4 2 2-4z"/>'],
      ["photos", "Photos", '<path d="M2 5h16v12H2zM5 2h10v3H5z"/><path d="m5 13 3-3 2 2 2-2 3 3"/>'],
      ["videos", "Videos", '<path d="M7 4l13 8-13 8z"/>'],
      ["local", "Local", '<path d="M2 5h16v13H2zM2 5l3-3h5l2 3"/>'],
      ["favorites", "Favorites", '<path d="m10 2 2.4 5 5.6.8-4 3.9.9 5.5-4.9-2.6-4.9 2.6.9-5.5-4-3.9L7.6 7z"/>'],
      ["assets", "Assets", '<path d="M3 5h5l2 2h7v11H3zM3 9h14"/>'],
      ["downloads", "Downloads", '<path d="M10 2v11m-4-4 4 4 4-4M3 15v3h14v-3"/>'],
    ]) {
      const btn = el("button", "ng-tab");
      btn.type = "button";
      btn.append(svg(icon), el("span", "", label));
      btn.addEventListener("click", () => this.setView(id));
      this.tabButtons[id] = btn;
      this.tabs.appendChild(btn);
    }

    const spacer = el("div", "ng-spacer");
    this.settingsButton = iconButton("⚙", "Gallery settings", () => this.setView("settings"));
    const close = iconButton("×", "Close", () => this.close());
    topbar.append(brand, this.tabs, spacer, this.settingsButton, close);

    const content = el("main", "ng-content");
    this.sidebar = el("aside", "ng-sidebar");
    const browse = el("section", "ng-browse");

    this.toolbar = el("div", "ng-toolbar");
    this.kindTabs = el("div", "ng-kind-tabs");
    this.kindButtons = {};
    for (const kind of KINDS) {
      const btn = el("button", "ng-kind", kind.label);
      btn.type = "button";
      btn.addEventListener("click", () => this.setKind(kind.id));
      this.kindButtons[kind.id] = btn;
      this.kindTabs.appendChild(btn);
    }

    this.search = el("input", "ng-search");
    this.search.type = "search";
    this.search.placeholder = "Search";
    this.search.addEventListener("input", () => {
      this.query = this.search.value;
      this.persist();
      window.clearTimeout(this.timer);
      this.timer = window.setTimeout(() => {
        if (this.view === "discover") this.loadDiscover(true);
        else this.renderResults();
      }, 350);
    });
    this.search.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      if (this.view === "discover") this.loadDiscover(true);
      else this.renderResults();
    });

    this.sortSelect = el("select", "ng-select ng-small-select");
    for (const name of MODEL_SORTS) this.sortSelect.appendChild(new Option(name, name));
    this.sortSelect.addEventListener("change", () => {
      this.sort = this.sortSelect.value;
      const forced = this.ensureVideoSort();
      if (!forced) this.persist();
      this.render();
      if (this.view === "photos" || this.view === "videos") this.loadPhotos(true);
      else if (this.view === "discover") this.loadDiscover(true);
    });

    this.periodSelect = el("select", "ng-select ng-small-select");
    for (const name of PERIODS) this.periodSelect.appendChild(new Option(name, name));
    this.periodSelect.addEventListener("change", () => {
      this.period = this.periodSelect.value;
      this.persist();
      if (this.view === "photos" || this.view === "videos") this.loadPhotos(true);
    });

    this.refreshButton = iconButton("↻", "Refresh", () => this.refresh(true));
    this.statusEl = el("div", "ng-status", "");
    this.toolbar.append(this.kindTabs, this.search, this.sortSelect, this.periodSelect, this.refreshButton, this.statusEl);

    this.chips = el("div", "ng-chips");
    this.results = el("div", "ng-results");
    browse.append(this.toolbar, this.chips, this.results);
    this.detail = el("aside", "ng-detail");
    content.append(this.sidebar, browse, this.detail);
    shell.append(topbar, content);
    this.root.appendChild(shell);

    this.toast = el("div", "ng-toast", "");
    this.root.appendChild(this.toast);
  }

  bind() {
    this.onKey = (event) => {
      if (event.key === "Escape") { this.close(); return; }
      // Arrow-key card navigation (fork parity)
      if (event.target && /input|textarea|select/i.test(event.target.tagName || "")) return;
      if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
      const cards = [...this.results.querySelectorAll(".ng-card, .ng-photo-card")];
      if (!cards.length) return;
      event.preventDefault();
      const current = cards.indexOf(document.activeElement);
      const step = event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 1;
      const next = current < 0 ? 0 : Math.max(0, Math.min(cards.length - 1, current + step));
      const card = cards[next];
      card.focus();
      card.scrollIntoView({ block: "nearest", inline: "nearest" });
      card.click();
    };
    this.root.addEventListener("mousedown", (event) => {
      if (event.target === this.root) this.close();
    });
  }

  open() {
    document.body.appendChild(this.root);
    this.root.hidden = false;
    document.addEventListener("keydown", this.onKey, true);
    // Infinite scroll: auto-load next page when reaching the bottom.
    this.results.addEventListener("scroll", () => this.maybeAutoLoad());
    this.ensureSettings().then(() => {
      this.render();
      this.loadView(true);
      this.ensureAllLocal().catch(() => {});
    }).catch(() => {
      this.render();
      this.loadView(true);
      this.ensureAllLocal().catch(() => {});
    });
  }

  close() {
    window.clearTimeout(this.downloadTimer);
    document.removeEventListener("keydown", this.onKey, true);
    this.root.remove();
    this.root.hidden = true;
  }

  persist() {
    savePrefs({
      view: this.view,
      kind: this.kind,
      query: this.query,
      sort: this.sort,
      period: this.period,
      levels: this.levels,
      hideInstalled: this.hideInstalled,
      hideEarlyAccess: this.hideEarlyAccess,
      hideVideos: this.hideVideos,
      photoMedia: this.photoMedia,
      photoBlur: this.photoBlur,
      photoGroupVideos: this.photoGroupVideos,
      baseModel: this.baseModel,
      category: this.category,
      tag: this.tag,
      localBase: this.localBase,
      localTag: this.localTag,
      localFolder: this.localFolder,
      localFolders: this.localFolders || {},
      expandedFolders: this.expandedFolders,
      favoriteFolder: this.favoriteFolder,
      downloadSubfolder: this.downloadSubfolder,
      dlBase: this.dlBase,
      dlCategory: this.dlCategory,
      mutedCreators: this.mutedCreators,
    });
  }

  setStatus(text, isError = false) {
    this.statusEl.textContent = text || "";
    this.statusEl.style.color = isError ? "#ff9e9e" : "";
    window.clearTimeout(this.toastTimer);
    if (isError && text) {
      this.toast.textContent = text;
      this.toast.classList.add("visible");
      this.toastTimer = window.setTimeout(() => this.toast.classList.remove("visible"), 4200);
    }
  }

  // ---------------------------------------------------------------- navigation

  setView(view) {
    if (!["discover", "photos", "videos", "local", "favorites", "assets", "downloads", "settings"].includes(view)) return;
    // Per-view retained selection (fork parity)
    if (!this.viewSelected) this.viewSelected = {};
    // Per-view search text: switching tabs restores that tab's query instead
    // of leaking e.g. a Discover query into Photos (empty-grid confusion).
    if (!this.viewQueries) this.viewQueries = {};
    if (view !== this.view) {
      this.viewQueries[this.view] = this.query;
      this.viewSelected[this.view] = { ...this.selected };
      this.view = view;
      this.selected = { ...this.selected, ...(this.viewSelected[view] || {}) };
      this.query = this.viewQueries[view] || "";
    }
    if (view === "photos" && !PHOTO_SORTS.includes(this.sort)) this.sort = PHOTO_SORTS[0];
    if (view === "videos") {
      // The Videos tab is Photos locked to video-only: remember what the
      // Photos tab had so leaving restores it.
      if (this.view !== "videos" && this._prevPhotoMedia === undefined) this._prevPhotoMedia = this.photoMedia;
      this.lockVideosTab();
    } else if (this.view === "videos" && this._prevPhotoMedia !== undefined) {
      this.photoMedia = this._prevPhotoMedia;
      delete this._prevPhotoMedia;
    }
    if (view === "discover" && !MODEL_SORTS.includes(this.sort)) this.sort = MODEL_SORTS[0];
    // Fresh view-level status so e.g. Assets counts never leak into Downloads.
    if (view === "downloads") {
      const counts = this.downloadCounts();
      this.setStatus(`${counts.active} active · ${counts.finished} finished · ${this.downloadItems.length} total`);
    } else if (view === "assets") {
      this.setStatus(this.assets.length ? `${this.assets.length} assets` : "Searching local files…");
    }
    this.persist();
    this.render();
    this.loadView(true);
  }

  setKind(kind) {
    if (!KINDS.some((item) => item.id === kind)) return;
    // Remember each kind's folder separately; restore the target kind's own
    // selection (or All) instead of dragging another kind's folder along.
    this.localFolders = this.localFolders || {};
    this.localFolders[this.kind] = this.localFolder || "";
    this.kind = kind;
    const saved = this.localFolders[kind];
    this.localFolder = typeof saved === "string" ? saved : "";
    this.versionIndex = 0;
    this.fileIndex = 0;
    this.selected.model = null;
    this.selected.local = null;
    this.persist();
    this.render();
    this.loadView(true);
  }

  setLocalFolder(path) {
    this.localFolder = path || "";
    this.localFolders = this.localFolders || {};
    this.localFolders[this.kind] = this.localFolder;
    this.persist();
    this.render();
  }

  videoSortRequired() {
    // Civitai only honors types=video with Newest sorts; any other sort
    // silently returns photos, so video-only browsing must use Newest.
    return (this.view === "photos" || this.view === "videos") && this.photoMedia === "video" && this.sort !== "Newest";
  }

  ensureVideoSort() {
    if (!this.videoSortRequired()) return false;
    this.sort = "Newest";
    if (this.sortSelect) this.sortSelect.value = "Newest";
    this.persist();
    return true;
  }

  lockVideosTab() {
    if (this.view !== "videos") return;
    if (this._prevPhotoMedia === undefined) this._prevPhotoMedia = this.photoMedia;
    this.photoMedia = "video";
    if (!PHOTO_SORTS.includes(this.sort)) this.sort = PHOTO_SORTS[0];
    this.ensureVideoSort();
  }

  refresh(force = false) {
    this.loadView(force);
  }

  loadView(force) {
    if (this.view === "discover") {
      this.ensureLocalData();
      if (force || !this.discoverItems.length) this.loadDiscover(true);
      else this.renderResults();
    } else if (this.view === "photos" || this.view === "videos") {
      if (this.view === "videos") this.lockVideosTab();
      if (force || !this.photoItems.length) this.loadPhotos(true);
      else this.renderResults();
    } else if (this.view === "local") {
      this.ensureLocalData(force);
    } else if (this.view === "favorites") {
      this.loadFavorites(force);
    } else if (this.view === "assets") {
      this.loadAssets(force);
    } else if (this.view === "downloads") {
      this.loadDownloads();
    } else if (this.view === "settings") {
      this.loadSettings();
    }
  }

  // ---------------------------------------------------------------- rendering

  render() {
    for (const [id, btn] of Object.entries(this.tabButtons)) {
      btn.classList.toggle("active", id === this.view);
    }
    this.settingsButton.classList.toggle("active", this.view === "settings");
    const showKinds = this.view === "discover" || this.view === "local" || this.view === "favorites";
    this.kindTabs.hidden = !showKinds;
    for (const [id, btn] of Object.entries(this.kindButtons)) {
      btn.classList.toggle("active", id === this.kind);
    }
    this.search.hidden = this.view === "downloads" || this.view === "settings";
    this.sortSelect.hidden = this.view !== "discover" && this.view !== "photos" && this.view !== "videos";
    // The period also filters Discover searches, so keep its selector visible
    // there too. It used to be Photos-only, which left Discover silently stuck
    // on a persisted narrow period (e.g. Day ends Checkpoint/UNet at ~42).
    this.periodSelect.hidden = this.view !== "photos" && this.view !== "discover" && this.view !== "videos";
    this.refreshButton.hidden = this.view === "settings";
    if (this.search.value !== this.query && document.activeElement !== this.search) this.search.value = this.query;
    this.search.placeholder = this.view === "discover"
      ? "Search Civitai models"
      : this.view === "local"
        ? "Filter installed models"
        : this.view === "favorites"
          ? "Search favorites"
          : this.view === "assets"
            ? "Search output assets"
            : this.view === "videos"
              ? "Search Civitai videos"
              : "Search Civitai photos";
    if (this.sort !== this.sortSelect.value) this.sortSelect.value = this.sort;
    if (this.period !== this.periodSelect.value) this.periodSelect.value = this.period;
    this.updateSortOptions();
    this.renderSidebar();
    this.renderChips();
    this.renderResults();
    this.renderDetail();
  }

  updateSortOptions() {
    const applicable = this.view === "photos" || this.view === "discover" || this.view === "videos";
    const options = this.view === "discover" ? MODEL_SORTS : PHOTO_SORTS;
    if (applicable && !options.includes(this.sort)) this.sort = options[0];
    const signature = options.join("|");
    if (this.sortSelect.dataset.options !== signature) {
      this.sortSelect.replaceChildren();
      for (const name of options) this.sortSelect.appendChild(new Option(name, name));
      this.sortSelect.dataset.options = signature;
    }
    if (applicable) this.sortSelect.value = this.sort;
  }

  renderSidebar() {
    this.sidebar.replaceChildren();
    const addGroup = (title, content, extra) => {
      const group = el("section", "ng-filter-group");
      const head = el("div", "ng-filter-head");
      head.append(el("h3", "", title));
      if (extra) head.appendChild(extra);
      group.append(head, content);
      this.sidebar.appendChild(group);
    };
    const reset = button("Reset", () => this.resetFilters(), "ng-link");
    const title = el("div", "ng-filter-title");
    title.append(el("span", "", "Filters"), reset);
    this.sidebar.appendChild(title);

    if (this.view === "discover") {
      addGroup("Base model", this.buildSelect([["", "All base models"], ...this.baseModelOptions().map((name) => [name, name])], this.baseModel, (value) => {
        this.baseModel = value;
        this.persist();
        this.loadDiscover(true);
      }));
      addGroup("Category", this.buildSelect([["", "All categories"], ...CATEGORIES.map((name) => [name, name])], this.category, (value) => {
        this.category = value;
        this.persist();
        this.loadDiscover(true);
      }));
      const tag = el("input", "ng-input");
      tag.placeholder = "Tag, e.g. character";
      tag.value = this.tag;
      tag.addEventListener("change", () => {
        this.tag = tag.value.trim();
        this.persist();
        this.loadDiscover(true);
      });
      addGroup("Search tag", tag);
      addGroup("Content levels", this.buildLevels());
      const options = el("div", "ng-filter-options");
      options.append(
        this.buildCheckbox("Hide early access", this.hideEarlyAccess, (checked) => {
          this.hideEarlyAccess = checked;
          this.persist();
          this.renderResults();
        }),
        this.buildCheckbox("Hide installed", this.hideInstalled, (checked) => {
          this.hideInstalled = checked;
          this.persist();
          this.renderResults();
        }),
      );
      addGroup("Result options", options);
    } else if (this.view === "photos" || this.view === "videos") {
      const videosOnly = this.view === "videos";
      addGroup("Content levels", this.buildLevels());
      addGroup("Base model", this.buildSelect([["", "All base models"], ...this.photoBaseOptions().map((name) => [name, name])], this.photoBase, (value) => {
        this.photoBase = value;
        this.renderResults();
      }));
      const options = el("div", "ng-filter-options");
      options.append(
        this.buildCheckbox("Blur NSFW", this.photoBlur, (checked) => {
          this.photoBlur = checked;
          this.persist();
          this.renderResults();
        }),
      );
      if (!videosOnly) {
        options.append(
          this.buildCheckbox("Group videos separately", this.photoGroupVideos, (checked) => {
            this.photoGroupVideos = checked;
            this.persist();
            this.renderResults();
          }),
          this.buildCheckbox("Hide videos", this.hideVideos, (checked) => {
            this.hideVideos = checked;
            this.persist();
            this.renderResults();
          }),
        );
      }
      if (!videosOnly) {
        options.appendChild(this.buildSelect([["", "All media"], ["video", "Videos only"], ["image", "Photos only"]], this.photoMedia, (value) => {
          this.photoMedia = value;
          // "Hide videos" + "Videos only" can never show anything.
          if (value === "video" && this.hideVideos) this.hideVideos = false;
          this.ensureVideoSort();
          this.persist();
          this.render();
          if (this.view === "photos") this.loadPhotos(true); else this.renderResults();
        }));
        addGroup("Media", options);
      } else {
        addGroup("Options", options);
      }
      const muted = el("div", "ng-muted-list");
      if (!this.mutedCreators.length) {
        muted.appendChild(el("div", "ng-note", "No muted creators."));
      } else {
        for (const name of this.mutedCreators) {
          const row = el("div", "ng-muted-row");
          row.append(el("span", "", name), button("Unmute", () => {
            this.mutedCreators = this.mutedCreators.filter((item) => item !== name);
            this.persist();
            this.render();
          }, "ng-mini"));
          muted.appendChild(row);
        }
      }
      addGroup("Muted creators", muted);
    } else if (this.view === "local") {
      addGroup("Folder", this.buildFolderTree());
      addGroup("Base model", this.buildSelect([["", "All base models"], ...this.localBaseOptions().map((name) => [name, name])], this.localBase, (value) => {
        this.localBase = value;
        this.persist();
        this.renderResults();
      }));
      addGroup("Tag", this.buildSelect([["", "All tags"], ...this.localTagOptions().map((name) => [name, name])], this.localTag, (value) => {
        this.localTag = value;
        this.persist();
        this.renderResults();
      }));
    } else if (this.view === "favorites") {
      addGroup("Folders", this.buildFavoriteFolders(), button("+ Folder", () => this.createFavoriteFolder(), "ng-link"));
    } else if (this.view === "assets") {
      const kind = this.assetKind || "";
      const kinds = this.assetKinds || {};
      const kindOpts = el("div", "ng-filter-options");
      for (const [k, label] of [["", "All"], ["image", `Images (${kinds.image || 0})`], ["video", `Videos (${kinds.video || 0})`], ["3d", `3D (${kinds["3d"] || 0})`]]) {
        kindOpts.appendChild(this.buildCheckbox(label, kind === k, (checked) => { if (checked) { this.assetKind = k; this.persist(); this.loadAssets(true); } }));
      }
      addGroup("Type", kindOpts);
      addGroup("Folders", this.buildAssetFolderTree());
      addGroup("Output folder", el("div", "ng-note", this.assetRoot || "ComfyUI output"));
      const favAssets = (this.favoriteStore.items || []).filter((f) => f.asset_kind === "asset");
      addGroup("Favorites", el("div", "ng-note", `${favAssets.length} favorited assets`));
    } else if (this.view === "downloads") {
      const active = this.downloadItems.filter((job) => ["queued", "downloading"].includes(job.status)).length;
      addGroup("Queue", el("div", "ng-note", `${active} active · ${this.downloadItems.length - active} finished`));
      addGroup("History", el("div", "ng-note", "Stored locally by ModelVault."));
    } else {
      addGroup("Settings", el("div", "ng-note", "Civitai key and download folders are stored in your ComfyUI user folder."));
    }
  }

  renderChips() {
    this.chips.replaceChildren();
    const add = (text, onRemove) => {
      const chip = el("span", "ng-chip", text);
      if (onRemove) {
        const x = el("button", "ng-chip-x", "×");
        x.type = "button";
        x.addEventListener("click", onRemove);
        chip.appendChild(x);
      }
      this.chips.appendChild(chip);
    };
    if (this.view === "discover") {
      if (this.baseModel) add(`Base: ${this.baseModel}`, () => { this.baseModel = ""; this.persist(); this.render(); this.loadDiscover(true); });
      if (this.category) add(`Category: ${this.category}`, () => { this.category = ""; this.persist(); this.render(); this.loadDiscover(true); });
      if (this.tag) add(`Tag: ${this.tag}`, () => { this.tag = ""; this.persist(); this.render(); this.loadDiscover(true); });
      if (this.hideInstalled) add("Hiding installed", () => { this.hideInstalled = false; this.persist(); this.render(); });
      if (this.hideEarlyAccess) add("Hiding early access", () => { this.hideEarlyAccess = false; this.persist(); this.render(); });
    } else if (this.view === "photos" || this.view === "videos") {
      if (this.photoBase) add(`Base: ${this.photoBase}`, () => { this.photoBase = ""; this.render(); });
      if (this.hideVideos) add("Hiding videos", () => { this.hideVideos = false; this.persist(); this.render(); });
    } else if (this.view === "local") {
      if (this.localFolder) add(`Folder: ${this.localFolder}`, () => this.setLocalFolder(""));
      if (this.localBase) add(`Base: ${this.localBase}`, () => { this.localBase = ""; this.persist(); this.render(); });
      if (this.localTag) add(`Tag: ${this.localTag}`, () => { this.localTag = ""; this.persist(); this.render(); });
    } else if (this.view === "favorites") {
      const name = this.favoriteFolderName();
      if (name) add(`Folder: ${name}`, () => { this.favoriteFolder = ""; this.persist(); this.render(); });
    }
    this.chips.hidden = !this.chips.childElementCount;
  }

  maybeAutoLoad() {
    const el = this.results;
    if (!el) return;
    if (el.scrollTop + el.clientHeight < el.scrollHeight - 240) return;
    if (this.view === "photos" || this.view === "videos") {
      if (this.photoCursor && !this.photoLoading) this.loadPhotos(false);
    } else if (this.view === "discover") {
      if (this.discoverCursor && !this.discoverLoading) this.loadDiscover(false);
    } else if (this.view === "local") {
      if (this.localLimit < this.filteredLocalItems().length) {
        this.localLimit += LOCAL_PAGE_SIZE;
        this.renderResults();
      }
    } else if (this.view === "assets") {
      if (this.assetLimit < this.assets.length) {
        this.assetLimit += ASSET_PAGE_SIZE;
        this.renderResults();
      }
    }
  }

  renderResults() {
    const savedScroll = this.results.scrollTop; // preserve scroll on background refresh
    if (this._assetVideoIO) this._assetVideoIO.disconnect(); // drop orphaned offscreen video observations
    this.results.replaceChildren();
    if (this.view === "discover") this.renderModelGrid();
    else if (this.view === "photos" || this.view === "videos") this.renderPhotoGrid();
    else if (this.view === "local") this.renderLocalGrid();
    else if (this.view === "favorites") this.renderFavoriteGrid();
    else if (this.view === "assets") this.renderAssetGrid();
    else if (this.view === "downloads") this.renderDownloads();
    else this.renderSettings();
    // restore scroll position after re-render
    window.requestAnimationFrame(() => { this.results.scrollTop = savedScroll; });
  }

  renderDetail(preserveScroll = true) {
    // Preserve the side panel scroll position across re-renders so making
    // changes never jumps the panel (it stays exactly where it was).
    const scroller = this.detail.querySelector(".ng-detail-scroll");
    const savedTop = preserveScroll && scroller ? scroller.scrollTop : 0;
    this.renderDetailInner();
    if (preserveScroll) {
      const next = this.detail.querySelector(".ng-detail-scroll");
      if (next) next.scrollTop = savedTop;
    }
  }

  renderDetailInner() {
    this.detail.replaceChildren();
    if (this.view === "downloads" || this.view === "settings") {
      this.detail.appendChild(this.emptyDetail("Nothing selected"));
      return;
    }
    if (this.view === "photos" || this.view === "videos") {
      if (this.selected.photo) this.detail.appendChild(this.renderPhotoDetail(this.selected.photo));
      else this.detail.appendChild(this.emptyDetail(this.view === "videos" ? "Select a video" : "Select a photo"));
      return;
    }
    if (this.view === "assets") {
      if (this.selected.asset) this.detail.appendChild(this.renderAssetDetail(this.selected.asset));
      else this.detail.appendChild(this.emptyDetail("Select an asset"));
      return;
    }
    if (this.view === "favorites") {
      if (this.selected.favorite) this.detail.appendChild(this.renderFavoriteDetail(this.selected.favorite));
      else this.detail.appendChild(this.emptyDetail("Select a favorite"));
      return;
    }
    if (this.view === "local") {
      if (this.selected.local) this.detail.appendChild(this.renderLocalDetail(this.selected.local));
      else this.detail.appendChild(this.emptyDetail("Select an installed model"));
      return;
    }
    if (this.selected.model) this.detail.appendChild(this.renderModelDetail(this.selected.model));
    else this.detail.appendChild(this.emptyDetail("Select a Civitai model"));
  }

  emptyDetail(message) {
    const wrap = el("div", "ng-empty-detail");
    wrap.append(el("div", "ng-empty-icon", "◇"), el("p", "", message));
    return wrap;
  }

  // ---------------------------------------------------------------- small builders

  buildSelect(options, value, onChange) {
    const select = el("select", "ng-select");
    for (const [optionValue, label] of options) {
      const option = new Option(label, optionValue);
      select.appendChild(option);
    }
    select.value = value || "";
    select.addEventListener("change", () => onChange(select.value));
    return select;
  }

  buildCheckbox(label, checked, onChange) {
    const wrapper = el("label", "ng-check");
    const input = el("input");
    input.type = "checkbox";
    input.checked = Boolean(checked);
    input.addEventListener("change", () => onChange(input.checked));
    wrapper.append(input, el("span", "", label));
    return wrapper;
  }

  buildLevels() {
    const wrap = el("div", "ng-filter-options");
    for (const level of LEVELS) {
      wrap.appendChild(this.buildCheckbox(level.label, this.levels.includes(level.bit), (checked) => {
        const set = new Set(this.levels);
        if (checked) set.add(level.bit);
        else set.delete(level.bit);
        this.levels = clampLevels([...set]);
        this.persist();
        if (this.view === "discover") this.renderResults();
        else this.loadPhotos(true);
      }));
    }
    return wrap;
  }

  buildFolderTree() {
    const items = this.currentLocalItems();
    const folders = new Map();
    for (const item of items) {
      const parts = String(item.folder || "").split("/").filter(Boolean);
      for (let index = 0; index < parts.length; index += 1) {
        const path = parts.slice(0, index + 1).join("/");
        folders.set(path, (folders.get(path) || 0) + 1);
      }
    }
    const wrap = el("div", "ng-folder-tree");
    const all = button(`All (${items.length})`, () => this.setLocalFolder(""), this.localFolder ? "ng-folder" : "ng-folder active");
    wrap.appendChild(all);
    if (folders.size) {
      const root = button(`Root (${items.filter((item) => !item.folder).length})`, () => this.setLocalFolder("/"), this.localFolder === "/" ? "ng-folder active" : "ng-folder");
      wrap.appendChild(root);
    }
    // Collapsible hierarchical folder tree (fork parity): default collapsed,
    // expand/collapse carets, children shown only under expanded ancestors.
    const children = new Map();
    for (const path of folders.keys()) {
      const slash = path.lastIndexOf("/");
      const parent = slash >= 0 ? path.slice(0, slash) : "";
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(path);
    }
    for (const list of children.values()) list.sort((a, b) => a.localeCompare(b));
    const expanded = this.expandedFolders || {};
    const renderNode = (path, depth) => {
      const kids = children.get(path) || [];
      const hasChildren = kids.length > 0;
      const isExpanded = expanded[path] === true;
      const row = el("div", "ng-folder-row");
      row.style.paddingLeft = `${8 + depth * 12}px`;
      const caret = el("button", `ng-folder-caret${hasChildren ? "" : " leaf"}`, hasChildren ? (isExpanded ? "▾" : "▸") : "");
      caret.type = "button";
      caret.title = isExpanded ? "Collapse" : "Expand";
      caret.tabIndex = hasChildren ? 0 : -1;
      caret.addEventListener("click", (event) => {
        event.stopPropagation();
        if (!hasChildren) return;
        this.expandedFolders[path] = !isExpanded;
        this.persist();
        this.renderSidebar();
      });
      const label = el("button", `ng-folder${this.localFolder === path ? " active" : ""}`, path.split("/").pop());
      label.type = "button";
      label.title = path;
      label.addEventListener("click", () => {
        // auto-expand selected folder so its children are visible
        if (hasChildren) this.expandedFolders[path] = true;
        this.setLocalFolder(path);
      });
      row.append(caret, label);
      wrap.appendChild(row);
      if (hasChildren && isExpanded) for (const child of kids) renderNode(child, depth + 1);
    };
    for (const top of children.get("") || []) renderNode(top, 0);
    return wrap;
  }

  buildFavoriteFolders() {
    const wrap = el("div", "ng-folder-tree");
    const items = this.favoriteStore.items || [];
    const add = (id, label) => {
      const row = button(label, () => {
        this.favoriteFolder = id;
        this.persist();
        this.render();
      }, this.favoriteFolder === id ? "ng-folder active" : "ng-folder");
      wrap.appendChild(row);
    };
    add("", `All (${items.length})`);
    add("__unfiled", `Unfiled (${items.filter((item) => !item.folder_id).length})`);
    for (const folder of this.favoriteStore.folders || []) {
      add(folder.id, `${folder.name} (${items.filter((item) => item.folder_id === folder.id).length})`);
    }
    if (this.favoriteFolder && !["", "__unfiled"].includes(this.favoriteFolder) && !(this.favoriteStore.folders || []).some((folder) => folder.id === this.favoriteFolder)) {
      this.favoriteFolder = "";
    }
    if (!["", "__unfiled"].includes(this.favoriteFolder)) {
      const actions = el("div", "ng-folder-actions");
      actions.append(
        button("Rename", () => this.renameFavoriteFolder(), "ng-mini"),
        button("Delete", () => this.deleteFavoriteFolder(), "ng-mini"),
      );
      wrap.appendChild(actions);
    }
    return wrap;
  }

  // ---------------------------------------------------------------- option lists

  baseModelOptions() {
    const names = new Set([...BASE_MODELS, this.baseModel]);
    for (const model of this.discoverItems) {
      for (const version of model.modelVersions || []) {
        const name = String(version.baseModel || "").trim();
        if (name) names.add(name);
      }
    }
    return [...names].filter(Boolean).sort((a, b) => a.localeCompare(b));
  }

  photoBaseOptions() {
    const names = new Set([this.photoBase]);
    for (const photo of this.photoItems) {
      const name = String(photo.baseModel || "").trim();
      if (name) names.add(name);
    }
    return [...names].filter(Boolean).sort((a, b) => a.localeCompare(b));
  }

  localBaseOptions() {
    const names = new Set([this.localBase]);
    for (const item of this.currentLocalItems()) {
      const name = String(item.base_model || "").trim();
      if (name) names.add(name);
    }
    return [...names].filter(Boolean).sort((a, b) => a.localeCompare(b));
  }

  localTagOptions() {
    const names = new Set([this.localTag]);
    for (const item of this.currentLocalItems()) {
      for (const tag of item.tags || []) {
        if (tag) names.add(String(tag));
      }
    }
    return [...names].filter(Boolean).sort((a, b) => a.localeCompare(b));
  }

  // ---------------------------------------------------------------- data loading

  async ensureSettings() {
    if (this.settings) return this.settings;
    return this.loadSettings();
  }

  async loadSettings() {
    try {
      const data = await getJson("/illustrious/gallery/settings");
      this.settings = data;
      // Fresh installs default to PG only so Photos is safe and non-empty;
      // explicit user picks (persisted prefs) are never overridden here.
      if (!this.prefs.levels) this.levels = [1];
      return data;
    } catch (error) {
      this.setStatus(`Could not load settings: ${error.message || error}`, true);
      return null;
    }
  }

  async ensureLocalData(force = false) {
    if (force || !this.localItems[this.kind]) await this.loadLocalKind(this.kind, force);
    else this.renderResults();
    this.ensureAllLocal().catch(() => {});
  }

  async ensureAllLocal(force = false) {
    if (this.localAllRequested && !force) return;
    this.localAllRequested = true;
    await Promise.all(["loras", "checkpoints", "unet"].map((kind) => this.loadLocalKind(kind, force)));
  }

  async loadLocal(force = false) {
    return this.loadLocalKind(this.kind, force);
  }

  async loadLocalKind(kind, force = false) {
    if (!["loras", "checkpoints", "unet"].includes(kind)) return;
    if (this.localLoadingKinds.has(kind)) return;
    if (!force && this.localItems[kind]) return;
    if (force) this.localLimit = LOCAL_PAGE_SIZE;
    this.localLoadingKinds.add(kind);
    // Only touch the status line when the user is actually looking at the
    // local library: background warms otherwise overwrite other tabs'
    // statuses (e.g. Assets showing a stale "N installed").
    const current = kind === this.kind && this.view === "local";
    if (current) this.setStatus("Loading installed models…");
    try {
      const data = await getJson(`/illustrious/gallery/local?kind=${encodeURIComponent(kind)}`);
      this.localItems[kind] = Array.isArray(data.items) ? data.items : [];
      if (current) this.setStatus(`${this.localItems[kind].length} installed`);
      if (current) this.renderSidebar();
      this.renderResults();
    } catch (error) {
      if (current) this.setStatus(`Could not load local models: ${error.message || error}`, true);
    } finally {
      this.localLoadingKinds.delete(kind);
    }
  }

  async loadDiscover(reset = true) {
    if (this.discoverLoading) {
      this.discoverQueued = true;
      return;
    }
    if (!reset && !this.discoverCursor) return;
    this.discoverLoading = true;
    this.discoverError = "";
    if (reset) {
      this.discoverItems = [];
      this.discoverCursor = "";
      this.selected.model = null;
    }
    this.setStatus("Searching Civitai…");
    this.renderResults();
    const params = new URLSearchParams({
      kind: this.kind,
      query: this.query.trim(),
      sort: this.sort,
      period: this.period,
      limit: "40",
    });
    if (this.baseModel) params.set("baseModels", this.baseModel);
    if (this.category) params.set("category", this.category);
    if (this.tag) params.set("tag", this.tag);
    if (!reset && this.discoverCursor) params.set("cursor", this.discoverCursor);
    try {
      const data = await getJson(`/illustrious/gallery/search?${params.toString()}`);
      const seen = new Set(this.discoverItems.map((item) => String(item.id)));
      for (const model of data.items || []) {
        if (!seen.has(String(model.id))) {
          seen.add(String(model.id));
          this.discoverItems.push(model);
        }
      }
      this.discoverCursor = data?.metadata?.nextCursor || "";
      const periodSuffix = this.period && this.period !== "AllTime" ? ` · ${this.period}` : "";
      this.setStatus(`${this.discoverItems.length} models${periodSuffix}${this.discoverCursor ? " · more available" : ""}`);
    } catch (error) {
      this.discoverError = String(error?.message || error);
      this.setStatus(`Civitai search failed: ${this.discoverError}`, true);
    } finally {
      this.discoverLoading = false;
      this.renderSidebar();
      this.renderResults();
      if (this.discoverQueued) {
        this.discoverQueued = false;
        this.loadDiscover(true);
      }
    }
  }

  async loadPhotos(reset = true, _depth = 0) {
    if (this.photoLoading) {
      this.photoQueue = true;
      return;
    }
    this.ensureVideoSort();
    if (!reset && !this.photoCursor) return;
    this.photoLoading = true;
    this.photoError = "";
    if (reset) {
      this.photoItems = [];
      this.photoCursor = "";
      this.selected.photo = null;
    }
    this.setStatus("Loading Civitai photos…");
    this.renderResults();
    const params = new URLSearchParams({
      // Videos are ~1 in 40 even with types=video (Civitai ignores the
      // filter), so pull bigger pages to cut round trips.
      limit: this.photoMedia === "video" ? "100" : "40",
      sort: this.sort,
      period: this.period,
      browsingLevel: String(levelMask(this.levels) || 3),
      nsfw: this.settings?.allow_nsfw ? "true" : "false",
    });
    // pull a specific media type only (Civitai `types` filter)
    if (this.photoMedia) params.set("types", this.photoMedia);
    if (!reset && this.photoCursor) params.set("cursor", this.photoCursor);
    try {
      const data = await getJson(`/illustrious/gallery/images?${params.toString()}`);
      const seen = new Set(this.photoItems.map((item) => String(item.id)));
      for (const photo of data.items || []) {
        if (seen.has(String(photo.id))) continue;
        seen.add(String(photo.id));
        // Videos-only: don't hoard the photos Civitai mixes in — keep the
        // list videos-only so counts stay honest and memory stays flat.
        if (this.photoMedia === "video" && String(photo.type || "image").toLowerCase() !== "video") continue;
        this.photoItems.push(photo);
      }
      this.photoCursor = data?.metadata?.nextCursor || "";
      const unit = (this.view === "videos" || this.photoMedia === "video") ? "videos" : "photos";
      this.setStatus(`${this.photoItems.length} ${unit}${this.photoCursor ? " · more available" : ""}`);
    } catch (error) {
      this.photoError = String(error?.message || error);
      this.setStatus(`Photo search failed: ${this.photoError}`, true);
    } finally {
      this.photoLoading = false;
      this.renderSidebar();
      this.renderResults();
      if (this.photoQueued) {
        this.photoQueued = false;
        this.loadPhotos(true);
      }
    }
    // "Videos only" pages are mostly photos server-side, so keep pulling
    // until the visible grid has something to show (or pages run out).
    if (this.photoMedia && this.visiblePhotos().length < 24 && this.photoCursor && _depth < 4 && !this.photoLoading) {
      return this.loadPhotos(false, _depth + 1);
    }
  }

  async loadFavorites(force = false) {
    if (this.favoriteLoading) return;
    this.favoriteLoading = true;
    this.setStatus("Loading favorites…");
    try {
      const data = await getJson("/illustrious/gallery/favorites");
      this.favoriteStore = { folders: data.folders || [], items: data.items || [] };
      this.setStatus(`${this.favoriteStore.items.length} favorites`);
      this.render();
    } catch (error) {
      this.setStatus(`Could not load favorites: ${error.message || error}`, true);
    } finally {
      this.favoriteLoading = false;
    }
  }

  async loadDownloads() {
    if (this.downloadsLoading) {
      this.downloadRefreshQueued = true;
      return;
    }
    this.downloadsLoading = true;
    window.clearTimeout(this.downloadTimer);
    try {
      const data = await getJson("/illustrious/gallery/downloads");
      this.downloadItems = Array.isArray(data.items) ? data.items : [];
      const completed = this.downloadItems.filter((job) => job.status === "completed" && job.id);
      if (!this.downloadBaselineReady) {
        for (const job of completed) this.completedDownloads.add(job.id);
        this.downloadBaselineReady = true;
      } else {
        for (const job of completed) {
          if (this.completedDownloads.has(job.id)) continue;
          this.completedDownloads.add(job.id);
          this.loadLocalKind(job.kind || this.kind, true).catch(() => {});
        }
      }
      this.renderResults();
      if (this.view === "downloads") this.renderDetail();
      this.renderSidebar();
      if (this.view === "downloads") {
        const counts = this.downloadCounts();
        this.setStatus(`${counts.active} active · ${counts.finished} finished · ${this.downloadItems.length} total`);
      }
      const active = this.downloadItems.some((job) => ["queued", "downloading"].includes(job.status));
      if (active && this.view === "downloads" && this.root.isConnected) {
        this.downloadTimer = window.setTimeout(() => this.loadDownloads(), 2500);
      }
    } catch (error) {
      this.setStatus(`Could not load downloads: ${error.message || error}`, true);
    } finally {
      this.downloadsLoading = false;
      if (this.downloadRefreshQueued) {
        this.downloadRefreshQueued = false;
        this.loadDownloads();
      }
    }
  }

  // ---------------------------------------------------------------- grids

  renderModelGrid() {
    const items = this.discoverItems.filter((model) => {
      if (this.hideInstalled && this.modelInstalled(model)) return false;
      if (this.hideEarlyAccess && (model.modelVersions || []).some((version) => version.availability === "EarlyAccess")) return false;
      if (model.nsfw && !this.levels.some((bit) => bit >= 4)) return false;
      return true;
    });
    if (this.discoverLoading && !items.length) {
      this.results.appendChild(this.skeletonGrid());
      return;
    }
    if (!items.length) {
      this.results.appendChild(this.emptyState(this.discoverError || "No models matched these filters."));
      return;
    }
    const grid = el("div", "ng-grid");
    for (const model of items) grid.appendChild(this.buildModelCard(model));
    this.results.appendChild(grid);
    if (this.discoverCursor) this.results.appendChild(this.moreButton(() => this.loadDiscover(false)));
  }

  renderLocalGrid() {
    const items = this.filteredLocalItems();
    if (this.localSelectMode === undefined) { this.localSelectMode = false; this.localSelected = new Set(); }
    const bar = el("div", "ng-bulk-bar");
    const toggle = button(this.localSelectMode ? "Cancel select" : "Select", () => {
      this.localSelectMode = !this.localSelectMode;
      this.localSelected = new Set();
      this.renderResults();
    }, "ng-mini");
    bar.appendChild(toggle);
    if (this.localSelectMode) {
      const names = [...this.localSelected];
      bar.appendChild(el("span", "ng-note", `${names.length} selected`));
      const clear = button("Clear", () => { this.localSelected = new Set(); this.renderResults(); }, "ng-mini");
      bar.appendChild(clear);
      const dest = el("input", "ng-input ng-mini-input");
      dest.type = "text"; dest.placeholder = "destination folder";
      dest.value = this._bulkDest || "";
      dest.addEventListener("input", () => { this._bulkDest = dest.value; });
      bar.appendChild(dest);
      const move = button("Move selected", async () => {
        if (!names.length) { this.setStatus("Select models first", true); return; }
        try {
          const data = await postJson("/illustrious/gallery/local/bulk-move", { kind: this.kind, names, dest_folder: this._bulkDest || "" });
          this.localSelected = new Set();
          await this.loadLocal(true);
          const failed = (data.failed || []).length;
          this.setStatus(`Moved ${(data.moved || []).length}${failed ? `, ${failed} failed` : ""}`, failed > 0);
        } catch (error) { this.setStatus(String(error?.message || error), true); }
      }, "ng-mini");
      const del = button("Delete selected", async () => {
        if (!names.length) { this.setStatus("Select models first", true); return; }
        if (!window.confirm(`Delete ${names.length} local model(s)? This removes the files and sidecars from disk.`)) return;
        try {
          const data = await postJson("/illustrious/gallery/local/bulk-delete", { kind: this.kind, names });
          this.localSelected = new Set();
          await this.loadLocal(true);
          const failed = (data.failed || []).length;
          this.setStatus(`Deleted ${(data.removed || []).length} file(s)${failed ? `, ${failed} failed` : ""}`, failed > 0);
        } catch (error) { this.setStatus(String(error?.message || error), true); }
      }, "ng-mini ng-danger-text");
      bar.append(move, del);
    }
    this.results.appendChild(bar);
    if (!items.length) {
      this.results.appendChild(this.emptyState("No installed models matched these filters."));
      return;
    }
    const grid = el("div", "ng-grid");
    for (const item of items.slice(0, this.localLimit)) grid.appendChild(this.buildLocalCard(item));
    this.results.appendChild(grid);
    if (items.length > this.localLimit) {
      this.results.appendChild(this.moreButton(() => {
        this.localLimit += LOCAL_PAGE_SIZE;
        this.renderResults();
      }, `Show more (${this.localLimit} of ${items.length})`));
    }
  }

  renderFavoriteGrid() {
    const items = this.filteredFavorites();
    if (!items.length) {
      this.results.appendChild(this.emptyState("No favorites here yet. Star a model in Discover or Local."));
      return;
    }
    const grid = el("div", "ng-grid");
    for (const item of items) grid.appendChild(this.buildFavoriteCard(item));
    this.results.appendChild(grid);
  }

  renderPhotoGrid() {
    const items = this.visiblePhotos();
    if (this.photoLoading && !items.length) {
      this.results.appendChild(this.skeletonGrid());
      return;
    }
    if (!items.length) {
      this.results.appendChild(this.emptyState(this.photoError || "No photos matched these filters."));
      return;
    }
    if (this.photoGroupVideos) {
      const videos = items.filter((photo) => String(photo.type || "").toLowerCase() === "video");
      const images = items.filter((photo) => String(photo.type || "").toLowerCase() !== "video");
      const renderGroup = (list, title, className) => {
        if (!list.length) return;
        this.results.appendChild(el("h3", "ng-dl-group", title));
        const grid = el("div", `ng-photo-grid ${className}`);
        for (const photo of list) grid.appendChild(this.buildPhotoCard(photo));
        this.results.appendChild(grid);
      };
      // Videos at the top of the list when grouping (fork parity choice).
      renderGroup(videos, `Videos (${videos.length})`, "ng-photo-videos");
      renderGroup(images, `Photos (${images.length})`, "ng-photo-images");
    } else {
      const grid = el("div", "ng-photo-grid");
      for (const photo of items) grid.appendChild(this.buildPhotoCard(photo));
      this.results.appendChild(grid);
    }
    if (this.photoCursor) this.results.appendChild(this.moreButton(() => this.loadPhotos(false)));
  }

  downloadCounts() {
    const active = this.downloadItems.filter((job) => ["queued", "downloading"].includes(job.status)).length;
    return { active, finished: this.downloadItems.length - active };
  }

  renderDownloads() {
    const jobs = [...this.downloadItems].sort((a, b) => Number(b.created_at || 0) - Number(a.created_at || 0));
    const active = jobs.filter((job) => ["queued", "downloading"].includes(job.status));
    const history = jobs.filter((job) => !["queued", "downloading"].includes(job.status));
    const bar = el("div", "ng-download-bar");
    bar.append(
      el("span", "ng-note", `${active.length} active · ${history.length} finished · ${jobs.length} total`),
      button("Cancel all", () => this.postDownloadAction({ action: "cancel_all" }), "ng-button"),
      button("Clear finished", () => this.postDownloadAction({ action: "clear_finished" }), "ng-button"),
    );
    if (jobs.length) this.results.appendChild(bar);
    if (!jobs.length) {
      this.results.appendChild(this.emptyState("No downloads yet. Queue a model from Discover."));
      return;
    }
    if (active.length) {
      this.results.appendChild(el("h3", "ng-dl-group", `In progress (${active.length})`));
      const list = el("div", "ng-download-list");
      for (const job of active) list.appendChild(this.buildDownloadRow(job));
      this.results.appendChild(list);
    }
    if (history.length) {
      this.results.appendChild(el("h3", "ng-dl-group", `History (${history.length})`));
      const list = el("div", "ng-download-list");
      for (const job of history) list.appendChild(this.buildDownloadRow(job));
      this.results.appendChild(list);
    }
  }

  renderSettings() {
    const data = this.settings || {};
    const form = el("div", "ng-settings");
    form.append(el("h2", "", "Gallery settings"), el("p", "ng-note", "The Civitai key is only used for this package. Download folders are registered with ComfyUI."));

    const keyLabel = el("label", "ng-field-label", "Civitai API key");
    const key = el("input", "ng-input");
    key.type = "password";
    key.placeholder = data.api_key_set ? "Saved key — leave blank to keep it" : "Optional; needed for restricted downloads";
    const clearLabel = el("label", "ng-check");
    const clear = el("input");
    clear.type = "checkbox";
    clearLabel.append(clear, el("span", "", "Clear saved key"));
    const nsfwLabel = el("label", "ng-check");
    const nsfw = el("input");
    nsfw.type = "checkbox";
    nsfw.checked = Boolean(data.allow_nsfw);
    nsfwLabel.append(nsfw, el("span", "", "Allow NSFW results"));

    const fields = el("div", "ng-settings-fields");
    for (const [kind, label] of [["loras", "LoRA folder"], ["checkpoints", "Checkpoint folder"], ["unet", "UNet / diffusion folder"]]) {
      const input = el("input", "ng-input");
      input.value = data.download_dirs?.[kind] || "";
      input.placeholder = data.roots?.[kind] || "ComfyUI default";
      fields.append(el("label", "ng-field-label", label), input);
      fields.lastChild.__kind = kind;
      input.dataset.kind = kind;
    }

    const status = el("div", "ng-note", "");
    const save = button("Save settings", async () => {
      status.textContent = "Saving…";
      try {
        const payload = {
          allow_nsfw: nsfw.checked,
          clear_api_key: clear.checked,
          download_dirs: {},
        };
        if (key.value.trim()) payload.civitai_api_key = key.value.trim();
        for (const input of fields.querySelectorAll("input[data-kind]")) {
          payload.download_dirs[input.dataset.kind] = input.value.trim();
        }
        const result = await postJson("/illustrious/gallery/settings", payload);
        this.settings = result;
        key.value = "";
        clear.checked = false;
        status.textContent = "Settings saved";
        this.persist();
        this.render();
      } catch (error) {
        status.textContent = String(error?.message || error);
      }
    }, "ng-primary");

    form.append(keyLabel, key, clearLabel, nsfwLabel, el("h3", "", "Download locations"), fields, save, status);
    this.results.appendChild(form);
  }

  // ---------------------------------------------------------------- cards

  buildModelCard(model) {
    const version = versionOf(model, 0);
    const file = primaryFile(version, 0);
    const image = modelImage(model);
    const installed = this.modelInstalled(model);
    const favorite = this.favoriteForModel(model);
    const card = el("article", "ng-card");
    if (this.selected.model && String(this.selected.model.id) === String(model.id)) card.classList.add("selected");
    card.tabIndex = 0;
    const art = el("div", "ng-card-art");
    if (image) {
      const img = el("img");
      img.loading = "lazy";
      img.alt = "";
      img.src = image;
      img.addEventListener("error", () => img.remove());
      art.appendChild(img);
    } else {
      art.appendChild(el("div", "ng-card-placeholder", (model.name || "?").slice(0, 1).toUpperCase()));
    }
    art.appendChild(el("span", "ng-badge", version.baseModel || model.type || "Model"));
    if (installed) art.appendChild(el("span", "ng-installed", "Installed"));
    if (this.modelIsEarlyAccess(model)) art.appendChild(el("span", "ng-lock", "🔒 Early access"));
    const star = el("button", "ng-star", favorite ? "★" : "☆");
    star.type = "button";
    star.title = favorite ? "Remove favorite" : "Add favorite";
    star.addEventListener("click", (event) => {
      event.stopPropagation();
      this.toggleFavorite(this.favoriteItemForModel(model), Boolean(favorite));
    });
    art.appendChild(star);
    const body = el("div", "ng-card-body");
    body.append(el("div", "ng-card-title", model.name || "Untitled"));
    const creator = model.creator?.username ? `@${model.creator.username}` : "Civitai";
    body.appendChild(el("div", "ng-card-creator", creator));
    const stats = el("div", "ng-card-stats");
    if (model.stats?.downloadCount) stats.appendChild(el("span", "ng-stat", `⬇ ${num(model.stats.downloadCount)}`));
    if (model.stats?.thumbsUpCount) stats.appendChild(el("span", "ng-stat", `♥ ${num(model.stats.thumbsUpCount)}`));
    if (file.sizeKB) stats.appendChild(el("span", "ng-stat", sizeLabel(file.sizeKB)));
    body.appendChild(stats);
    card.append(art, body);
    const select = () => {
      this.selected.model = model;
      this.selected.favorite = null;
      this.selected.local = null;
      this.versionIndex = 0;
      this.fileIndex = 0;
      this.renderResults();
      this.renderDetail();
    };
    card.addEventListener("click", select);
    card.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        select();
      }
    });
    return card;
  }

  buildLocalCard(item) {
    const card = el("article", "ng-card");
    if (this.selected.local?.name === item.name) card.classList.add("selected");
    card.tabIndex = 0;
    const art = el("div", "ng-card-art");
    if (item.preview_url) {
      const img = el("img");
      img.loading = "lazy";
      img.alt = "";
      img.src = item.preview_url;
      img.addEventListener("error", () => img.replaceWith(el("div", "ng-card-placeholder", (item.label || "?").slice(0, 1).toUpperCase())));
      art.appendChild(img);
    } else {
      art.appendChild(el("div", "ng-card-placeholder", (item.label || "?").slice(0, 1).toUpperCase()));
    }
    art.appendChild(el("span", "ng-installed", "Installed"));
    if (this.localSelectMode) {
      const check = el("input", "ng-select-box");
      check.type = "checkbox";
      check.checked = this.localSelected?.has(item.name);
      check.title = "Select for bulk move / delete";
      check.addEventListener("click", (event) => event.stopPropagation());
      check.addEventListener("change", () => {
        if (!this.localSelected) this.localSelected = new Set();
        if (check.checked) this.localSelected.add(item.name);
        else this.localSelected.delete(item.name);
        this.renderResults();
      });
      art.appendChild(check);
      if (this.localSelected?.has(item.name)) card.classList.add("selected");
    }
    const favorite = this.favoriteForLocal(item);
    const star = el("button", "ng-star", favorite ? "★" : "☆");
    star.type = "button";
    star.title = favorite ? "Remove favorite" : "Add favorite";
    star.addEventListener("click", (event) => {
      event.stopPropagation();
      this.toggleFavorite(this.favoriteItemForLocal(item), Boolean(favorite));
    });
    art.appendChild(star);
    const body = el("div", "ng-card-body");
    body.append(el("div", "ng-card-title", item.model_name || item.label));
    body.appendChild(el("div", "ng-card-creator", item.folder || "model root"));
    const stats = el("div", "ng-card-stats");
    if (item.base_model) stats.appendChild(el("span", "ng-stat", item.base_model));
    if (item.size) stats.appendChild(el("span", "ng-stat", sizeLabel(item.size / 1024)));
    body.appendChild(stats);
    card.append(art, body);
    const select = () => {
      this.selected.local = item;
      this.selected.model = null;
      this.selected.favorite = null;
      this.versionIndex = 0;
      this.fileIndex = 0;
      this.renderResults();
      this.renderDetail();
    };
    card.addEventListener("click", select);
    card.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        select();
      }
    });
    return card;
  }

  buildFavoriteCard(item) {
    const card = el("article", "ng-card");
    if (this.selected.favorite?.key === item.key) card.classList.add("selected");
    card.tabIndex = 0;
    const art = el("div", "ng-card-art");
    // Local favorites may have been starred before a preview existed (or the
    // stored snapshot lacks one). Fall back to the current local entry — the
    // same source the detail pane renders.
    const localAsset = item.source === "local" ? this.favoriteLocalAsset(item) : null;
    // NOTE: stored favorites may carry an empty model skeleton ({id: null,
    // modelVersions: []}) that modelImage() resolves to "". Prefer real
    // preview URLs first so those items still show their photo.
    const image = item.preview_url || localAsset?.preview_url || (item.model ? modelImage(item.model) : "");
    if (image) {
      const img = el("img");
      img.loading = "lazy";
      img.alt = "";
      img.src = image;
      img.addEventListener("error", () => img.remove());
      art.appendChild(img);
    } else {
      art.appendChild(el("div", "ng-card-placeholder", (item.name || "?").slice(0, 1).toUpperCase()));
    }
    art.appendChild(el("span", "ng-badge", item.type === "unet" ? "UNet" : item.asset_kind === "checkpoint" ? "Checkpoint" : "LoRA"));
    if (this.favoriteLocalAsset(item)) art.appendChild(el("span", "ng-installed", "Installed"));
    const star = el("button", "ng-star", "★");
    star.type = "button";
    star.title = "Remove favorite";
    star.setAttribute("aria-label", "Remove favorite");
    star.addEventListener("click", (event) => {
      event.stopPropagation();
      this.toggleFavorite(item, true);
    });
    art.appendChild(star);
    const body = el("div", "ng-card-body");
    body.append(el("div", "ng-card-title", item.name || "Untitled"));
    body.appendChild(el("div", "ng-card-creator", item.creator ? `@${item.creator}` : item.source === "local" ? "Local" : "Civitai"));
    if (item.base_model) {
      const stats = el("div", "ng-card-stats");
      stats.appendChild(el("span", "ng-stat", item.base_model));
      body.appendChild(stats);
    }
    card.append(art, body);
    const select = () => {
      this.selected.favorite = item;
      this.selected.model = null;
      this.selected.local = null;
      this.versionIndex = 0;
      this.fileIndex = 0;
      this.renderResults();
      this.renderDetail();
    };
    card.addEventListener("click", select);
    card.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        select();
      }
    });
    return card;
  }

  buildPhotoCard(photo) {
    const card = el("article", "ng-photo-card");
    if (this.selected.photo?.id === photo.id) card.classList.add("selected");
    card.tabIndex = 0;
    const art = el("div", "ng-photo-art");
    const thumb = photoThumb(photo, 450);
    if (thumb) {
      const img = el("img");
      img.loading = "lazy";
      img.alt = "";
      img.src = thumb;
      if (this.photoBlurred(photo)) img.classList.add("blurred");
      art.appendChild(img);
    } else {
      art.appendChild(el("div", "ng-card-placeholder", "◇"));
    }
    if (this.photoBlurred(photo)) {
      art.appendChild(el("span", "ng-nsfw-badge", "NSFW"));
      const reveal = el("button", "ng-nsfw-reveal", "Reveal");
      reveal.type = "button";
      reveal.addEventListener("click", (event) => { event.stopPropagation(); this.revealed.add(String(photo.id)); this.renderResults(); });
      art.appendChild(reveal);
    }
    if (photo.type === "video") art.appendChild(el("span", "ng-badge", "Video"));
    art.appendChild(el("span", "ng-level-badge", LEVELS.find((level) => level.bit === Number(photo.browsingLevel))?.label || ""));
    const select = () => {
      this.selectPhoto(photo);
    };
    card.addEventListener("click", select);
    card.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        select();
      }
    });
    const body = el("div", "ng-card-body");
    body.append(el("div", "ng-card-title", `@${photo.username || "Civitai"}`));
    const stats = el("div", "ng-card-stats");
    if (photo.likes) stats.appendChild(el("span", "ng-stat", `♥ ${num(photo.likes)}`));
    if (photo.baseModel) stats.appendChild(el("span", "ng-stat", photo.baseModel));
    body.appendChild(stats);
    card.append(art, body);
    return card;
  }

  buildDownloadRow(job) {
    const row = el("div", `ng-download-row is-${job.status}`);
    if (job.preview_url) {
      row.classList.add("has-thumb");
      const thumb = el("img", "ng-stack-thumb ng-dl-thumb");
      thumb.alt = "";
      thumb.loading = "lazy";
      thumb.src = job.preview_url;
      thumb.addEventListener("error", () => thumb.remove());
      row.appendChild(thumb);
    }
    const info = el("div", "ng-download-info");
    info.append(
      el("strong", "", job.model_name || job.filename || "Civitai download"),
      el("span", "", [job.version_name, job.status, job.filename].filter(Boolean).join(" · ")),
      el("small", "", job.target_path || ""),
    );
    // error classification + advice (fork parity)
    if (job.error) {
      const kind = job.error_kind || "unknown";
      info.appendChild(el("small", `ng-dl-error is-${kind}`, `${DOWNLOAD_ERROR_LABEL[kind] || "Error"}: ${job.error}`));
      const advice = DOWNLOAD_ERROR_ADVICE[kind];
      if (advice) info.appendChild(el("small", "ng-dl-advice", advice));
    }
    row.appendChild(info);
    const active = ["queued", "downloading"].includes(job.status);
    const actions = el("div", "ng-download-actions");
    if (active) {
      const progress = el("progress");
      progress.max = Number(job.total || 0) || 1;
      progress.value = Number(job.progress || 0);
      const pct = job.total ? ` ${Math.floor((Number(job.progress || 0) / Number(job.total)) * 100)}%` : "";
      actions.appendChild(el("span", "ng-dl-pct", pct.trim()));
      row.appendChild(progress);
      actions.appendChild(button("Cancel", () => this.postDownloadAction({ action: "cancel", id: job.id }), "ng-mini"));
    } else {
      row.appendChild(el("span", `ng-download-state is-${job.status}`, job.status));
      if (["failed", "cancelled", "interrupted"].includes(job.status)) actions.appendChild(button("Retry", () => this.postDownloadAction({ action: "retry", id: job.id }), "ng-mini"));
      if (job.status === "completed") actions.appendChild(button("Open folder", () => this.postDownloadAction({ action: "reveal", id: job.id }), "ng-mini"));
    }
    row.appendChild(actions);
    // expandable details
    const details = el("details", "ng-download-details");
    details.appendChild(el("summary", "", "Details"));
    const grid = el("div", "ng-dl-facts");
    const triggers = Array.isArray(job.sidecar?.trainedWords) ? job.sidecar.trainedWords : [];
    for (const [label, value] of [
      ["Model", job.model_name], ["Version", job.version_name], ["Kind", job.kind], ["File", job.filename],
      ["Size", job.total ? sizeLabel(job.total / 1024) : ""], ["Saved to", job.target_path],
      ["Civitai model", job.model_id], ["Civitai version", job.version_id],
      ["Queued", job.created_at ? new Date(Number(job.created_at) * 1000).toLocaleString() : ""],
      ["Finished", job.completed_at || job.failed_at ? new Date(Number(job.completed_at || job.failed_at) * 1000).toLocaleString() : ""],
      ["Trigger words", triggers.join(", ")], ["Error", job.error],
    ].filter(([, v]) => v)) {
      const cell = el("div", "ng-dl-fact");
      cell.append(el("span", "ng-dl-fact-label", label), el("span", "", String(value)));
      grid.appendChild(cell);
    }
    details.appendChild(grid);
    row.appendChild(details);
    return row;
  }

  skeletonGrid() {
    const grid = el("div", "ng-grid");
    for (let index = 0; index < 8; index += 1) grid.appendChild(el("div", "ng-skeleton"));
    return grid;
  }

  emptyState(message) {
    const wrap = el("div", "ng-empty");
    wrap.append(el("div", "ng-empty-icon", "◇"), el("p", "", message));
    return wrap;
  }

  moreButton(onClick, label) {
    return button(label || (this.discoverLoading || this.photoLoading ? "Loading…" : "Load more"), onClick, "ng-more");
  }

  // ---------------------------------------------------------------- details

  versionGalleryImages(model, version) {
    const images = [];
    const push = (src) => { if (src && !images.includes(src)) images.push(src); };
    for (const image of version?.images || []) {
      if (!image || image.type === "video") continue;
      push(image.url || image.thumbnail || "");
    }
    for (const v of model?.modelVersions || []) {
      for (const image of v.images || []) {
        if (!image || image.type === "video") continue;
        push(image.url || image.thumbnail || "");
      }
    }
    if (!images.length) push(modelImage(model, 700));
    return images.filter(Boolean);
  }

  renderModelDetail(model) {
    const wrap = el("div", "ng-detail-scroll");
    const versions = Array.isArray(model.modelVersions) ? model.modelVersions : [];
    const version = versionOf(model, this.versionIndex);
    const files = Array.isArray(version.files) ? version.files : [];
    const file = primaryFile(version, this.fileIndex);
    this.fileIndex = Math.min(this.fileIndex, Math.max(0, files.length - 1));

    const media = el("div", "ng-detail-media");
    const galleryImages = this.versionGalleryImages(model, version).slice(0, 12);
    const hero = el("div", "ng-gallery-hero");
    const heroImg = el("img");
    heroImg.alt = "";
    let galleryIndex = 0;
    const showGalleryItem = (index) => {
      if (!galleryImages.length) return;
      galleryIndex = ((index % galleryImages.length) + galleryImages.length) % galleryImages.length;
      heroImg.style.display = "";
      heroImg.src = galleryImages[galleryIndex];
      for (const node of (strip?.querySelectorAll(".ng-gallery-thumb") || [])) node.classList.remove("active");
      strip?.querySelectorAll(".ng-gallery-thumb")[galleryIndex]?.classList.add("active");
      if (count) count.textContent = galleryImages.length > 1 ? `${galleryIndex + 1} / ${galleryImages.length}` : "";
    };
    if (galleryImages.length) heroImg.src = galleryImages[0]; else heroImg.style.display = "none";
    hero.appendChild(heroImg);
    // click hero opens full image (lightbox parity, clean-room)
    heroImg.style.cursor = galleryImages.length ? "zoom-in" : "";
    heroImg.addEventListener("click", () => { if (galleryImages[galleryIndex]) window.open(galleryImages[galleryIndex], "_blank", "noopener"); });
    if (!galleryImages.length) hero.appendChild(el("div", "ng-card-placeholder", (model.name || "?").slice(0, 1).toUpperCase()));
    media.appendChild(hero);
    let strip = null;
    let count = null;
    if (galleryImages.length > 1) {
      const prev = el("button", "ng-gallery-nav prev", "‹");
      prev.type = "button"; prev.title = "Previous preview";
      prev.addEventListener("click", (event) => { event.stopPropagation(); showGalleryItem(galleryIndex - 1); });
      const next = el("button", "ng-gallery-nav next", "›");
      next.type = "button"; next.title = "Next preview";
      next.addEventListener("click", (event) => { event.stopPropagation(); showGalleryItem(galleryIndex + 1); });
      count = el("span", "ng-gallery-count", `1 / ${galleryImages.length}`);
      media.append(prev, next, count);
      strip = el("div", "ng-gallery-strip");
      galleryImages.forEach((src, index) => {
        const thumb = el("button", `ng-gallery-thumb${index === 0 ? " active" : ""}`);
        thumb.type = "button";
        const img = el("img");
        img.loading = "lazy";
        img.alt = "";
        img.src = src;
        thumb.appendChild(img);
        thumb.addEventListener("click", () => showGalleryItem(index));
        strip.appendChild(thumb);
      });
      media.appendChild(strip); // placeholder; moved outside media below
    }
    wrap.appendChild(media);
    // move thumbnail strip outside the clipped media frame
    const stripEl = media.querySelector(".ng-gallery-strip");
    if (stripEl) { stripEl.remove(); wrap.appendChild(stripEl); }

    const head = el("div", "ng-detail-head");
    const heading = el("div");
    heading.append(el("h2", "", model.name || "Untitled"), el("p", "", model.creator?.username ? `@${model.creator.username}` : "Civitai"));
    const favorite = this.favoriteForModel(model);
    const star = button(favorite ? "★ Favorited" : "☆ Favorite", () => this.toggleFavorite(this.favoriteItemForModel(model), Boolean(favorite)), "ng-button");
    head.append(heading, star);
    wrap.appendChild(head);

    const facts = el("div", "ng-facts");
    const published = version.publishedAt || version.createdAt || model.publishedAt || model.createdAt || "";
    const factsText = [
      model.type, version.baseModel, sizeLabel(file.sizeKB), file.format,
      published ? new Date(published).toLocaleDateString() : "",
      file.metadata?.format, file.metadata?.size,
    ].filter(Boolean);
    for (const text of [...new Set(factsText)]) facts.appendChild(el("span", "ng-fact", text));
    wrap.appendChild(facts);

    // NOTE: model tags are hidden on the Discover detail page (user preference).

    if (this.modelIsEarlyAccess(model) && !this.modelInstalled(model)) {
      const locked = el("div", "ng-locked");
      locked.append(
        el("p", "", "🔒 Early access: this model needs to be unlocked on Civitai (Buzz) before it can be downloaded here."),
        button("Unlock on Civitai", () => window.open(civitaiModelUrl(model.id), "_blank", "noopener"), "ng-button"),
      );
      wrap.appendChild(locked);
    }

    const description = stripHtml(model.description);
    if (description) wrap.appendChild(el("p", "ng-description", description.slice(0, 900)));

    if (versions.length > 1) {
      const label = el("label", "ng-field-label", "Version");
      const select = el("select", "ng-select");
      versions.forEach((entry, index) => select.appendChild(new Option(`${entry.name || `v${index + 1}`} · ${entry.baseModel || ""}`, String(index))));
      select.value = String(this.versionIndex);
      select.addEventListener("change", () => {
        this.versionIndex = Number(select.value) || 0;
        this.fileIndex = 0;
        this.renderDetail();
      });
      wrap.append(label, select);
    }

    if (files.length > 1) {
      const label = el("label", "ng-field-label", "File");
      const select = el("select", "ng-select");
      files.forEach((entry, index) => select.appendChild(new Option(`${entry.name || `file ${index + 1}`} · ${sizeLabel(entry.sizeKB)}`, String(index))));
      select.value = String(this.fileIndex);
      select.addEventListener("change", () => {
        this.fileIndex = Number(select.value) || 0;
        this.renderDetail();
      });
      wrap.append(label, select);
    }

    const installed = this.modelInstalled(model);
    const downloadLabel = modelTypeIsLora(model)
      ? installed ? "Download again and add" : "Download and add to stack"
      : installed ? "Download again" : "Download";
    const downloadBox = el("div", "ng-download-box");
    downloadBox.append(
      button(`${downloadLabel}${file.sizeKB ? ` · ${sizeLabel(file.sizeKB)}` : ""}`, () => this.queueDownload(model, version, file, modelTypeIsLora(model)), "ng-primary"),
      button("Open on Civitai", () => window.open(civitaiModelUrl(model.id, version?.id), "_blank", "noopener"), "ng-button"),
      button("View photos", () => { this.query = model.name || ""; this.persist(); this.setView("photos"); if (this.view === "photos") this.loadPhotos(true); }, "ng-button"),
    );
    wrap.appendChild(downloadBox);
    wrap.appendChild(this.buildDownloadLocation(model, version, file));

    // NOTE: trigger words are hidden on the Discover detail page (user preference).
    // They remain editable in Local detail + the canvas LoRA stack editor.

    if (modelTypeIsLora(model)) wrap.appendChild(this.renderStackPanel());
    else wrap.appendChild(this.renderStackPanel(true));
    wrap.appendChild(this.renderMiniPromptStack());
    return wrap;
  }

  // Editable trigger-word block with saved presets (clean-room fork parity).
  renderTriggerEditor(item, kind, triggerWords) {
    const block = el("div", "ng-trigger-block");
    // Mini card of the selected model sits on top, always visible.
    const card = el("div", "ng-stack-row ng-trigger-card");
    if (item.preview_url) {
      const thumb = el("img", "ng-stack-thumb");
      thumb.alt = "";
      thumb.loading = "lazy";
      thumb.src = item.preview_url;
      thumb.addEventListener("error", () => thumb.replaceWith(el("div", "ng-card-placeholder ng-stack-thumb", (item.model_name || item.label || "?").slice(0, 1).toUpperCase())));
      card.appendChild(thumb);
    } else {
      card.appendChild(el("div", "ng-card-placeholder ng-stack-thumb", (item.model_name || item.label || "?").slice(0, 1).toUpperCase()));
    }
    const cardBody = el("div", "ng-stack-row-body");
    cardBody.appendChild(el("div", "ng-stack-name", item.model_name || item.label || "Untitled"));
    const cardMeta = [item.base_model, item.size ? sizeLabel(item.size / 1024) : "", item.folder && item.folder !== "model root" ? item.folder : ""].filter(Boolean).join(" · ");
    if (cardMeta) cardBody.appendChild(el("div", "ng-stack-sub", cardMeta));
    card.appendChild(cardBody);
    block.appendChild(card);
    // Trigger text expands below the card, just like the Triggers toggle
    // on mini stacker rows.
    const head = el("button", "ng-trigger-head", "");
    head.type = "button";
    const headLabel = el("h3", "", "Trigger words");
    const headCaret = el("span", "ng-trigger-caret", "▸");
    head.append(headLabel, headCaret);
    head.title = "Show trigger editor";
    block.appendChild(head);
    const body = el("div", "ng-trigger-body");
    body.hidden = true;
    head.addEventListener("click", () => {
      body.hidden = !body.hidden;
      headCaret.textContent = body.hidden ? "▸" : "▾";
      head.title = body.hidden ? "Show trigger editor" : "Hide trigger editor";
    });
    const ta = el("textarea", "ng-input ng-trigger-text");
    ta.rows = 2;
    ta.value = item.activation_text || (triggerWords || []).join(", ");
    ta.placeholder = "Trigger words";
    ta.addEventListener("input", () => { item.activation_text = ta.value; });
    body.appendChild(ta);
    const tagWrap = el("div", "ng-tags");
    for (const word of (triggerWords || []).slice(0, 24)) {
      const chip = el("button", "ng-tag ng-trigger", word);
      chip.type = "button";
      chip.title = "Click to add to trigger text";
      chip.addEventListener("click", () => {
        const current = ta.value.trim();
        if (!current.toLowerCase().includes(String(word).toLowerCase())) ta.value = current ? `${current}, ${word}` : String(word);
        item.activation_text = ta.value;
      });
      tagWrap.appendChild(chip);
    }
    if (tagWrap.childElementCount) body.appendChild(tagWrap);
    const preset = el("select", "ng-select ng-mini-select");
    preset.title = "Trigger preset";
    const nameInput = el("input", "ng-input ng-mini-input");
    nameInput.type = "text";
    nameInput.placeholder = "name for a new trigger";
    const status = el("span", "ng-note");
    const actions = el("div", "ng-trigger-actions");
    const fill = (presets, active) => {
      preset.replaceChildren();
      const list = presets && presets.length ? presets : [{ name: "default", text: ta.value }];
      for (const p of list) preset.appendChild(new Option(p.name === "default" ? "default (original)" : p.name, p.name));
      if (active && [...preset.options].some((o) => o.value === active)) preset.value = active;
    };
    fill([{ name: "default", text: ta.value }], "default");

    const post = async (action, name) => {
      status.textContent = "Saving…";
      try {
        const data = await postJson("/illustrious/trigger", { kind, name: item.name, action, preset: name, activation_text: ta.value });
        fill(data.presets || data.triggers || [], data.active || data.active_trigger || name);
        if (data.activation_text != null) ta.value = data.activation_text;
        status.textContent = action === "add" ? `Added ${name}. default unchanged` : action === "update" ? `Updated ${name}` : `Using ${name}`;
        // reflect edits back onto the local item for instant re-render
        item.activation_text = ta.value;
      } catch (error) { status.textContent = String(error?.message || error); }
    };

    preset.addEventListener("change", () => post("select", preset.value));
    actions.append(
      button("Save", () => post("update", preset.value), "ng-button"),
      button("Add preset", () => { const n = nameInput.value.trim(); if (n) post("add", n); }, "ng-button"),
      button("Update preset", () => post("update", preset.value), "ng-button"),
    );

    // hydrate presets + active text
    getJson(`/illustrious/info?kind=${encodeURIComponent(kind)}&name=${encodeURIComponent(item.name)}`)
      .then((data) => {
        fill(data.triggers || [], data.active_trigger || "default");
        if (data.activation_text != null && !item.activation_text) ta.value = data.activation_text;
      }).catch(() => {});

    const presetRow = el("div", "ng-trigger-actions");
    presetRow.append(preset, nameInput);
    body.append(presetRow, actions, status);
    block.appendChild(body);
    return block;
  }

  // Civitai hash match box (fork parity): identify the file on Civitai and
  // optionally save the .civitai.info sidecar.
  renderMatchBox(item, kind) {
    const box = el("div", "ng-trigger-block");
    if (item.model_id || item.version_id) {
      box.appendChild(el("div", `ng-match is-matched`,
        `Civitai match: ${[item.model_id && `model ${item.model_id}`, item.version_id && `version ${item.version_id}`].filter(Boolean).join(" · ")}`));
      return box;
    }
    box.appendChild(el("div", "ng-match is-unmatched", "Civitai not matched"));
    box.appendChild(el("p", "ng-note", "Use the model file hash to find its Civitai page and metadata."));
    const status = el("span", "ng-note");
    const result = el("div", "ng-match-result");
    const go = button("Match Civitai info", async () => {
      status.textContent = "Hashing file and asking Civitai…";
      result.replaceChildren();
      try {
        const data = await postJson("/illustrious/gallery/local/match", { kind, name: item.name });
        if (!data.success) throw new Error(data.error || "No match");
        this._match = { for: `${kind}/${item.name}`, model: data.model, version: data.version };
        status.textContent = "";
        this.renderDetail();
      } catch (error) { status.textContent = String(error?.message || error); }
    }, "ng-button");
    box.append(go, status, result);
    const cached = this._match && this._match.for === `${kind}/${item.name}` ? this._match : null;
    if (cached) {
      const { model, version } = cached;
      result.appendChild(el("div", "ng-note", `${model.name || "Unknown model"}${version.name ? ` · ${version.name}` : ""}${version.baseModel ? ` · ${version.baseModel}` : ""}`));
      const open = button("Open on Civitai", () => window.open(civitaiModelUrl(model.id, version.id), "_blank", "noopener"), "ng-button");
      const save = button("Save match", async () => {
        try {
          await postJson("/illustrious/gallery/local/match-save", { kind, name: item.name, model, version });
          this._match = null;
          await this.loadLocal(true);
          this.setStatus("Civitai match saved");
          this.renderDetail();
        } catch (error) { this.setStatus(String(error?.message || error), true); }
      }, "ng-primary");
      result.append(open, save);
    }
    return box;
  }

  // Generate preview section (fork parity): render with ComfyUI itself.
  renderPreviewSection(item, kind) {
    const state = this._previewUI || (this._previewUI = {});
    const block = el("div", "ng-trigger-block");
    const head = el("button", "ng-trigger-head", "");
    head.type = "button";
    head.append(el("h3", "", "Generate preview"), el("span", "ng-trigger-caret", state.open ? "▾" : "▸"));
    block.appendChild(head);
    const body = el("div", "ng-trigger-body");
    body.hidden = !state.open;
    head.title = state.open ? "Hide preview generator" : "Show preview generator";
    head.addEventListener("click", () => { state.open = !state.open; this.renderDetail(); });
    block.appendChild(body);
    if (!state.open) return block;
    const samplers = ["euler", "euler_ancestral", "heun", "dpm_2", "dpm_2_ancestral", "lms", "dpm_fast", "dpm_adaptive", "dpmpp_2s_ancestral", "dpmpp_2m", "dpmpp_2m_sde", "dpmpp_3m_sde", "ddpm", "lcm", "ddim", "uni_pc", "uni_pc_bh2"];
    const schedulers = ["normal", "karras", "exponential", "sgm_uniform", "simple", "ddim_uniform"];
    const ckpts = (this.localItems.checkpoints || []).map((c) => c.name).filter(Boolean);
    const field = (label, input) => { const wrap = el("label", "ng-field-label ng-path-field"); wrap.append(document.createTextNode(label), input); return wrap; };
    const num = (value, min, max, step) => { const input = el("input", "ng-input ng-path-small"); input.type = "number"; input.value = value; if (min != null) input.min = min; if (max != null) input.max = max; if (step) input.step = step; return input; };
    const text = (value, placeholder, rows = 2) => { const input = el("textarea", "ng-input ng-path-small"); input.rows = rows; input.value = value; input.placeholder = placeholder; return input; };
    const sel = (options, value) => { const s = el("select", "ng-select ng-path-small"); for (const o of options) s.appendChild(new Option(o, o)); if (options.includes(value)) s.value = value; return s; };
    const ckptSel = sel(ckpts.length ? ckpts : ["(loading checkpoints…)"], ckpts[0] || "");
    const grid = el("div", "ng-path-grid");
    const ckptField = el("label", "ng-field-label ng-path-full", "Checkpoint");
    ckptField.appendChild(ckptSel);
    grid.appendChild(ckptField);
    const sModel = num(1, -10, 10, 0.05); const sClip = num(1, -10, 10, 0.05);
    const smLabel = el("label", "ng-field-label", "LoRA strength (model)"); smLabel.appendChild(sModel);
    const scLabel = el("label", "ng-field-label", "LoRA strength (clip)"); scLabel.appendChild(sClip);
    if (kind !== "loras") { smLabel.style.display = "none"; scLabel.style.display = "none"; }
    grid.append(smLabel, scLabel);
    body.appendChild(grid);
    const defaultPrompt = item.activation_text || (item.trained_words || []).join(", ") || "masterpiece, best quality, 1girl, looking at viewer, simple background";
    const promptInput = text("", defaultPrompt, 3);
    const promptLabel = el("label", "ng-field-label ng-path-full", "Prompt");
    promptLabel.appendChild(promptInput);
    body.appendChild(promptLabel);
    body.appendChild(el("p", "ng-hint", "Using the default prompt template."));
    const negInput = text("", "lowres, bad anatomy, bad hands, text, error, missing fingers, extra digit, fewer digits, cropped, worst quality, low quality", 3);
    const negLabel = el("label", "ng-field-label ng-path-full", "Negative prompt");
    negLabel.appendChild(negInput);
    body.appendChild(negLabel);
    const dims = el("div", "ng-path-grid");
    const wInput = num(832, 64, 2048, 8); const hInput = num(1216, 64, 2048, 8); const stepsInput = num(24, 1, 150, 1);
    const wL = el("label", "ng-field-label", "Width"); wL.appendChild(wInput);
    const hL = el("label", "ng-field-label", "Height"); hL.appendChild(hInput);
    const sL = el("label", "ng-field-label", "Steps"); sL.appendChild(stepsInput);
    dims.append(wL, hL, sL);
    body.appendChild(dims);
    const cfgRow = el("div", "ng-path-grid");
    const cfgInput = num(5, 0, 50, 0.5);
    const cfgL = el("label", "ng-field-label", "CFG"); cfgL.appendChild(cfgInput);
    const seedInput = el("input", "ng-input ng-path-small");
    seedInput.value = "random";
    const seedL = el("label", "ng-field-label", "Seed"); seedL.appendChild(seedInput);
    const randBtn = button("Random", () => { seedInput.value = String(Math.floor(Math.random() * 2 ** 32)); }, "ng-mini");
    cfgRow.append(cfgL, seedL, randBtn);
    body.appendChild(cfgRow);
    const sampRow = el("div", "ng-path-grid");
    const samplerSel = sel(samplers, "euler_ancestral");
    const sampL = el("label", "ng-field-label", "Sampler"); sampL.appendChild(samplerSel);
    const schedSel = sel(schedulers, "normal");
    const schedL = el("label", "ng-field-label", "Scheduler"); schedL.appendChild(schedSel);
    sampRow.append(sampL, schedL);
    body.appendChild(sampRow);
    const status = el("span", "ng-note");
    const genBtn = button("Generate preview", async () => {
      genBtn.disabled = true;
      status.textContent = "Rendering with ComfyUI… (this can take a few minutes)";
      try {
        if (!this.localItems.checkpoints) await this.ensureAllLocal().catch(() => {});
        const data = await postJson("/illustrious/gallery/preview-generate", {
          kind, name: item.name,
          checkpoint: ckptSel.value,
          strength_model: Number(sModel.value), strength_clip: Number(sClip.value),
          prompt: promptInput.value.trim(), negative: negInput.value.trim(),
          width: Number(wInput.value), height: Number(hInput.value), steps: Number(stepsInput.value),
          cfg: Number(cfgInput.value), seed: seedInput.value.trim() || "random",
          sampler: samplerSel.value, scheduler: schedSel.value,
        });
        if (!data.success) throw new Error(data.error || "Render failed");
        await this.loadLocal(true);
        this.setStatus("Preview saved next to the model");
        this.renderDetail();
      } catch (error) {
        status.textContent = String(error?.message || error);
        genBtn.disabled = false;
      }
    }, "ng-primary");
    body.append(genBtn, status);
    if (!(this.localItems.checkpoints || []).length) {
      this.ensureAllLocal().then(() => { if (this.view === "local") this.renderDetail(); }).catch(() => {});
    }
    return block;
  }

  renderLocalDetail(item, kind = this.kind) {
    const wrap = el("div", "ng-detail-scroll");
    const media = el("div", "ng-detail-media");
    if (item.preview_url) {
      const img = el("img");
      img.alt = "";
      img.src = item.preview_url;
      media.appendChild(img);
    } else {
      media.appendChild(el("div", "ng-card-placeholder", (item.label || "?").slice(0, 1).toUpperCase()));
    }
    wrap.appendChild(media);
    const head = el("div", "ng-detail-head");
    const heading = el("div");
    heading.append(el("h2", "", item.model_name || item.label), el("p", "", item.name));
    const favorite = this.favoriteForLocal(item);
    head.append(heading, button(favorite ? "★ Favorited" : "☆ Favorite", () => this.toggleFavorite(this.favoriteItemForLocal(item, kind), Boolean(favorite)), "ng-button"));
    wrap.appendChild(head);
    const facts = el("div", "ng-facts");
    for (const text of [item.base_model, sizeLabel((item.size || 0) / 1024), item.folder || "model root"].filter(Boolean)) {
      facts.appendChild(el("span", "ng-fact", text));
    }
    wrap.appendChild(facts);
    // Civitai match box: identity status + hash match with save.
    wrap.appendChild(this.renderMatchBox(item, kind));
    // Actions directly under the photo.
    const links = el("div", "ng-download-box");
    if (item.model_id) links.append(button("Open on Civitai", () => window.open(civitaiModelUrl(item.model_id), "_blank", "noopener"), "ng-button"));
    if (kind === "loras") {
      const inStack = this.stackForNode().some((entry) => String(entry.name).toLowerCase() === String(item.name).toLowerCase());
      links.append(button(inStack ? "Remove from stack" : "Add to stack", () => {
        if (inStack) window.__illGalleryAPI?.removeStackItem?.(this.stackNode(), item.name);
        else this.addLocalToStack(item);
        this.renderDetail();
      }, inStack ? "ng-button" : "ng-primary"));
    }
    const moveToggle = button("Move / Rename", () => { moveSection.hidden = !moveSection.hidden; }, "ng-button");
    links.appendChild(moveToggle);
    wrap.appendChild(links);
    // Trigger words edit section above the mini stack.
    const triggerWords = Array.isArray(item.trained_words) && item.trained_words.length ? item.trained_words : (item.activation_text ? [item.activation_text] : []);
    wrap.appendChild(this.renderTriggerEditor(item, kind, triggerWords));
    // Mini stacks directly under the photo actions.
    wrap.appendChild(this.renderStackPanel());
    wrap.appendChild(this.renderMiniPromptStack());
    // Generate preview (fork parity).
    if (kind === "loras" || kind === "checkpoints") wrap.appendChild(this.renderPreviewSection(item, kind));
    // File section: File / Relative Path / Absolute Path.
    {
      const files = el("div", "ng-trigger-block");
      files.appendChild(el("h3", "", "File"));
      const rows = [["File", fileLabel(item.name)], ["Relative Path", item.name], ["Absolute Path", item.abs_path || ""]];
      for (const [label, value] of rows) {
        if (!value) continue;
        const row = el("div", "ng-file-row");
        row.append(el("span", "ng-file-label", label), el("span", "ng-file-value", String(value)));
        row.title = String(value);
        files.appendChild(row);
      }
      wrap.appendChild(files);
    }
    // Delete local file section (also removes companion metadata).
    {
      const del = el("div", "ng-trigger-block");
      del.appendChild(el("h3", "", "Delete local file"));
      del.appendChild(el("p", "ng-note", "Also removes companion metadata and previews."));
      del.appendChild(button("Delete", async () => {
        if (!window.confirm(`Delete ${item.name}? This removes the model file and its sidecars from disk.`)) return;
        try {
          await postJson("/illustrious/gallery/local/delete", { kind, name: item.name });
          this.selected.local = null;
          await this.loadLocal(true);
          this.setStatus("Deleted local model");
        } catch (error) { this.setStatus(String(error?.message || error), true); }
      }, "ng-danger"));
      wrap.appendChild(del);
    }
    // Move / Rename section (fork parity): Type / Base Model / Category /
    // Filename form + Move Asset. Toggled from the actions row above.
    const moveSection = el("div", "ng-trigger-block");
    moveSection.hidden = true;
    {
      const head = el("div", "ng-trigger-head-static");
      head.appendChild(el("h3", "", "Move / Rename"));
      moveSection.appendChild(head);
      const typeRow = el("label", "ng-field-label", "Type");
      const typeSelect = el("select", "ng-select ng-mini-select");
      for (const [value, label] of [["loras", "LoRA"], ["checkpoints", "Checkpoint"], ["unet", "UNet"]]) typeSelect.appendChild(new Option(label, value));
      typeSelect.value = kind;
      typeRow.appendChild(typeSelect);
      const baseInput = el("input", "ng-input ng-mini-input");
      baseInput.type = "text"; baseInput.placeholder = "Base Model";
      const folderParts = String(item.folder || "").split("/").filter(Boolean);
      baseInput.value = item.base_model || folderParts[0] || "";
      const catInput = el("input", "ng-input ng-mini-input");
      catInput.type = "text"; catInput.placeholder = "Category";
      catInput.value = item.base_model ? (item.folder || "") : folderParts.slice(1).join("/");
      const nameInput = el("input", "ng-input ng-mini-input");
      nameInput.type = "text"; nameInput.placeholder = "Filename";
      nameInput.value = fileLabel(item.name);
      const baseLabel = el("label", "ng-field-label", "Base Model"); baseLabel.appendChild(baseInput);
      const catLabel = el("label", "ng-field-label", "Category"); catLabel.appendChild(catInput);
      const nameLabel = el("label", "ng-field-label", "Filename"); nameLabel.appendChild(nameInput);
      // Folder tree picker (sets Category). Kept from the old inline mover:
      // it is the fastest way to drop into an existing folder.
      const treeProxy = el("input");
      treeProxy.type = "hidden";
      treeProxy.value = catInput.value;
      const treeLabel = el("label", "ng-field-label", "Or pick a folder");
      const treeHost = el("div", "ng-dl-folder-tree ng-move-tree");
      const refreshMoveTree = () => {
        treeProxy.value = catInput.value.trim();
        this.renderMoveFolderTree(treeHost, typeSelect.value, item, treeProxy, null, (picked) => {
          catInput.value = picked;
          treeProxy.value = picked;
          updateMoveTarget();
          refreshMoveTree();
        });
      };
      treeLabel.appendChild(treeHost);
      const moveStatus = el("div", "ng-note");
      const moveTarget = el("div", "ng-note ng-dl-target");
      const updateMoveTarget = () => {
        const parts = [baseInput.value.trim(), catInput.value.trim()].map((p) => String(p || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "")).filter(Boolean);
        const sub = parts.join("/");
        moveTarget.textContent = `→ ${(this.settings?.roots?.[typeSelect.value] || typeSelect.value) + (sub ? `/${sub}` : "")}/${nameInput.value.trim() || fileLabel(item.name)}`;
      };
      for (const input of [baseInput, catInput, nameInput]) input.addEventListener("input", updateMoveTarget);
      typeSelect.addEventListener("change", () => { updateMoveTarget(); refreshMoveTree(); });
      updateMoveTarget();
      refreshMoveTree();
      if (!this.localItems[typeSelect.value]) {
        this.ensureAllLocal().then(() => { if (treeHost.isConnected) refreshMoveTree(); }).catch(() => {});
      }
      const moveGo = button("Move Asset", async () => {
        const parts = [baseInput.value.trim(), catInput.value.trim()].map((p) => String(p || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "")).filter(Boolean);
        moveStatus.textContent = "Moving…";
        try {
          const data = await postJson("/illustrious/gallery/local/move", {
            kind, name: item.name,
            dest_kind: typeSelect.value,
            dest_folder: parts.join("/"),
            ...((nameInput.value.trim() && nameInput.value.trim() !== fileLabel(item.name)) ? { new_name: nameInput.value.trim() } : {}),
          });
          this.selected.local = null;
          await this.loadLocal(true);
          this.setStatus(`Moved to ${data.dest_dir || data.dest_folder || "folder"}`);
        } catch (error) { moveStatus.textContent = String(error?.message || error); this.setStatus(String(error?.message || error), true); }
      }, "ng-primary ng-btn-slim");
      const moveCancel = button("Cancel", () => { moveSection.hidden = true; moveStatus.textContent = ""; }, "ng-mini ng-btn-slim");
      const moveActions = el("div", "ng-download-actions");
      moveActions.append(moveGo, moveCancel);
      moveSection.append(typeRow, baseLabel, catLabel, treeLabel, nameLabel, moveActions, moveTarget, moveStatus);
      moveSection.hidden = true;
    }
    wrap.appendChild(moveSection);
    if (Array.isArray(item.tags) && item.tags.length) {
      const tags = el("div", "ng-tags");
      for (const tag of item.tags.slice(0, 16)) tags.appendChild(el("span", "ng-tag", tag));
      wrap.appendChild(tags);
    }
    if (item.description) wrap.appendChild(el("p", "ng-description", stripHtml(item.description).slice(0, 600)));
    return wrap;
  }

  // ---------------------------------------------------------------- Assets
  async loadAssets(force = false) {
    if (this.assetLoading) return;
    this.assetLoading = true;
    this.assetLimit = ASSET_PAGE_SIZE;
    this.setStatus("Searching local files…");
    // Paint the loading state immediately: without this the grid keeps
    // showing the stale "no assets" empty state for the whole first scan.
    this.renderResults();
    try {
      const params = new URLSearchParams({ kind: this.assetKind || "", folder: this.assetFolder || "", query: this.query.trim(), limit: "800" });
      if (force) params.set("_", String(Date.now()));
      const data = await getJson(`/illustrious/gallery/assets?${params.toString()}`);
      this.assets = data.items || [];
      this.assetFolders = data.folders || [];
      this.assetKinds = data.kinds || {};
      this.assetRoot = data.root || "";
      this.setStatus(`${this.assets.length} assets${data.total > this.assets.length ? ` of ${data.total}` : ""}`);
    } catch (error) {
      this.setStatus(`Could not load assets: ${error.message || error}`, true);
    } finally {
      this.assetLoading = false;
      this.renderSidebar();
      this.renderResults();
      // Warm the local model index in the background so installed matches
      // and preview thumbnails resolve, then repaint once it lands.
      this.ensureAllLocal().then(() => {
        if (this.view !== "assets" || !this.root.isConnected) return;
        this.renderResults();
        this.renderDetail();
        this.renderSidebar();
      }).catch(() => {});
    }
  }

  renderAssetGrid() {
    if (this.assetSelectMode === undefined) { this.assetSelectMode = false; this.assetSelected = new Set(); }
    if (!this.assetLoading || this.assets.length) {
      const bar = el("div", "ng-bulk-bar");
      bar.appendChild(button(this.assetSelectMode ? "Cancel select" : "Select", () => {
        this.assetSelectMode = !this.assetSelectMode;
        this.assetSelected = new Set();
        this.renderResults();
      }, "ng-mini"));
      if (this.assetSelectMode) {
        const names = [...this.assetSelected];
        bar.appendChild(el("span", "ng-note", `${names.length} selected`));
        bar.appendChild(button("Clear", () => { this.assetSelected = new Set(); this.renderResults(); }, "ng-mini"));
        const dest = el("input", "ng-input ng-mini-input");
        dest.type = "text"; dest.placeholder = "destination folder";
        dest.value = this._assetBulkDest || "";
        dest.addEventListener("input", () => { this._assetBulkDest = dest.value; });
        bar.appendChild(dest);
        bar.appendChild(button("Move selected", async () => {
          if (!names.length) { this.setStatus("Select assets first", true); return; }
          try {
            const data = await postJson("/illustrious/gallery/assets/bulk-move", { names, dest_folder: this._assetBulkDest || "" });
            this.assetSelected = new Set();
            await this.loadAssets(true);
            const failed = (data.failed || []).length;
            this.setStatus(`Moved ${(data.moved || []).length}${failed ? `, ${failed} failed` : ""}`, failed > 0);
          } catch (error) { this.setStatus(String(error?.message || error), true); }
        }, "ng-mini"));
        bar.appendChild(button("Delete selected", async () => {
          if (!names.length) { this.setStatus("Select assets first", true); return; }
          if (!window.confirm(`Delete ${names.length} asset(s) from your output folder?`)) return;
          try {
            const data = await postJson("/illustrious/gallery/assets/bulk-delete", { names });
            this.assetSelected = new Set();
            await this.loadAssets(true);
            const failed = (data.failed || []).length;
            this.setStatus(`Deleted ${(data.removed || []).length} asset(s)${failed ? `, ${failed} failed` : ""}`, failed > 0);
          } catch (error) { this.setStatus(String(error?.message || error), true); }
        }, "ng-mini ng-danger-text"));
      }
      this.results.appendChild(bar);
    }
    if (this.assetLoading && !this.assets.length) { this.results.appendChild(this.skeletonGrid()); return; }
    if (!this.assets.length) { this.results.appendChild(this.emptyState("No output assets yet. Generate something, or check the output folder.")); return; }
    const grid = el("div", "ng-asset-grid");
    for (const asset of this.assets.slice(0, this.assetLimit)) grid.appendChild(this.buildAssetCard(asset));
    this.results.appendChild(grid);
    if (this.assets.length > this.assetLimit) {
      this.results.appendChild(this.moreButton(() => {
        this.assetLimit += ASSET_PAGE_SIZE;
        this.renderResults();
      }, `Show more (${this.assetLimit} of ${this.assets.length})`));
    }
  }

  buildAssetCard(asset) {
    const card = el("article", "ng-asset-card");
    if (this.selected.asset?.relative_path === asset.relative_path) card.classList.add("selected");
    card.tabIndex = 0;
    const art = el("div", "ng-asset-art");
    art.appendChild(this.assetMedia(asset, false));
    art.appendChild(el("span", `ng-badge ng-asset-kind is-${asset.kind}`, asset.kind === "3d" ? "3D" : asset.kind));
    if (this.favoriteForAsset(asset)) art.appendChild(el("span", "ng-star on", "★"));
    if (this.assetSelectMode) {
      const check = el("input", "ng-select-box");
      check.type = "checkbox";
      check.checked = this.assetSelected?.has(asset.relative_path);
      check.title = "Select for bulk move / delete";
      check.addEventListener("click", (event) => event.stopPropagation());
      check.addEventListener("change", () => {
        if (!this.assetSelected) this.assetSelected = new Set();
        if (check.checked) this.assetSelected.add(asset.relative_path);
        else this.assetSelected.delete(asset.relative_path);
        this.renderResults();
      });
      art.appendChild(check);
      if (this.assetSelected?.has(asset.relative_path)) card.classList.add("selected");
    }
    card.appendChild(art);
    const body = el("div", "ng-card-body");
    body.appendChild(el("div", "ng-card-title", asset.name));
    body.appendChild(el("div", "ng-card-creator", asset.folder || "output root"));
    const stats = el("div", "ng-card-stats");
    if (asset.size) stats.appendChild(el("span", "ng-stat", sizeLabel(asset.size / 1024)));
    body.appendChild(stats);
    card.appendChild(body);
    const select = () => { this.selected.asset = asset; this.renderResults(); this.renderDetail(); };
    card.addEventListener("click", select);
    card.addEventListener("keydown", (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); select(); } });
    return card;
  }

  assetMedia(asset, controls) {
    const kind = asset.kind;
    if (kind === "3d") {
      if (window.customElements?.get?.("model-viewer")) {
        const mv = document.createElement("model-viewer");
        mv.setAttribute("src", asset.url);
        mv.setAttribute("camera-controls", "");
        mv.setAttribute("auto-rotate", "");
        mv.style.width = "100%"; mv.style.height = "100%";
        return mv;
      }
      const ph = el("div", "ng-asset-3d", `🧊 ${asset.ext || "3D"}`);
      ph.title = "3D model — open/download; add a model-viewer build for inline 3D";
      return ph;
    }
    if (kind === "video") {
      const video = document.createElement("video");
      video.muted = !controls;
      video.loop = true;
      video.playsInline = true;
      video.preload = "metadata";
      if (controls) {
        video.src = asset.url;
        video.controls = true;
      } else {
        // Defer the stream until the card nears the viewport: 278 cards each
        // opening a connection at paint time jams the pool and stalls the
        // whole tab. Thumbnails then appear as you scroll, with no pop-in
        // on hover.
        video.dataset.src = asset.url;
        this.observeAssetVideo(video);
        video.addEventListener("mouseenter", () => video.play().catch(() => {}));
        video.addEventListener("mouseleave", () => { video.pause(); video.currentTime = 0; });
      }
      return video;
    }
    const img = el("img");
    img.loading = "lazy";
    img.decoding = "async";
    img.alt = "";
    // Grid cards get a small server-rendered thumbnail: the raw files are
    // often multi-MB PNGs, and decoding dozens of those freezes the tab.
    // The detail view keeps the full file.
    img.src = controls ? asset.url : `/illustrious/gallery/asset-thumb?path=${encodeURIComponent(asset.relative_path)}&w=512`;
    img.addEventListener("error", () => img.replaceWith(el("div", "ng-card-placeholder", "?")));
    return img;
  }

  observeAssetVideo(video) {
    if (!video || video.src) return;
    try {
      if (!this._assetVideoIO) {
        this._assetVideoIO = new IntersectionObserver((entries) => {
          for (const entry of entries) {
            const target = entry.target;
            if (entry.isIntersecting && target.dataset.src && !target.src) {
              target.src = target.dataset.src;
              this._assetVideoIO.unobserve(target);
            }
          }
        }, { rootMargin: "600px" });
      }
      this._assetVideoIO.observe(video);
    } catch (_) {
      if (!video.src && video.dataset.src) video.src = video.dataset.src;
    }
  }

  applyAssetViewerMode() {
    this.root?.classList.toggle("ng-asset-viewer-mode", Boolean(this.assetViewer));
  }

  renderAssetDetail(asset) {
    const wrap = el("div", "ng-detail-scroll");
    const fav = this.favoriteForAsset(asset);
    const media = el("div", `ng-detail-media ng-asset-media${this.assetViewer ? " ng-asset-viewer-lg" : ""}`);
    media.appendChild(this.assetMedia(asset, true));
    if (asset.kind === "3d") media.appendChild(el("div", "ng-note", window.customElements?.get?.("model-viewer") ? "Drag to rotate · scroll to zoom" : "3D preview not embedded; download to view in a 3D app."));
    wrap.appendChild(media);
    const head = el("div", "ng-detail-head");
    const heading = el("div");
    heading.append(el("h2", "", asset.name), el("p", "", [asset.kind, asset.ext, asset.folder || "output root"].filter(Boolean).join(" · ")));
    head.append(heading, button(fav ? "★ Favorited" : "☆ Favorite", () => this.toggleFavorite(this.favoriteItemForAsset(asset), Boolean(fav)), "ng-button"));
    wrap.appendChild(head);
    const facts = el("div", "ng-facts");
    for (const text of [asset.kind === "3d" ? "3D model" : asset.kind, asset.size ? sizeLabel(asset.size / 1024) : "", asset.mtime ? new Date(Number(asset.mtime) * 1000).toLocaleString() : "", asset.relative_path].filter(Boolean)) facts.appendChild(el("span", "ng-fact", String(text)));
    wrap.appendChild(facts);

    const actions = el("div", "ng-download-box");
    actions.append(
      button(this.assetViewer ? "Smaller viewer" : "Larger viewer", () => { this.assetViewer = !this.assetViewer; this.applyAssetViewerMode(); this.renderDetail(); }, "ng-button"),
      button("Download", () => { const a = document.createElement("a"); a.href = asset.download_url; a.download = asset.name; document.body.appendChild(a); a.click(); a.remove(); }, "ng-button"),
    );
    if (asset.prompt) actions.appendChild(button("Use prompt", () => this.useAssetPrompt(asset), "ng-primary"));
    actions.appendChild(button("Copy post kit", () => this.copyAssetPostKit(asset), "ng-button"));
    wrap.appendChild(actions);

    if (asset.prompt) { const block = el("div", "ng-prompt-block"); block.append(el("h3", "", "Prompt"), el("pre", "ng-prompt", asset.prompt)); wrap.appendChild(block); }
    if (asset.negative) { const block = el("div", "ng-prompt-block"); block.append(el("h3", "", "Negative prompt"), el("pre", "ng-prompt", asset.negative)); wrap.appendChild(block); }

    // Resources used for this generation (like the Discover tab)
    if (Array.isArray(asset.resources) && asset.resources.length) {
      const block = el("div", "ng-prompt-block");
      block.appendChild(el("h3", "", "Generation resources"));
      const list = el("div", "ng-resource-list");
      // Repaint thumbnails once, only while the local index is still warming.
      // Prompt-type rows can never match a local file, so an unmatched row
      // alone must NOT trigger a repaint or the detail re-renders forever.
      const poolsReady = [this.localItems.loras, this.localItems.checkpoints, this.localItems.unet].every(Boolean);
      let needsLocalIndex = false;
      for (const resource of asset.resources) {
        // show the file name, not a raw output-relative path; same row
        // style as the Discover/Photos resource lists.
        const label = resource.name ? String(resource.name).split(/[/\\]/).pop() : (resource.modelVersionId || resource.modelId || "resource");
        const matched = this.findLocalResource({ ...resource, name: label });
        if (!matched && !poolsReady) needsLocalIndex = true;
        const row = el("button", "ng-resource ng-resource-click ng-resource-row", "");
        row.type = "button";
        row.title = `Add ${label} to a stacker${matched ? " (installed)" : ""}`;
        const meta = [resource.type, resource.weight != null ? `weight ${resource.weight}` : "", matched ? "installed" : "", resource.modelVersionId ? `v${resource.modelVersionId}` : "", resource.modelId ? `m${resource.modelId}` : ""].filter(Boolean).join(" · ");
        const bodyR = el("div", "ng-resource-row-body");
        bodyR.append(el("span", "", label), el("small", "", meta));
        row.append(this.resThumb(label, matched?.preview_url), bodyR);
        const copyBtn = document.createElement("button");
        copyBtn.type = "button";
        copyBtn.className = "ng-resource-copy";
        copyBtn.textContent = "⧉";
        copyBtn.title = "Copy for Civitai post";
        copyBtn.setAttribute("aria-label", `Copy ${label} for Civitai post`);
        copyBtn.addEventListener("click", async (event) => {
          event.stopPropagation();
          const ok = await this.copyText(this.postKitResourceLine(resource, label, this.findLocalResource({ ...resource, name: label })));
          this.setStatus(ok ? "Resource copied for Civitai post" : "Copy failed", !ok);
        });
        row.append(copyBtn, el("span", "ng-resource-link", "→ Stack"));
        row.addEventListener("click", () => this.addAssetResourceToStack({ ...resource, name: label }));
        list.appendChild(row);
      }
      block.appendChild(list);
      wrap.appendChild(block);
      // Local index may still be warming when the detail first paints (rows
      // then show placeholders). Repaint once it lands so thumbnails appear.
      if (needsLocalIndex) {
        this.ensureAllLocal().then(() => {
          if (this.selected.asset && this.selected.asset.relative_path === asset.relative_path) this.renderDetail();
        }).catch(() => {});
      }
    }

    const manage = el("div", "ng-download-box");
    manage.append(
      button("Move to folder…", () => this.moveAsset(asset), "ng-button"),
      button("Delete asset", async () => {
        if (!window.confirm(`Delete ${asset.name} from your output folder?`)) return;
        try { await postJson("/illustrious/gallery/assets/delete", { name: asset.relative_path }); this.selected.asset = null; await this.loadAssets(true); this.setStatus("Deleted asset"); }
        catch (error) { this.setStatus(String(error?.message || error), true); }
      }, "ng-danger"),
    );
    wrap.appendChild(manage);

    const reuse = el("div", "ng-download-box");
    reuse.appendChild(button("Reuse for new generation", () => this.reuseAsset(asset), "ng-button"));
    wrap.appendChild(reuse);

    // mini stackers (LoRA + prompt): live stacks on the combined node.
    wrap.appendChild(this.renderStackPanel());
    wrap.appendChild(this.renderMiniPromptStack());
    return wrap;
  }

  moveAsset(asset) {
    const wrap = el("div", "ng-move-panel ng-section");
    const sub = el("input", "ng-input ng-mini-input");
    sub.type = "text"; sub.placeholder = "destination folder (relative to output), blank = root"; sub.value = asset.folder || "";
    const tree = this.buildAssetFolderTree();
    const go = button("Move", async () => {
      try {
        const data = await postJson("/illustrious/gallery/assets/move", { name: asset.relative_path, dest_folder: sub.value.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "") });
        this.selected.asset = null; await this.loadAssets(true); this.setStatus(`Moved to ${data.dest_folder || "root"}`);
      } catch (error) { this.setStatus(String(error?.message || error), true); }
    }, "ng-primary ng-btn-slim");
    const cancel = button("Cancel", () => {
      const existing = this.detail?.querySelector(".ng-move-panel");
      if (existing) existing.remove();
    }, "ng-mini ng-btn-slim");
    const moveActions = el("div", "ng-download-actions");
    moveActions.append(go, cancel);
    wrap.append(el("hr", "ng-divider"), el("label", "ng-field-label", "Move to folder"), tree, sub, moveActions);
    const existing = this.detail?.querySelector(".ng-move-panel");
    if (existing) existing.replaceWith(wrap); else this.detail?.appendChild(wrap);
    wrap.hidden = false;
  }

  useAssetPrompt(asset) {
    const api = window.__illPromptStackAPI;
    if (typeof api?.pushStackEntry === "function") {
      const target = (window.app?.graph?._nodes || []).find((n) => n?.type === "IllustriousPromptStacker" || n?.type === "IllustriousCombinedStacker" || n?.type === "IllustriousFullStacker");
      if (target) { api.pushStackEntry(target, { id: `asset-${asset.relative_path}`, name: asset.name, text: asset.prompt, on: true }); this.setStatus("Prompt added to stack"); return; }
    }
    navigator.clipboard?.writeText(asset.prompt).catch(() => {});
    this.setStatus("Prompt copied (add an Illustrious Prompt Stacker node to add it directly)");
  }

  reuseAsset(asset) {
    if (asset.prompt) this.useAssetPrompt(asset);
    this.setStatus(`Reusing ${asset.name}: prompt${asset.prompt ? " added" : " copied"}; reference the asset in your workflow.`);
  }

  postKitResourceLine(resource, label, matched) {
    const modelId = String(matched?.model_id || resource.modelId || "");
    const versionId = String(matched?.version_id || resource.modelVersionId || "");
    const meta = [resource.type, resource.weight != null ? `weight ${resource.weight}` : "", matched ? "installed" : ""].filter(Boolean).join(" · ");
    const head = `- ${label}${meta ? ` (${meta})` : ""}`;
    if (modelId) return `${head}\n  https://civitai.com/models/${modelId}${versionId ? `?modelVersionId=${versionId}` : ""}`;
    return `${head} — local file, add manually on Civitai`;
  }

  async copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (_) {
      try {
        const area = document.createElement("textarea");
        area.value = text;
        document.body.appendChild(area);
        area.select();
        const ok = document.execCommand("copy");
        area.remove();
        return ok;
      } catch (_) {
        return false;
      }
    }
  }

  async copyAssetPostKit(asset) {
    // Civitai has no upload API, so posting stays manual — but everything the
    // post form does NOT autofill (prompt, negative, exact resources) is
    // packaged here. Upload the file on Civitai first (sampler/seed/steps
    // fill themselves in), then paste this and + Resource each link below.
    const lines = [];
    if (asset.prompt) lines.push("Prompt:", String(asset.prompt).trim(), "");
    if (asset.negative) lines.push("Negative prompt:", String(asset.negative).trim(), "");
    const usable = (asset.resources || []).filter((r) => String(r.type || "").toLowerCase() !== "prompt");
    if (usable.length) {
      lines.push("Resources:");
      for (const resource of usable) {
        const label = resource.name ? String(resource.name).split(/[/\\]/).pop() : "resource";
        lines.push(this.postKitResourceLine(resource, label, this.findLocalResource({ ...resource, name: label })));
      }
    }
    const text = lines.join("\n").trim();
    if (!text) {
      this.setStatus("Nothing to copy yet", true);
      return;
    }
    const ok = await this.copyText(text);
    this.setStatus(ok ? "Post kit copied — paste prompt, then + Resource each link on Civitai" : "Copy failed", !ok);
  }

  // "fit the stackers" — clicking a generation resource re-adds it.
  addAssetResourceToStack(resource) {
    const api = window.__illGalleryAPI;
    const type = String(resource.type || "").toLowerCase();
    const name = resource.name || "";
    // find a canvas stacker to target
    const target = (window.app?.graph?._nodes || []).find((n) => n?.type === "IllustriousLoraGallery" || n?.type === "IllustriousCombinedStacker" || n?.type === "IllustriousFullStacker");
    if (!target) { this.setStatus("Add an Illustrious LoRA Gallery / Combined node first", true); return; }
    // LoRA/checkpoint/unet models -> LoRA/model stack (match local install)
    const local = this.findLocalResource(resource);
    if (local || type === "lora" || type === "checkpoint" || type === "unet") {
      const added = api?.addStackItem?.(target, {
        name: local?.name || name,
        strength_model: resource.weight ?? 1,
        strength_clip: resource.weight ?? 1,
        trigger_loaded: true,
      });
      // `added===false` here usually means already in the stack; don't show an error.
      const dup = !added && (target.__illStack || []).some((e) => String(e.name).replace(/\\/g, "/").toLowerCase() === String(local?.name || name).replace(/\\/g, "/").toLowerCase());
      this.setStatus(added ? `Added ${name} to stack` : dup ? `${name} is already in the stack` : `Could not add ${name}`, false);
      return;
    }
    // prompt resources -> prompt stacker (combined)
    const text = String(resource.text || name || "");
    window.__illPromptStackAPI?.pushStackEntry?.(target, { id: `asset-res-${name}-${text.slice(0, 24)}`, name, text, on: true });
    this.setStatus(`Added ${name}`);
  }

  favoriteItemForAsset(asset) {
    return {
      key: `asset:local:${asset.relative_path}`,
      asset_kind: "asset", source: "local", name: asset.name, creator: "", base_model: "", type: asset.kind,
      preview_url: asset.kind === "image" ? asset.url : "",
      local: { relative_path: asset.relative_path, root_kind: "asset", filename: asset.name },
      asset,
    };
  }

  favoriteForAsset(asset) {
    return (this.favoriteStore.items || []).find((f) => f.asset_kind === "asset" && f.local?.relative_path === asset.relative_path);
  }

  buildAssetFolderTree() {
    const host = el("div", "ng-folder-tree");
    const folders = this.assetFolders || [];
    const children = new Map();
    for (const path of folders) {
      const slash = path.lastIndexOf("/");
      const parent = slash >= 0 ? path.slice(0, slash) : "";
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(path);
    }
    for (const list of children.values()) list.sort((a, b) => a.localeCompare(b));
    const expanded = this.assetExpandedFolders || {};
    const current = this.assetFolder || "";
    const mk = (path, label, active) => {
      const b = el("button", `ng-folder${active ? " active" : ""}`, label);
      b.type = "button"; b.title = path || "(root)";
      b.addEventListener("click", () => { this.assetFolder = path; this.persist(); this.loadAssets(true); });
      return b;
    };
    const renderNode = (path, depth) => {
      const kids = children.get(path) || [];
      const hasChildren = kids.length > 0;
      const isExpanded = expanded[path] === true;
      const row = el("div", "ng-folder-row"); row.style.paddingLeft = `${8 + depth * 12}px`;
      const caret = el("button", `ng-folder-caret${hasChildren ? "" : " leaf"}`, hasChildren ? (isExpanded ? "▾" : "▸") : "");
      caret.type = "button"; caret.tabIndex = hasChildren ? 0 : -1;
      caret.addEventListener("click", (event) => { event.stopPropagation(); if (!hasChildren) return; expanded[path] = !isExpanded; this.renderSidebar(); });
      row.append(caret, mk(path, path.split("/").pop(), current === path));
      host.appendChild(row);
      if (hasChildren && isExpanded) for (const child of kids) renderNode(child, depth + 1);
    };
    host.appendChild(mk("", "(root)", !current));
    for (const top of children.get("") || []) renderNode(top, 0);
    return host;
  }

  renderFavoriteDetail(item) {
    if (item.model && item.source === "remote") {
      const wrap = this.renderModelDetail(item.model);
      const controls = el("div", "ng-favorite-controls");
      controls.append(
        this.favoriteFolderSelect(item),
        button("Remove favorite", () => this.toggleFavorite(item, true), "ng-button"),
      );
      wrap.appendChild(controls);
      return wrap;
    }
    const asset = this.favoriteLocalAsset(item);
    if (asset) {
      const kind = String(item.local?.root_kind || this.kind);
      const wrap = this.renderLocalDetail(asset, kind);
      wrap.appendChild(button("Remove favorite", () => this.toggleFavorite(item, true), "ng-button"));
      return wrap;
    }
    const wrap = el("div", "ng-detail-scroll");
    wrap.append(el("h2", "", item.name || "Untitled"), el("p", "ng-note", item.creator || ""));
    wrap.appendChild(button("Remove favorite", () => this.toggleFavorite(item, true), "ng-button"));
    return wrap;
  }

  // Fork parity: save a photo's prompt into the saved-prompt library with a
  // title + prompt group (uses shared __illPromptStackAPI.postAction).
  async savePhotoPromptToLibrary(photo) {
    const form = document.querySelector(".ng-detail .ng-save-prompt-form");
    const titleInput = form?.querySelector('input[name="ng-save-title"]');
    const groupSelect = form?.querySelector('select[name="ng-save-group"]');
    const newGroupInput = form?.querySelector('input[name="ng-save-new-group"]');
    const status = form?.querySelector(".ng-save-status");
    const api = window.__illPromptStackAPI;
    if (typeof api?.postAction !== "function") {
      if (status) status.textContent = "Prompt library unavailable";
      else this.setStatus("Prompt library unavailable", true);
      return;
    }
    const title = String(titleInput?.value || "").trim();
    if (!title) {
      if (status) status.textContent = "Type a title first";
      return;
    }
    if (status) status.textContent = "Saving…";
    try {
      let groupId = String(groupSelect?.value || "");
      const newGroup = String(newGroupInput?.value || "").trim();
      if (newGroup) {
        await api.postAction({ action: "add_group", name: newGroup, parent: "" });
        const reloaded = await api.getLibrary(true);
        groupId = String((reloaded?.groups || []).find((g) => String(g.name).toLowerCase() === newGroup.toLowerCase())?.id || "");
      }
      await api.postAction({ action: "add_prompt", name: title, text: photo.prompt, group: groupId, tags: [] });
      await api.reloadLibrary?.(true);
      this.savePromptFor = null;
      this.renderDetail();
      this.setStatus(`Saved “${title}” to the prompt library`);
    } catch (error) {
      if (status) status.textContent = String(error?.message || error);
      else this.setStatus(String(error?.message || error), true);
    }
  }

  renderSavePromptForm(photo) {
    // Inline save-to-library form (no window.prompt popups).
    const api = window.__illPromptStackAPI;
    const form = el("div", "ng-save-prompt-form");
    const title = el("input", "ng-input ng-mini-input");
    title.type = "text"; title.name = "ng-save-title";
    title.placeholder = "Title for saved prompt";
    title.value = `@${photo.username || "photo"} ${photo.id || ""}`.trim();
    const group = el("select", "ng-select ng-mini-select");
    group.name = "ng-save-group";
    group.appendChild(new Option("All / no group", ""));
    const fresh = el("input", "ng-input ng-mini-input");
    fresh.type = "text"; fresh.name = "ng-save-new-group";
    fresh.placeholder = "or new group name";
    const status = el("span", "ng-note ng-save-status", "");
    const row = el("div", "ng-download-box");
    const save = button("Save prompt", () => this.savePhotoPromptToLibrary(photo), "ng-primary");
    const cancel = button("Cancel", () => { this.savePromptFor = null; this.renderDetail(); }, "ng-button");
    row.append(save, cancel, status);
    form.append(
      el("label", "ng-field-label", "Title"),
      title,
      el("label", "ng-field-label", "Prompt group"),
      group,
      fresh,
      row,
    );
    // Fill groups without rebuilding (keeps the typed title).
    if (typeof api?.getLibrary === "function") {
      api.getLibrary(false).then((lib) => {
        if (!group.isConnected) return;
        for (const g of lib?.groups || []) {
          if (!g?.id) continue;
          group.appendChild(new Option(String(g.name || "group"), String(g.id)));
        }
      }).catch(() => {});
    }
    return form;
  }

  renderMiniPromptStack() {
    // Mini prompt stacker: shows the canvas prompt stack so Use prompt visibly fills it in.
    const target = this.promptTargetNode();
    const stack = Array.isArray(target?.__illPromptStack) ? target.__illPromptStack : [];
    const headText = `Prompt stack · ${stack.filter((item) => item?.on !== false).length} enabled`;
    if (!target) {
      const panel = el("div", "ng-stack-panel");
      panel.appendChild(el("div", "ng-stack-head", headText));
      panel.appendChild(el("div", "ng-note", "Add an Illustrious Prompt Stacker or Combined Stack Builder to use prompts."));
      return panel;
    }
    if (!stack.length) {
      const panel = el("div", "ng-stack-panel");
      panel.appendChild(el("div", "ng-stack-head", headText));
      panel.appendChild(el("div", "ng-note", "No prompts stacked yet. Use prompt adds this photo's prompt here."));
      return panel;
    }
    const { panel, body: promptSectionBody } = this.stackSection(headText);
    const api = window.__illPromptStackAPI;
    const write = () => {
      try {
        const widget = api?.stackWidget?.(target);
        if (widget) widget.value = JSON.stringify(stack);
        target.setDirtyCanvas?.(true, true);
        if (["IllustriousCombinedStacker", "IllustriousFullStacker"].includes(target.type)) window.__illGalleryAPI?.refreshPromptStack?.(target);
      } catch { /* keep the entry; canvas syncs on next interaction */ }
    };
    stack.forEach((item, index) => {
      const row = el("div", "ng-stack-row ng-prompt-row-edit");
      const enabled = el("input");
      enabled.type = "checkbox";
      enabled.checked = item?.on !== false;
      enabled.title = "Include this prompt";
      enabled.addEventListener("change", () => { item.on = enabled.checked; write(); this.renderDetail(); });
      const route = button(item?.neg ? "neg" : "pos", () => { item.neg = !item.neg; write(); this.renderDetail(); }, "ng-mini");
      route.title = item?.neg ? "Sends to the neg_prompt output (click for positive)" : "Sends to the prompt output (click for negative)";
      const body = el("div", "ng-stack-row-body");
      const name = el("input", "ng-stack-prompt-name");
      name.type = "text";
      name.value = item?.name || "prompt";
      name.placeholder = "prompt name";
      name.addEventListener("input", () => { item.name = name.value; write(); });
      const text = el("textarea", "ng-stack-prompt-text");
      text.rows = 2;
      text.value = item?.text || "";
      text.placeholder = "prompt text";
      text.addEventListener("input", () => { item.text = text.value; write(); });
      body.append(name, text);
      row.append(enabled, route, body);
      const order = el("div", "ng-stack-order");
      const up = button("▲", () => { if (index <= 0) return; const [it] = stack.splice(index, 1); stack.splice(index - 1, 0, it); write(); this.renderDetail(); }, "ng-mini");
      up.title = "Move up"; up.disabled = index === 0;
      const down = button("▼", () => { if (index >= stack.length - 1) return; const [it] = stack.splice(index, 1); stack.splice(index + 1, 0, it); write(); this.renderDetail(); }, "ng-mini");
      down.title = "Move down"; down.disabled = index === stack.length - 1;
      order.append(up, down);
      row.appendChild(order);
      row.appendChild(button("×", () => { stack.splice(index, 1); write(); this.renderDetail(); }, "ng-mini"));
      promptSectionBody.appendChild(row);
    });
    return panel;
  }

  // Compact saved-prompt browser (Prompt Builder) for the Photos detail pane.
  renderMiniPromptLibrary() {
    const api = window.__illPromptStackAPI;
    const panel = el("div", "ng-stack-panel");
    panel.appendChild(el("div", "ng-stack-head", "Prompt Builder"));
    if (typeof api?.getLibrary !== "function") {
      panel.appendChild(el("div", "ng-note", "Prompt library unavailable."));
      return panel;
    }
    if (!this._miniLib) this._miniLib = { expanded: {}, editId: null, showNew: null, query: "", groups: [], prompts: [], loaded: false };
    const state = this._miniLib;
    const bar = el("div", "ng-photo-actions");
    const toggleLabel = state.showLibrary === false ? "Show Prompt Builder" : "Hide Prompt Builder";
    const toggle = button(toggleLabel, () => { state.showLibrary = state.showLibrary === false ? true : false; this.renderDetail(); }, "ng-mini");
    const refresh = button("Refresh", async () => {
      try { const lib = await api.getLibrary(true); state.groups = lib?.groups || []; state.prompts = lib?.prompts || []; state.loaded = true; }
      catch { state.loaded = true; }
      this.renderDetail();
    }, "ng-mini");
    const newPrompt = button("New prompt", () => { state.showNew = state.showNew === "prompt" ? null : "prompt"; state.editId = null; this.renderDetail(); }, "ng-mini");
    const newGroup = button("New group", () => { state.showNew = state.showNew === "group" ? null : "group"; state.editId = null; this.renderDetail(); }, "ng-mini");
    const count = el("span", "ng-note", state.loaded ? `${state.prompts.length} saved` : "");
    bar.append(toggle, refresh, newPrompt, newGroup, count);
    panel.appendChild(bar);
    if (state.showLibrary === false) return panel;
    const filter = el("input", "ng-input ng-mini-input");
    filter.type = "search";
    filter.placeholder = "Filter saved prompts";
    filter.value = state.query;
    filter.addEventListener("input", () => { state.query = filter.value; this.renderMiniLibList(panel.querySelector(".ng-mini-lib-list"), state); });
    panel.appendChild(filter);
    if (state.showNew === "prompt") panel.appendChild(this.renderMiniLibPromptForm(null, state));
    if (state.showNew === "group") panel.appendChild(this.renderMiniLibGroupForm(null, state));
    const list = el("div", "ng-mini-lib-list");
    panel.appendChild(list);
    this.renderMiniLibList(list, state);
    if (!state.loaded) {
      // Force a fresh fetch on first open (cache may be empty; force=false
      // would still fetch, but be explicit so the list reliably populates).
      api.getLibrary(true).then((lib) => {
        state.groups = lib?.groups || [];
        state.prompts = lib?.prompts || [];
        state.loaded = true;
        if (panel.isConnected) this.renderDetail();
      }).catch(() => { state.loaded = true; });
    }
    return panel;
  }

  renderMiniLibList(host, state) {
    if (!host) return;
    const api = window.__illPromptStackAPI;
    host.replaceChildren();
    const query = String(state.query || "").trim().toLowerCase();
    const groupPath = (group) => {
      const names = [];
      const seen = new Set();
      let current = group;
      while (current && !seen.has(current.id)) {
        seen.add(current.id);
        names.unshift(current.name);
        current = (state.groups || []).find((g) => g.id === current.parent);
      }
      return names.join(" / ");
    };
    const matches = (prompt) => {
      if (!query) return true;
      const group = (state.groups || []).find((g) => g.id === prompt.group);
      return [prompt.name, prompt.text, ...(prompt.tags || []), group ? groupPath(group) : ""].join(" ").toLowerCase().includes(query);
    };
    const promptRow = (prompt, path) => {
      const wrap = el("div", "ill-prompt-tree-row ill-prompt-editable");
      const add = el("button", "ill-prompt-tree-prompt", `${prompt.name}${path ? `  ·  ${path}` : ""}`);
      add.type = "button";
      add.title = prompt.text || prompt.name;
      add.addEventListener("click", () => {
        const target = this.promptTargetNode();
        if (!target || typeof api?.pushStackEntry !== "function") { this.setStatus("Add a Prompt Stacker or Combined node first", true); return; }
        const ok = api.pushStackEntry(target, { id: prompt.id, name: prompt.name, text: prompt.text, on: true });
        if (["IllustriousCombinedStacker", "IllustriousFullStacker"].includes(target.type)) window.__illGalleryAPI?.refreshPromptStack?.(target);
        this.setStatus(ok ? `Added “${prompt.name}” to the prompt stack` : "Could not add that prompt", !ok);
        this.renderDetail();
      });
      const edit = button("✎", () => { state.editId = state.editId === prompt.id ? null : prompt.id; state.showNew = null; this.renderDetail(); }, "ill-folder-expand");
      edit.title = "Edit saved prompt";
      wrap.append(add, edit);
      host.appendChild(wrap);
      if (state.editId === prompt.id) host.appendChild(this.renderMiniLibPromptForm(prompt, state));
    };
    const drawGroups = (parentId, depth) => {
      const groups = (state.groups || [])
        .filter((g) => String(g.parent || "") === String(parentId || ""))
        .sort((a, b) => String(a.name).localeCompare(String(b.name), undefined, { sensitivity: "base" }));
      for (const group of groups) {
        const row = el("div", "ill-prompt-tree-row");
        row.style.paddingLeft = `${Math.min(depth, 4) * 10}px`;
        const kids = (state.groups || []).some((g) => g.parent === group.id);
        const direct = (state.prompts || []).filter((p) => String(p.group || "") === String(group.id)).length;
        const expand = button(state.expanded[group.id] ? "▾" : "▸", () => { state.expanded[group.id] = !state.expanded[group.id]; this.renderDetail(); }, "ill-folder-expand");
        if (!kids && !direct) expand.style.visibility = "hidden";
        const select = button(`${group.name} (${direct})`, () => { state.expanded[group.id] = !state.expanded[group.id]; this.renderDetail(); }, "ill-prompt-tree-group");
        select.title = groupPath(group);
        const rename = button("✎", () => { state.renameId = state.renameId === group.id ? null : group.id; state.showNew = null; this.renderDetail(); }, "ill-folder-expand");
        rename.title = "Rename group";
        const del = button("×", async () => {
          if (!window.confirm(`Delete group "${group.name}"? Its prompts move up one level.`)) return;
          try { await api.postAction({ action: "delete_group", id: group.id }); await api.reloadLibrary?.(true); const lib = await api.getLibrary(true); state.groups = lib?.groups || []; state.prompts = lib?.prompts || []; }
          catch (error) { this.setStatus(String(error?.message || error), true); }
          this.renderDetail();
        }, "ill-folder-expand");
        del.title = "Delete group";
        row.append(expand, select, rename, del);
        host.appendChild(row);
        if (state.renameId === group.id) host.appendChild(this.renderMiniLibGroupForm(group, state));
        if (state.expanded[group.id]) {
          for (const prompt of (state.prompts || []).filter((p) => String(p.group || "") === String(group.id) && matches(p))) promptRow(prompt, "");
          drawGroups(group.id, depth + 1);
        }
      }
    };
    for (const prompt of (state.prompts || []).filter((p) => !p.group && matches(p))) promptRow(prompt, "");
    drawGroups("", 0);
    if (!host.childElementCount) host.appendChild(el("div", "ng-note", state.loaded ? "No saved prompts match this filter." : "Loading saved prompts…"));
  }

  renderMiniLibPromptForm(existing, state) {
    const api = window.__illPromptStackAPI;
    const form = el("div", "ill-prompt-edit-form");
    const name = el("input", "ng-input ng-mini-input");
    name.type = "text"; name.placeholder = "Name"; name.value = existing?.name || "";
    const text = el("textarea", "ng-input");
    text.rows = 2; text.placeholder = "Prompt text"; text.value = existing?.text || "";
    const tags = el("input", "ng-input ng-mini-input");
    tags.type = "text"; tags.placeholder = "Tags, separated by commas";
    tags.value = Array.isArray(existing?.tags) ? existing.tags.join(", ") : "";
    const status = el("span", "ng-note");
    const row = el("div", "ng-row-save");
    const save = button(existing ? "Save" : "Add", async () => {
      if (!name.value.trim() || !text.value.trim()) { status.textContent = "Name and text are required"; return; }
      const tagList = tags.value.split(",").map((t) => t.trim()).filter(Boolean);
      try {
        if (existing) await api.postAction({ action: "update_prompt", id: existing.id, name: name.value.trim() || existing.name, text: text.value.trim(), group: existing.group || "", tags: tagList });
        else {
          const openGroup = Object.keys(state.expanded || {}).find((id) => state.expanded[id]);
          await api.postAction({ action: "add_prompt", name: name.value.trim(), text: text.value.trim(), group: openGroup || "", tags: tagList });
        }
        await api.reloadLibrary?.(true);
        const lib = await api.getLibrary(true);
        state.groups = lib?.groups || []; state.prompts = lib?.prompts || [];
        state.editId = null; state.showNew = null;
        this.renderDetail();
      } catch (error) { status.textContent = String(error?.message || error); }
    }, "ng-mini");
    const cancel = button("Cancel", () => { state.editId = null; state.showNew = null; this.renderDetail(); }, "ng-mini");
    row.append(save, cancel, status);
    form.append(name, text, tags, row);
    if (existing) {
      const del = button("Delete", async () => {
        if (!window.confirm(`Delete saved prompt "${existing.name}"?`)) return;
        try { await api.postAction({ action: "delete_prompt", id: existing.id }); await api.reloadLibrary?.(true); const lib = await api.getLibrary(true); state.groups = lib?.groups || []; state.prompts = lib?.prompts || []; state.editId = null; this.renderDetail(); }
        catch (error) { status.textContent = String(error?.message || error); }
      }, "ng-mini");
      row.appendChild(del);
    }
    return form;
  }

  renderMiniLibGroupForm(existing, state) {
    const api = window.__illPromptStackAPI;
    const form = el("div", "ill-prompt-edit-form");
    const name = el("input", "ng-input ng-mini-input");
    name.type = "text"; name.placeholder = "Group name"; name.value = existing?.name || "";
    const status = el("span", "ng-note");
    const row = el("div", "ng-row-save");
    const save = button(existing ? "Save" : "Add", async () => {
      if (!name.value.trim()) { status.textContent = "Type a group name"; return; }
      try {
        if (existing) await api.postAction({ action: "rename_group", id: existing.id, name: name.value.trim() });
        else await api.postAction({ action: "add_group", name: name.value.trim(), parent: "" });
        await api.reloadLibrary?.(true);
        const lib = await api.getLibrary(true);
        state.groups = lib?.groups || []; state.prompts = lib?.prompts || [];
        state.renameId = null; state.showNew = null;
        this.renderDetail();
      } catch (error) { status.textContent = String(error?.message || error); }
    }, "ng-mini");
    const cancel = button("Cancel", () => { state.renameId = null; state.showNew = null; this.renderDetail(); }, "ng-mini");
    row.append(save, cancel, status);
    form.append(name, row);
    return form;
  }

  renderPhotoDetail(photo) {
    const wrap = el("div", "ng-detail-scroll");
    const media = el("div", "ng-detail-media");
    const blurred = this.photoBlurred(photo);
    if (photo.type === "video" && !blurred) {
      const video = document.createElement("video");
      video.controls = true;
      video.playsInline = true;
      video.preload = "metadata";
      video.poster = photoThumb(photo, 700);
      video.src = photo.url;
      media.appendChild(video);
    } else {
      const img = el("img");
      img.alt = "";
      img.src = photoThumb(photo, 700);
      if (blurred) img.classList.add("blurred");
      media.appendChild(img);
      if (blurred) {
        const reveal = button("Reveal", () => {
          this.revealed.add(String(photo.id));
          this.renderDetail();
        }, "ng-reveal");
        media.appendChild(reveal);
      }
    }
    wrap.appendChild(media);

    const head = el("div", "ng-detail-head");
    const heading = el("div");
    heading.append(el("h2", "", `@${photo.username || "Civitai"}`), el("p", "", [photo.baseModel, photo.model].filter(Boolean).join(" · ")));
    head.append(heading);
    wrap.appendChild(head);

    const facts = el("div", "ng-facts");
    for (const text of [LEVELS.find((level) => level.bit === Number(photo.browsingLevel))?.label, photo.size, photo.sampler, photo.steps ? `${photo.steps} steps` : "", photo.cfg ? `CFG ${photo.cfg}` : ""].filter(Boolean)) {
      facts.appendChild(el("span", "ng-fact", text));
    }
    wrap.appendChild(facts);

    const actions = el("div", "ng-photo-actions");
    actions.append(
      button("Use prompt", () => this.usePhotoPrompt(photo), "ng-primary"),
      button("Add resources", () => this.addPhotoResources(photo), "ng-button"),
      button("Copy prompt", () => this.copyPhotoPrompt(photo), "ng-button"),
      ...(photo.prompt ? [button(this.savePromptFor === String(photo.id) ? "Hide save form" : "Save prompt to library", () => {
        this.savePromptFor = this.savePromptFor === String(photo.id) ? null : String(photo.id);
        this.renderDetail();
      }, "ng-button")] : []),
      button("Mute creator", () => this.muteCreator(photo.username), "ng-button"),
      ...(photo.pageUrl ? [button("Open on Civitai", () => window.open(civitaiRed(photo.pageUrl), "_blank", "noopener"), "ng-button")] : []),
    );
    wrap.appendChild(actions);

    if (photo.prompt) {
      const block = el("div", "ng-prompt-block");
      block.append(el("h3", "", "Prompt"), el("pre", "ng-prompt", photo.prompt));
      wrap.appendChild(block);
    }
    if (this.savePromptFor === String(photo.id) && photo.prompt) {
      wrap.appendChild(this.renderSavePromptForm(photo));
    }
    if (photo.negative) {
      const block = el("div", "ng-prompt-block");
      block.append(el("h3", "", "Negative prompt"), el("pre", "ng-prompt", photo.negative));
      wrap.appendChild(block);
    }
    if (Array.isArray(photo.resources) && photo.resources.length) {
      const block = el("div", "ng-prompt-block");
      block.appendChild(el("h3", "", "Generation resources"));
      if (this.photoResourceLoadingId === String(photo.id)) block.appendChild(el("p", "ng-note", "Loading resource details…"));
      const list = el("div", "ng-resource-list");
      for (const resource of photo.resources) {
        const versionId = String(resource.modelVersionId || "");
        const resolved = (this.photoResourceDetails || {})[versionId] || {};
        const resourceType = String(resource.type || "").toLowerCase();
        const supported = Boolean(resolved.model_id) && ["checkpoint", "lora", "locon", "lycoris"].includes(String(resolved.model_type || resourceType).toLowerCase());
        const label = resolved.model_name
          ? `${resolved.model_name}${resolved.version_name ? ` · ${resolved.version_name}` : ""}`
          : resource.name || (versionId ? `${resource.type || "Model"} · version ${versionId}` : `model ${resource.modelId || ""}`) || "resource";
        const matched = this.findLocalResource(resource);
        const thumbUrl = matched?.preview_url || resolved.preview_url || "";
        if (!supported) {
          const row = el("div", "ng-resource is-static ng-resource-row");
          const meta = [resource.type, resource.weight != null ? `weight ${resource.weight}` : "", matched ? "installed" : "", versionId ? `v${versionId}` : ""].filter(Boolean).join(" · ");
          const bodyR = el("div", "ng-resource-row-body");
          bodyR.append(el("span", "", label), el("small", "", meta));
          row.append(this.resThumb(label, thumbUrl), bodyR);
          list.appendChild(row);
          continue;
        }
        // link back into Discover: open the exact model + version
        const row = el("button", "ng-resource ng-resource-click ng-resource-row", "");
        row.type = "button";
        row.title = `Open ${resolved.model_name || label} in Discover`;
        const meta = [resolved.model_type || resource.type, resource.weight != null ? `weight ${resource.weight}` : "", matched ? "installed" : "", versionId ? `v${versionId}` : ""].filter(Boolean).join(" · ");
        const bodyR = el("div", "ng-resource-row-body");
        bodyR.append(el("span", "", label), el("small", "", meta));
        row.append(this.resThumb(label, thumbUrl), bodyR, el("span", "ng-resource-link", "→ Discover"));
        row.addEventListener("click", () => this.openPhotoResourceInDiscover(resource));
        list.appendChild(row);
      }
      block.appendChild(list);
      wrap.appendChild(block);
    } else if (photo.postId || photo.post_id) {
      const block = el("div", "ng-prompt-block");
      block.appendChild(el("h3", "", "Generation resources"));
      block.appendChild(el("p", "ng-note", "Civitai did not provide exact linked resources for this image."));
      if (photo.baseModel) block.appendChild(button(`Browse ${photo.baseModel} checkpoints`, () => { this.query = ""; this.baseModel = photo.baseModel; this.persist(); this.setView("discover"); }, "ng-button"));
      wrap.appendChild(block);
    } else if (photo.baseModel) {
      const block = el("div", "ng-prompt-block");
      block.appendChild(el("h3", "", "Generation resources"));
      block.appendChild(el("p", "ng-note", "Civitai did not provide exact linked resources for this image."));
      block.appendChild(button(`Browse ${photo.baseModel} checkpoints`, () => { this.query = ""; this.baseModel = photo.baseModel; this.persist(); this.setView("discover"); }, "ng-button"));
      wrap.appendChild(block);
    }
    // Mini stackers: LoRA stack fills in via Add resources, prompt stack via Use prompt.
    wrap.appendChild(this.renderStackPanel());
    wrap.appendChild(this.renderMiniPromptStack());
    wrap.appendChild(this.renderMiniPromptLibrary());
    return wrap;
  }

  // Collapsible mini-stacker section shell (head toggle + body).
  stackSection(title) {
    const panel = el("div", "ng-stack-panel");
    const head = el("button", "ng-stack-head ng-stack-toggle", "");
    head.type = "button";
    const label = el("span", "", title);
    const caret = el("span", "ng-stack-caret", "▾");
    head.append(label, caret);
    head.title = "Collapse section";
    const body = el("div", "ng-stack-body");
    head.addEventListener("click", () => {
      body.hidden = !body.hidden;
      caret.textContent = body.hidden ? "▸" : "▾";
      head.title = body.hidden ? "Expand section" : "Collapse section";
    });
    panel.append(head, body);
    return { panel, body };
  }

  renderStackPanel(emptyOnly = false) {
    const stack = this.stackForNode();
    const headText = `Live LoRA stack · ${stack.filter((item) => item.on !== false).length} enabled`;
    if (!stack.length) {
      const panel = el("div", "ng-stack-panel");
      panel.appendChild(el("div", "ng-stack-head", headText));
      panel.appendChild(el("div", "ng-note", emptyOnly ? "Add LoRAs to this stack from the LoRA tab." : "No LoRAs stacked yet."));
      return panel;
    }
    const { panel, body: sectionBody } = this.stackSection(headText);
    stack.forEach((item, index) => {
      const row = el("div", "ng-stack-row ng-stack-row-edit");
      const enabled = el("input");
      enabled.type = "checkbox";
      enabled.checked = item.on !== false;
      enabled.title = "Apply this LoRA";
      enabled.addEventListener("change", () => {
        window.__illGalleryAPI?.updateStackItem?.(this.stackNode(), item.name, { on: enabled.checked });
        this.renderDetail();
      });
      const thumb = el("img", "ng-stack-thumb");
      thumb.alt = "";
      thumb.loading = "lazy";
      thumb.src = `/illustrious/preview?kind=loras&name=${encodeURIComponent(item.name)}`;
      thumb.addEventListener("error", () => thumb.remove());
      const body = el("div", "ng-stack-row-body");
      body.appendChild(el("div", "ng-stack-name", fileLabel(item.name).replace(/\.safetensors$/i, "")));
      const strengths = el("div", "ng-stack-strengths");
      for (const [key, label] of [["strength_model", "model"], ["strength_clip", "clip"]]) {
        const range = el("input", "ng-strength-range");
        range.type = "range"; range.min = "-2"; range.max = "2"; range.step = "0.05";
        range.value = String(item[key] ?? 1);
        range.title = `${label} strength`;
        const number = el("input", "ng-strength");
        number.type = "number"; number.min = "-10"; number.max = "10"; number.step = "0.05";
        number.value = String(item[key] ?? 1);
        number.title = label === "model" ? "Model strength" : "Clip strength";
        const setBoth = (raw) => {
          const next = Number(raw);
          if (!Number.isFinite(next)) return;
          number.value = String(next);
          range.value = String(Math.max(-2, Math.min(2, next)));
          window.__illGalleryAPI?.updateStackItem?.(this.stackNode(), item.name, { [key]: next });
        };
        range.addEventListener("input", () => setBoth(range.value));
        number.addEventListener("change", () => setBoth(number.value));
        const wrap = el("label", "ng-stack-strength", `${label} `);
        wrap.append(range, number);
        strengths.appendChild(wrap);
      }
      body.appendChild(strengths);
      const trigToggle = button(item.trigger ? "Triggers ▾" : "Triggers", () => {
        trigPanel.hidden = !trigPanel.hidden;
        trigToggle.textContent = trigPanel.hidden ? "Triggers" : "Triggers ▾";
      }, "ng-mini");
      trigToggle.title = "Edit trigger words sent out the activation output";
      body.appendChild(trigToggle);
      row.append(enabled, thumb, body);
      const order = el("div", "ng-stack-order");
      const up = button("▲", () => this.moveLoRaItem(item.name, -1), "ng-mini");
      up.title = "Move up"; up.disabled = index === 0;
      const down = button("▼", () => this.moveLoRaItem(item.name, 1), "ng-mini");
      down.title = "Move down"; down.disabled = index === stack.length - 1;
      order.append(up, down);
      row.appendChild(order);
      row.appendChild(button("×", () => {
        window.__illGalleryAPI?.removeStackItem?.(this.stackNode(), item.name);
        this.renderDetail();
      }, "ng-mini"));
      sectionBody.appendChild(row);
      const trigPanel = this.renderLoRaTriggerEditor(item);
      trigPanel.hidden = true;
      sectionBody.appendChild(trigPanel);
    });
    return panel;
  }

  moveLoRaItem(name, delta) {
    const node = this.stackNode();
    const stack = node?.__illStack;
    if (!node || !Array.isArray(stack)) return;
    const index = stack.findIndex((item) => String(item?.name || "").toLowerCase() === String(name || "").toLowerCase());
    const next = index + delta;
    if (index < 0 || next < 0 || next >= stack.length) return;
    const [item] = stack.splice(index, 1);
    stack.splice(next, 0, item);
    window.__illGalleryAPI?.commitStack?.(node);
    this.renderDetail();
  }

  // Compact per-row trigger editor (presets stored via /illustrious/trigger).
  renderLoRaTriggerEditor(item) {
    const panel = el("div", "ng-trigger-editor");
    const preset = el("select", "ng-select ng-mini-select");
    preset.appendChild(new Option("default (original)", "default"));
    preset.value = item.preset || "default";
    const ta = el("textarea", "ng-input ng-trigger-text");
    ta.rows = 2;
    ta.value = item.trigger || "";
    ta.placeholder = "Trigger words sent out the activation output";
    ta.addEventListener("input", () => {
      item.trigger = ta.value;
      item.trigger_loaded = true;
      window.__illGalleryAPI?.updateStackItem?.(this.stackNode(), item.name, { trigger: ta.value, trigger_loaded: true });
    });
    const nameInput = el("input", "ng-input ng-mini-input");
    nameInput.type = "text";
    nameInput.placeholder = "name for a new trigger";
    const status = el("span", "ng-note");
    const fill = (presets, active) => {
      preset.replaceChildren();
      const list = presets?.length ? presets : [{ name: "default", text: ta.value }];
      for (const p of list) preset.appendChild(new Option(p.name === "default" ? "default (original)" : p.name, p.name));
      if (active && [...preset.options].some((o) => o.value === active)) preset.value = active;
    };
    const post = async (action, presetName) => {
      status.textContent = "Saving…";
      try {
        const data = await postJson("/illustrious/trigger", { kind: "loras", name: item.name, action, preset: presetName, activation_text: ta.value });
        if (data?.error) throw new Error(data.error);
        fill(data.presets || data.triggers || [], data.active || data.active_trigger || presetName);
        if (data.activation_text != null) {
          ta.value = data.activation_text;
          item.trigger = data.activation_text;
        }
        item.preset = data.active || data.active_trigger || presetName;
        item.trigger_loaded = true;
        window.__illGalleryAPI?.updateStackItem?.(this.stackNode(), item.name, { trigger: item.trigger, preset: item.preset, trigger_loaded: true });
        status.textContent = action === "add" ? `Added ${item.preset}. default is unchanged` : action === "update" ? `Updated ${item.preset}` : `Using ${item.preset}`;
      } catch (error) { status.textContent = String(error?.message || error); }
    };
    preset.addEventListener("change", () => {
      const sel = preset.value;
      item.preset = sel;
      window.__illGalleryAPI?.updateStackItem?.(this.stackNode(), item.name, { preset: sel });
      void post("select", sel);
    });
    const row = el("div", "ng-trigger-actions");
    const addBtn = button("Add", async () => {
      const name = nameInput.value.trim();
      if (!name) { status.textContent = "Type a name, then Add"; return; }
      await post("add", name);
      nameInput.value = "";
    }, "ng-mini");
    const updateBtn = button("Update", () => post("update", preset.value), "ng-mini");
    row.append(nameInput, addBtn, updateBtn, status);
    panel.append(preset, ta, row);
    // Hydrate presets + tags without wiping the live trigger text.
    getJson(`/illustrious/info?kind=loras&name=${encodeURIComponent(item.name)}`).then((data) => {
      if (!panel.isConnected) return;
      fill(data?.triggers || [], data?.active_trigger || item.preset || "default");
      if (!item.trigger_loaded && !item.trigger && data?.activation_text) {
        ta.value = data.activation_text;
        item.trigger = data.activation_text;
        item.preset = data.active_trigger || "default";
        item.trigger_loaded = true;
        preset.value = item.preset;
      }
      const tags = Array.isArray(data?.tags) ? data.tags.filter(Boolean) : [];
      if (tags.length) {
        const useTags = button(`Add tags to trigger`, () => {
          const current = ta.value.trim();
          const additions = tags.filter((t) => !current.toLowerCase().includes(String(t).toLowerCase()));
          if (additions.length) ta.value = [current, ...additions].filter(Boolean).join(", ");
          item.trigger = ta.value;
          item.trigger_loaded = true;
          window.__illGalleryAPI?.updateStackItem?.(this.stackNode(), item.name, { trigger: ta.value, trigger_loaded: true });
          status.textContent = additions.length ? `Added ${additions.length} Civitai tags; use Add or Update to save` : "Civitai tags are already in the trigger";
        }, "ng-mini");
        row.appendChild(useTags);
      }
    }).catch(() => {});
    return panel;
  }

  favoriteFolderSelect(item) {
    const wrap = el("label", "ng-field-label");
    wrap.append(el("span", "", "Folder"));
    const select = el("select", "ng-select");
    select.appendChild(new Option("Unfiled", ""));
    for (const folder of this.favoriteStore.folders || []) select.appendChild(new Option(folder.name, folder.id));
    select.value = item.folder_id || "";
    select.addEventListener("change", async () => {
      try {
        await postJson("/illustrious/gallery/favorites", { action: "move", key: item.key, folder_id: select.value });
        await this.loadFavorites(true);
      } catch (error) {
        this.setStatus(String(error?.message || error), true);
      }
    });
    wrap.appendChild(select);
    return wrap;
  }

  // ---------------------------------------------------------------- filters

  filteredLocalItems() {
    // Heal a folder selection that doesn't exist in this kind (e.g. picked
    // under LoRAs, then switched to Checkpoints): fall back to All instead
    // of showing an empty grid. Only heals once the kind's index has loaded
    // (null = still loading) so a slow scan can't wipe a valid selection.
    const loaded = Array.isArray(this.localItems[this.kind]);
    if (loaded && this.localFolder && this.localFolder !== "/") {
      const wanted = this.localFolder;
      const exists = this.currentLocalItems().some((item) => item.folder === wanted || String(item.folder || "").startsWith(`${wanted}/`));
      if (!exists) {
        this.localFolder = "";
        this.localFolders = this.localFolders || {};
        this.localFolders[this.kind] = "";
        this.persist();
      }
    }
    const query = this.query.trim().toLowerCase();
    const folder = this.localFolder === "/" ? "" : this.localFolder;
    return this.currentLocalItems().filter((item) => {
      const name = `${item.model_name || ""} ${item.label || ""} ${item.name || ""}`.toLowerCase();
      if (query && !name.includes(query)) return false;
      if (folder && item.folder !== folder && !String(item.folder || "").startsWith(`${folder}/`)) return false;
      if (this.localFolder === "/" && item.folder) return false;
      if (this.localBase && String(item.base_model || "").toLowerCase() !== this.localBase.toLowerCase()) return false;
      if (this.localTag && !(item.tags || []).some((tag) => String(tag).toLowerCase() === this.localTag.toLowerCase())) return false;
      return true;
    });
  }

  filteredFavorites() {
    const query = this.query.trim().toLowerCase();
    return (this.favoriteStore.items || []).filter((item) => {
      if (this.kind === "unet") {
        if (item.type !== "unet") return false;
      } else if (this.kind === "checkpoints") {
        if (item.asset_kind !== "checkpoint" || item.type === "unet") return false;
      } else if (item.asset_kind !== "lora") {
        return false;
      }
      if (this.favoriteFolder === "__unfiled" && item.folder_id) return false;
      if (this.favoriteFolder && this.favoriteFolder !== "__unfiled" && item.folder_id !== this.favoriteFolder) return false;
      if (!query) return true;
      return `${item.name || ""} ${item.creator || ""} ${item.base_model || ""}`.toLowerCase().includes(query);
    });
  }

  visiblePhotos() {
    const mask = levelMask(this.levels);
    const query = this.query.trim().toLowerCase();
    const filtered = this.photoItems.filter((photo) => {
      const level = Number(photo.browsingLevel) || 0;
      if (level & 32) return false;
      if (level && (!mask || !(level & mask))) return false;
      if (this.photoBase && String(photo.baseModel || "").toLowerCase() !== this.photoBase.toLowerCase()) return false;
      if (this.hideVideos && String(photo.type || "").toLowerCase() === "video") return false;
      if (this.mutedCreators.some((name) => name.toLowerCase() === String(photo.username || "").toLowerCase())) return false;
      if (query && !`${photo.username || ""} ${photo.prompt || ""} ${photo.baseModel || ""}`.toLowerCase().includes(query)) return false;
      return true;
    });
    // also honor explicit media filter + videos-first ordering
    let out = filtered;
    if (this.photoMedia) out = out.filter((photo) => String(photo.type || "image").toLowerCase() === this.photoMedia);
    if (this.photoGroupVideos) {
      out = [...out].sort((a, b) => Number(String(b.type || "").toLowerCase() === "video") - Number(String(a.type || "").toLowerCase() === "video"));
    }
    return out;
  }

  resetFilters() {
    this.query = "";
    this.baseModel = "";
    this.category = "";
    this.tag = "";
    this.localBase = "";
    this.localTag = "";
    this.localFolder = "";
    this.localFolders = {};
    this.photoBase = "";
    this.hideInstalled = false;
    this.hideEarlyAccess = false;
    this.hideVideos = false;
    this.favoriteFolder = "";
    this.levels = this.settings?.allow_nsfw ? LEVELS.map((level) => level.bit) : [1, 2];
    this.persist();
    this.render();
    this.loadView(true);
  }

  currentLocalItems() {
    return this.localItems[this.kind] || [];
  }

  photoBlurred(photo) {
    // Fork parity: blur when photo is NSFW (or in a sensitive level), not just by level.
    const sensitive = photo.nsfw === true || photo.nsfwLevel === true || Number(photo.browsingLevel) >= 4;
    return this.photoBlur !== false && sensitive && !this.revealed.has(String(photo.id));
  }

  favoriteFolderName() {
    if (!this.favoriteFolder || this.favoriteFolder === "__unfiled") return this.favoriteFolder ? "Unfiled" : "";
    return (this.favoriteStore.folders || []).find((folder) => folder.id === this.favoriteFolder)?.name || "";
  }

  // ---------------------------------------------------------------- favorites

  favoriteForModel(model) {
    const id = String(model?.id ?? "");
    if (!id) return null;
    return (this.favoriteStore.items || []).find((item) => item.source === "remote" && String(item.model_id || item.model?.id) === id) || null;
  }

  favoriteForLocal(item) {
    if (!item) return null;
    return (this.favoriteStore.items || []).find((favorite) => {
      if (favorite.source !== "local") return false;
      const local = favorite.local || {};
      return (item.model_id && String(local.model_id || favorite.model_id) === String(item.model_id))
        || String(local.relative_path || local.filename || "").toLowerCase() === String(item.name || "").toLowerCase();
    }) || null;
  }

  favoriteLocalAsset(item) {
    const local = item?.local || {};
    const path = String(local.relative_path || local.filename || "").toLowerCase();
    if (!path) return null;
    const cached = [...(this.localItems.loras || []), ...(this.localItems.checkpoints || []), ...(this.localItems.unet || [])];
    return cached.find((entry) => String(entry.name || "").toLowerCase() === path) || null;
  }

  favoriteItemForModel(model) {
    const version = versionOf(model, 0);
    const file = primaryFile(version, 0);
    return {
      asset_kind: modelTypeIsLora(model) ? "lora" : "checkpoint",
      source: "remote",
      model_id: String(model.id || ""),
      version_id: String(version.id || ""),
      name: model.name || "Untitled",
      creator: model.creator?.username || "",
      base_model: version.baseModel || "",
      type: model.type || "",
      preview_url: modelImage(model, 450),
      civitai_url: model.id ? `https://civitai.red/models/${model.id}` : "",
      model,
    };
  }

  favoriteItemForLocal(item, kind = this.kind) {
    return {
      asset_kind: kind === "loras" ? "lora" : "checkpoint",
      source: "local",
      model_id: String(item.model_id || ""),
      version_id: String(item.version_id || ""),
      name: item.model_name || item.label,
      creator: item.creator || "",
      base_model: item.base_model || "",
      type: kind,
      preview_url: item.preview_url || "",
      local: {
        model_id: String(item.model_id || ""),
        version_id: String(item.version_id || ""),
        root_kind: kind,
        relative_path: item.name,
        filename: fileLabel(item.name),
      },
    };
  }

  async toggleFavorite(item, currentlyFavorite) {
    if (!item) return;
    try {
      if (currentlyFavorite) {
        const key = (this.favoriteStore.items || []).find((entry) => entry.key === item.key
          || (entry.source === "remote" && item.model_id && String(entry.model_id) === String(item.model_id) && entry.asset_kind === item.asset_kind)
          || (entry.source === "local" && entry.local?.relative_path && item.local?.relative_path && entry.local.relative_path === item.local.relative_path))?.key;
        if (!key) return;
        const data = await postJson("/illustrious/gallery/favorites", { action: "remove", key });
        this.favoriteStore = { folders: data.folders || [], items: data.items || [] };
      } else {
        const data = await postJson("/illustrious/gallery/favorites", { action: "add", item });
        this.favoriteStore = { folders: data.folders || [], items: data.items || [] };
      }
      this.renderResults();
      this.renderDetail();
      this.renderSidebar();
      this.renderChips();
      this.setStatus(currentlyFavorite ? "Removed from favorites" : "Added to favorites");
    } catch (error) {
      this.setStatus(String(error?.message || error), true);
    }
  }

  async createFavoriteFolder() {
    const name = window.prompt("Folder name");
    if (!name) return;
    try {
      const data = await postJson("/illustrious/gallery/favorites", { action: "folder_create", name });
      this.favoriteStore = { folders: data.folders || [], items: data.items || [] };
      this.render();
    } catch (error) {
      this.setStatus(String(error?.message || error), true);
    }
  }

  async renameFavoriteFolder() {
    const folder = (this.favoriteStore.folders || []).find((entry) => entry.id === this.favoriteFolder);
    if (!folder) return;
    const name = window.prompt("Folder name", folder.name);
    if (!name) return;
    try {
      const data = await postJson("/illustrious/gallery/favorites", { action: "folder_rename", id: folder.id, name });
      this.favoriteStore = { folders: data.folders || [], items: data.items || [] };
      this.render();
    } catch (error) {
      this.setStatus(String(error?.message || error), true);
    }
  }

  async deleteFavoriteFolder() {
    if (!this.favoriteFolder || ["", "__unfiled"].includes(this.favoriteFolder)) return;
    if (!window.confirm("Delete this folder? Its favorites stay, unfiled.")) return;
    try {
      const data = await postJson("/illustrious/gallery/favorites", { action: "folder_delete", id: this.favoriteFolder });
      this.favoriteStore = { folders: data.folders || [], items: data.items || [] };
      this.favoriteFolder = "";
      this.persist();
      this.render();
    } catch (error) {
      this.setStatus(String(error?.message || error), true);
    }
  }

  // ---------------------------------------------------------------- actions

  stackNode() {
    if (["IllustriousLoraGallery", "IllustriousCombinedStacker", "IllustriousFullStacker"].includes(this.node?.type)) return this.node;
    const found = (app.graph?._nodes || []).find((node) => ["IllustriousLoraGallery", "IllustriousCombinedStacker", "IllustriousFullStacker"].includes(node?.type));
    return found || this.node;
  }

  stackForNode() {
    return window.__illGalleryAPI?.getStack?.(this.stackNode()) || [];
  }

  addLocalToStack(item) {
    const target = this.stackNode();
    const added = window.__illGalleryAPI?.addStackItem?.(target, {
      name: item.name,
      strength_model: 1,
      strength_clip: 1,
      trigger: item.activation_text || "",
      trigger_loaded: true,
    });
    this.setStatus(added ? "Added to stack" : "That model is already in the stack", !added);
    this.renderDetail();
  }

  // Download location control: pick model root + optional subfolder.
  // Download path editor (fork-style layout, clean-room): breadcrumb preview
  // with Hide/Customize toggle; Type / Base Model / Category / Filename;
  // absolute folder override + hint; resolved path; folder tree + new folder.
  dlAutoKind(model) {
    return modelTypeIsLora(model) ? "loras" : this.kind === "unet" ? "unet" : "checkpoints";
  }

  dlEffKind(model) {
    return this.dlType || this.dlAutoKind(model);
  }

  dlEffRoot(model) {
    const kind = this.dlEffKind(model);
    return this.settings?.roots?.[kind] || "";
  }

  dlClean(value) {
    return String(value || "").replace(/\\/g, "/").split("/").map((p) => p.trim()).filter(Boolean).join("/");
  }

  dlEffSub() {
    return this.dlClean([this.dlBase, this.dlCategory, this.downloadSubfolder].filter(Boolean).join("/"));
  }

  dlFileName(file) {
    const custom = String(this.dlFile || "").trim().replace(/\\/g, "/").split("/").pop();
    return custom || String(file?.name || "civitai_model.safetensors");
  }

  // Folders of localItems are relative to the scanned model root, while the
  // download root can be a deeper folder (e.g. .../Stablediffusion/1xl):
  // relativize so picking a tree folder never duplicates path segments.
  dlRelativize(folder, root) {
    const f = this.dlClean(folder).split("/").filter(Boolean);
    const r = this.dlClean(root).split("/").filter(Boolean);
    if (!f.length || !r.length) return f.join("/");
    let strip = 0;
    for (let k = Math.min(f.length, r.length); k > 0; k -= 1) {
      if (r.slice(-k).join("/").toLowerCase() === f.slice(0, k).join("/").toLowerCase()) { strip = k; break; }
    }
    return f.slice(strip).join("/");
  }

  dlResolved(model, file) {
    const kind = this.dlEffKind(model);
    const abs = String(this.dlAbs || "").trim();
    const root = abs || this.dlEffRoot(model) || `<${kind} root>`;
    const sub = this.dlEffSub();
    const name = this.dlFileName(file);
    return { kind, root, sub, name, full: `${root}${sub ? `/${sub}` : ""}/${name}`.replace(/\/+/g, "/") };
  }

  updateDownloadTarget(model, file, targetEl) {
    if (!targetEl) return;
    targetEl.textContent = `→ ${this.dlResolved(model, file).full}`;
  }

  buildDownloadLocation(model, version, file) {
    const autoKind = this.dlAutoKind(model);
    // normalize any previously stored subfolder against the current root
    const normRoot = this.dlEffRoot(model);
    const normSub = this.dlRelativize(this.downloadSubfolder, normRoot);
    if (normSub !== this.dlClean(this.downloadSubfolder)) {
      this.downloadSubfolder = normSub;
      this.persist();
    }
    const wrap = el("div", "ng-download-loc");
    const preview = el("div", "ng-path-summary-row");
    const previewMain = el("div", "ng-path-summary-main");
    const previewIcon = el("span", "ng-path-folder-icon", "📁");
    const previewText = el("span", "ng-path-summary-text", "");
    previewMain.append(previewIcon, previewText);
    const toggle = el("button", "ng-path-toggle-btn", "");
    toggle.type = "button";
    const syncToggle = () => {
      toggle.replaceChildren(
        el("span", "", this.dlPathOpen ? "Hide path options" : "Customize path"),
        el("i", "", this.dlPathOpen ? "▴" : "▾"),
      );
      toggle.setAttribute("aria-expanded", String(this.dlPathOpen));
    };
    syncToggle();
    toggle.addEventListener("click", () => { this.dlPathOpen = !this.dlPathOpen; syncToggle(); editor.hidden = !this.dlPathOpen; });
    preview.append(previewMain, toggle);
    wrap.appendChild(preview);

    const editor = el("div", "ng-path-editor");
    editor.hidden = !this.dlPathOpen;
    const grid = el("div", "ng-path-grid");
    const typeField = el("label", "ng-path-field", "Type");
    const typeSelect = el("select", "ng-select ng-path-small");
    for (const [value, label] of [["loras", "LoRA"], ["checkpoints", "Checkpoint"], ["unet", "UNet"]]) typeSelect.appendChild(new Option(label, value));
    typeSelect.value = this.dlEffKind(model);
    typeSelect.addEventListener("change", () => { this.dlType = typeSelect.value === autoKind ? "" : typeSelect.value; this.refreshDownloadLocation(model, version, file); });
    typeField.appendChild(typeSelect);
    const baseField = el("label", "ng-path-field", "Base Model");
    const baseInput = el("input", "ng-input ng-path-small");
    baseInput.type = "text"; baseInput.placeholder = "Pony"; baseInput.value = this.dlBase || "";
    baseInput.addEventListener("input", () => { this.dlBase = baseInput.value.trim(); this.persist(); this.refreshDownloadPreview(model, file); });
    baseField.appendChild(baseInput);
    const catField = el("label", "ng-path-field", "Category");
    const catInput = el("input", "ng-input ng-path-small");
    catInput.type = "text"; catInput.placeholder = "sexy"; catInput.value = this.dlCategory || "";
    catInput.addEventListener("input", () => { this.dlCategory = catInput.value.trim(); this.persist(); this.refreshDownloadPreview(model, file); });
    catField.appendChild(catInput);
    const fileField = el("label", "ng-path-field", "Filename");
    const fileInput = el("input", "ng-input ng-path-small");
    fileInput.type = "text"; fileInput.placeholder = String(file?.name || ""); fileInput.value = this.dlFile || "";
    fileInput.addEventListener("input", () => { this.dlFile = fileInput.value; this.refreshDownloadPreview(model, file); });
    fileField.appendChild(fileInput);
    grid.append(typeField, baseField, catField, fileField);
    editor.appendChild(grid);

    const absField = el("label", "ng-path-field ng-path-full", "Save to folder (absolute path, optional)");
    const absInput = el("input", "ng-input ng-path-small");
    absInput.type = "text"; absInput.placeholder = this.dlEffRoot(model) || ""; absInput.value = this.dlAbs || "";
    absInput.addEventListener("input", () => { this.dlAbs = absInput.value.trim(); this.refreshDownloadPreview(model, file); this.renderDownloadFolderTree(tree, model, file); });
    absField.appendChild(absInput);
    editor.appendChild(absField);
    editor.appendChild(el("p", "ng-hint", "When set, the file is saved directly in this folder and the base model / category fields are ignored. The folder must already exist on disk."));

    // Folder tree picker + inline new folder (Electron-safe, no prompt()).
    const tree = el("div", "ng-dl-folder-tree");
    const newRow = el("div", "ng-new-folder-row");
    const newInput = el("input", "ng-input ng-path-small");
    newInput.type = "text"; newInput.placeholder = "New folder name";
    const newBtn = el("button", "ng-mini", "＋ New folder");
    newBtn.type = "button";
    newBtn.addEventListener("click", async () => {
      const name = this.dlClean(newInput.value);
      if (!name || name.includes("/")) { this.setStatus("Type a single folder name first", true); return; }
      const eff = this.dlResolved(model, file);
      const next = this.dlClean([eff.sub, name].filter(Boolean).join("/"));
      try {
        await postJson("/illustrious/gallery/mkdir", { kind: eff.kind, subfolder: next, ...(eff.root && !eff.root.startsWith("<") ? { target_root: eff.root, root: eff.root } : {}) });
        this.downloadSubfolder = this.dlClean([this.downloadSubfolder, name].filter(Boolean).join("/"));
        this.persist();
        newInput.value = "";
        await this.loadLocal(true).catch(() => {});
        this.renderDownloadFolderTree(tree, model, file);
        this.refreshDownloadPreview(model, file);
        this.setStatus(`Created folder ${next}`);
      } catch (error) { this.setStatus(String(error?.message || error), true); }
    });
    newRow.append(newInput, newBtn);
    editor.append(newRow, tree);
    wrap.appendChild(editor);

    wrap.appendChild(editor);
    // Initial paint directly (wrap may not be attached yet, so the scoped
    // refresh helper would find nothing).
    const initial = this.dlResolved(model, file).full;
    previewText.textContent = initial;
    previewMain.title = initial;
    this.renderDownloadFolderTree(tree, model, file);
    return wrap;
  }

  refreshDownloadPreview(model, file) {
    const scope = document.querySelector(".ng-detail-scroll");
    const text = scope?.querySelector(".ng-path-summary-text");
    const full = this.dlResolved(model, file).full;
    if (text) { text.textContent = full; text.parentElement.title = full; }
  }

  refreshDownloadLocation(model, version, file) {
    // Rebuild the path section so kind/root changes re-relativize the tree.
    const scroll = document.querySelector(".ng-detail-scroll");
    const old = scroll?.querySelector(".ng-download-loc");
    if (!old) return;
    const fresh = this.buildDownloadLocation(model, version, file);
    old.replaceWith(fresh);
  }

  // Folder tree for moving a local model; selecting a folder sets destination.
  renderMoveFolderTree(host, kind, item, subInput, targetEl, onPick) {
    if (!host) return;
    const items = this.localItems?.[kind] || [];
    const set = new Set();
    for (const it of items) {
      const parts = String(it.folder || "").split("/").filter(Boolean);
      let p = "";
      for (const part of parts) { p = p ? `${p}/${part}` : part; set.add(p); }
    }
    const current = (subInput?.value || "").replace(/\\/g, "/").replace(/\/+$/g, "");
    if (current) { const parts = current.split("/").filter(Boolean); let p = ""; for (const part of parts) { p = p ? `${p}/${part}` : part; set.add(p); } }
    if (!this.moveExpandedFolders) this.moveExpandedFolders = {};
    const children = new Map();
    for (const path of set) {
      const slash = path.lastIndexOf("/");
      const parent = slash >= 0 ? path.slice(0, slash) : "";
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(path);
    }
    for (const list of children.values()) list.sort((a, b) => a.localeCompare(b));
    const expanded = this.moveExpandedFolders;
    host.replaceChildren();
    const mkSelect = (path, label, active) => {
      const b = el("button", `ng-dl-folder${active ? " active" : ""}`, label);
      b.type = "button";
      b.title = path || "(root)";
      b.addEventListener("click", () => {
        if (subInput) subInput.value = path;
        if (targetEl) targetEl.textContent = `→ ${path || "model root"}`;
        host.querySelectorAll(".ng-dl-folder").forEach((n) => n.classList.remove("active"));
        b.classList.add("active");
        if (onPick) onPick(path);
        else this.renderMoveFolderTree(host, kind, item, subInput, targetEl);
      });
      return b;
    };
    const renderNode = (path, depth) => {
      const kids = children.get(path) || [];
      const hasChildren = kids.length > 0;
      const isExpanded = expanded[path] === true;
      const row = el("div", "ng-dl-folder-row");
      row.style.paddingLeft = `${6 + depth * 12}px`;
      const caret = el("button", `ng-folder-caret${hasChildren ? "" : " leaf"}`, hasChildren ? (isExpanded ? "▾" : "▸") : "");
      caret.type = "button";
      caret.tabIndex = hasChildren ? 0 : -1;
      caret.addEventListener("click", (event) => { event.stopPropagation(); if (!hasChildren) return; expanded[path] = !isExpanded; this.renderMoveFolderTree(host, kind, item, subInput, targetEl, onPick); });
      row.append(caret, mkSelect(path, path.split("/").pop(), current === path));
      host.appendChild(row);
      if (hasChildren && isExpanded) for (const child of kids) renderNode(child, depth + 1);
    };
    host.appendChild(mkSelect("", "(root)", !current));
    for (const top of children.get("") || []) renderNode(top, 0);
  }

  renderDownloadFolderTree(host, model, file) {
    if (!host) return;
    const kind = this.dlEffKind(model);
    const effRoot = (this.dlAbs || "").trim() || this.dlEffRoot(model);
    const items = this.localItems?.[kind] || [];
    const set = new Set();
    for (const it of items) {
      const rel = this.dlRelativize(it.folder, effRoot);
      if (!rel) continue; // the download root itself: already top level
      const parts = rel.split("/").filter(Boolean);
      let p = "";
      for (const part of parts) { p = p ? `${p}/${part}` : part; set.add(p); }
    }
    // include currently-selected subfolder even if not yet on disk
    const current = this.dlClean(this.downloadSubfolder);
    if (current) {
      const parts = current.split("/").filter(Boolean); let p = "";
      for (const part of parts) { p = p ? `${p}/${part}` : part; set.add(p); }
    }
    host.replaceChildren();
    // Collapsible hierarchical tree; default collapsed.
    if (!this.dlExpandedFolders) this.dlExpandedFolders = {};
    const children = new Map();
    for (const path of set) {
      const slash = path.lastIndexOf("/");
      const parent = slash >= 0 ? path.slice(0, slash) : "";
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(path);
    }
    for (const list of children.values()) list.sort((a, b) => a.localeCompare(b));
    const expanded = this.dlExpandedFolders;
    const mkSelect = (path, label, active) => {
      const b = el("button", `ng-dl-folder${active ? " active" : ""}`, label);
      b.type = "button";
      b.title = path || "model root";
      b.addEventListener("click", () => {
        // Clicking the active folder again goes back to the root: the tree
        // itself is top-level, so no separate "(root)" row is needed.
        const next = current === path ? "" : path;
        this.downloadSubfolder = next;
        this.persist();
        this.refreshDownloadPreview(model, file);
        this.renderDownloadFolderTree(host, model, file);
      });
      return b;
    };
    const renderNode = (path, depth) => {
      const kids = children.get(path) || [];
      const hasChildren = kids.length > 0;
      const isExpanded = expanded[path] === true;
      const row = el("div", "ng-dl-folder-row");
      row.style.paddingLeft = `${6 + depth * 12}px`;
      const caret = el("button", `ng-folder-caret${hasChildren ? "" : " leaf"}`, hasChildren ? (isExpanded ? "▾" : "▸") : "");
      caret.type = "button";
      caret.title = isExpanded ? "Collapse" : "Expand";
      caret.tabIndex = hasChildren ? 0 : -1;
      caret.addEventListener("click", (event) => {
        event.stopPropagation();
        if (!hasChildren) return;
        expanded[path] = !isExpanded;
        refresh();
      });
      const labelBtn = mkSelect(path, path.split("/").pop(), current === path);
      row.append(caret, labelBtn);
      host.appendChild(row);
      if (hasChildren && isExpanded) for (const child of kids) renderNode(child, depth + 1);
    };
    // No "(root)" row: the tree itself is top-level (the root); clicking the
    // active folder again clears back to the root.
    for (const top of children.get("") || []) renderNode(top, 0);
  }

  async queueDownload(model, version, file, addToStack) {
    const eff = this.dlResolved(model, file);
    const kind = eff.kind;
    this.setStatus(`Queueing ${model.name || "model"}…`);
    try {
      const outFile = { ...(file || {}), name: eff.name };
      const data = await postJson("/illustrious/gallery/downloads", {
        kind,
        model,
        version,
        file: outFile,
        subfolder: eff.sub,
        ...(!eff.root.startsWith("<") && this.dlAbs ? { root: eff.root, target_root: eff.root } : {}),
      });
      if (addToStack && data.relative_path) {
        const target = this.stackNode();
        const added = window.__illGalleryAPI?.addStackItem?.(target, {
          name: data.relative_path,
          strength_model: 1,
          strength_clip: 1,
          trigger: Array.isArray(version.trainedWords) ? version.trainedWords.join(", ") : "",
          trigger_loaded: true,
        });
        this.setStatus(added ? "Download queued and added to stack" : "Download queued", false);
      } else {
        this.setStatus("Download queued");
      }
      await this.loadDownloads();
      this.renderDetail();
    } catch (error) {
      this.setStatus(String(error?.message || error), true);
    }
  }

  async postDownloadAction(body) {
    try {
      await postJson("/illustrious/gallery/downloads", body);
      await this.loadDownloads();
    } catch (error) {
      this.setStatus(String(error?.message || error), true);
    }
  }

  findLocalResource(resource) {
    const name = normalizeName(resource.name || "");
    const versionId = String(resource.modelVersionId || "");
    const pools = [this.localItems.loras, this.localItems.checkpoints, this.localItems.unet];
    if (pools.some((pool) => !pool)) this.ensureAllLocal().catch(() => {});
    for (const pool of pools) {
      const hit = (pool || []).find((item) => {
        if (versionId && String(item.version_id || "") === versionId) return true;
        if (!name) return false;
        return normalizeName(item.label) === name
          || normalizeName(item.model_name) === name
          || normalizeName(item.name) === name
          || normalizeName(item.name).includes(name)
          || name.includes(normalizeName(item.label));
      });
      if (hit) return hit;
    }
    return null;
  }

  // Fork parity: resolve + cache photo resource names, then open the exact model.
  async loadPhotoResourceDetails(photo) {
    const photoId = String(photo?.id || "");
    let resources = Array.isArray(photo?.resources) ? photo.resources : [];
    if (!resources.length && (photo?.postId || photo?.post_id)) {
      const postId = String(photo.postId || photo.post_id);
      this.photoResourceLoadingId = photoId;
      this.renderDetail();
      try {
        const linked = await getJson(`/illustrious/gallery/post-resources?post_id=${encodeURIComponent(postId)}`);
        if (Array.isArray(linked?.resources) && linked.resources.length) {
          photo.resources = linked.resources;
          resources = photo.resources;
        }
      } catch { /* keep whatever we have */ }
    }
    const missing = resources
      .map((item) => String(item?.modelVersionId || ""))
      .filter((id) => /^\d+$/.test(id) && !(this.photoResourceDetails || {})[id]);
    if (!missing.length) {
      if (String(this.selected.photo?.id || "") === photoId && this.photoResourceLoadingId === photoId) {
        this.photoResourceLoadingId = "";
        this.renderDetail();
      }
      return;
    }
    this.photoResourceLoadingId = photoId;
    this.renderDetail();
    await Promise.all(missing.map(async (id) => {
      try {
        const data = await getJson(`/illustrious/gallery/photo-resource?id=${encodeURIComponent(id)}`);
        if (data?.resource) this.photoResourceDetails[id] = data.resource;
      } catch { /* leave unresolved; numbers-only label remains */ }
    }));
    if (String(this.selected.photo?.id || "") === photoId) {
      this.photoResourceLoadingId = "";
      this.renderDetail();
    }
  }

  selectPhoto(photo) {
    this.selected.photo = photo;
    this.savePromptFor = null;
    this.renderResults();
    this.renderDetail();
    if (photo) void this.loadPhotoResourceDetails(photo);
  }

  // Mini-card thumbnail for a generation resource: local preview when the
  // model is installed, otherwise an initial-letter placeholder.
  resThumb(label, previewUrl) {
    if (previewUrl) {
      const img = el("img", "ng-stack-thumb");
      img.alt = "";
      img.loading = "lazy";
      img.src = previewUrl;
      img.addEventListener("error", () => img.replaceWith(el("div", "ng-card-placeholder ng-stack-thumb", String(label || "?").slice(0, 1).toUpperCase())));
      return img;
    }
    return el("div", "ng-card-placeholder ng-stack-thumb", String(label || "?").slice(0, 1).toUpperCase());
  }

  // Fork parity: open a photo's generation resource in Discover (exact model).
  async openPhotoResourceInDiscover(resource) {
    const versionId = String(resource.modelVersionId || "");
    let resolved = (this.photoResourceDetails || {})[versionId];
    if (!resolved && /^\d+$/.test(versionId)) {
      this.setStatus(`Resolving Civitai version ${versionId}…`);
      try {
        const data = await getJson(`/illustrious/gallery/photo-resource?id=${encodeURIComponent(versionId)}`);
        if (data?.resource) {
          resolved = data.resource;
          this.photoResourceDetails[versionId] = resolved;
        }
      } catch { /* fall through to name search */ }
    }
    if (!resolved?.model_id) {
      // No exact model: fall back to a Discover name search (never a raw number).
      const name = resource.name || resolved?.model_name || "";
      const local = this.findLocalResource(resource);
      this.query = name || local?.name || resolved?.model_name || "";
      this.setView("discover");
      if (this.query && this.view === "discover") this.loadDiscover(true);
      this.setStatus(this.query ? `Searching Discover for ${this.query}` : "Civitai did not provide a model for this resource", !this.query);
      return;
    }
    // Open the exact model + version in Discover.
    this.setStatus(`Opening ${resolved.model_name || resolved.model_id} in Discover…`);
    try {
      const data = await getJson(`/illustrious/gallery/model-version?id=${encodeURIComponent(versionId)}`);
      const model = data?.model;
      if (!model?.id) throw new Error("Model not found");
      const versions = Array.isArray(model.modelVersions) ? model.modelVersions : [];
      const index = Math.max(0, versions.findIndex((v) => String(v.id) === String(resolved.version_id || versionId)));
      this.viewQueries = this.viewQueries || {};
      this.query = "";
      this.setView("discover");
      this.kind = /checkpoint/i.test(String(resolved.model_type || "")) ? "checkpoints" : this.kind === "unet" ? "unet" : "loras";
      this.discoverItems = [model];
      this.discoverCursor = "";
      this.selected.model = model;
      this.selected.favorite = null;
      this.selected.local = null;
      this.versionIndex = index;
      this.fileIndex = 0;
      this.persist();
      this.render();
      this.setStatus(`Opened ${resolved.model_name || model.name} in Discover`);
    } catch {
      const name = resource.name || resolved.model_name || "";
      this.query = name;
      this.setView("discover");
      if (this.view === "discover") this.loadDiscover(true);
      this.setStatus(name ? `Searching Discover for ${name}` : "Could not open model in Discover", !name);
    }
  }

  addPhotoResources(photo) {
    const resources = (photo.resources || []).filter((resource) => !resource.type || /lora|locon|dora|lycoris/i.test(String(resource.type)));
    if (!resources.length) {
      this.setStatus("This photo has no LoRA resources", true);
      return;
    }
    let added = 0;
    const missing = [];
    for (const resource of resources) {
      const local = this.findLocalResource(resource);
      if (!local) {
        if (resource.name) missing.push(resource.name);
        continue;
      }
      const weight = Number(resource.weight ?? 1);
      const ok = window.__illGalleryAPI?.addStackItem?.(this.stackNode(), {
        name: local.name,
        strength_model: weight,
        strength_clip: weight,
        trigger: local.activation_text || "",
        trigger_loaded: true,
      });
      if (ok) added += 1;
    }
    this.renderDetail();
    if (added) this.setStatus(`Added ${added} resource${added === 1 ? "" : "s"} to the stack`);
    if (missing.length) {
      this.setStatus(`${missing.length} resource${missing.length === 1 ? "" : "s"} not installed. Searching for ${missing[0]}…`, true);
      this.query = missing[0];
      this.setView("discover");
    } else if (!added) {
      this.setStatus("No matching local resources", true);
    }
  }

  usePhotoPrompt(photo) {
    if (!photo.prompt) {
      this.setStatus("This photo has no prompt", true);
      return;
    }
    const target = this.promptTargetNode();
    if (!target) {
      this.setStatus("Add an Illustrious Prompt Stacker or Combined Stack Builder to the canvas first", true);
      return;
    }
    const pushed = window.__illPromptStackAPI?.pushStackEntry?.(target, {
      id: `civitai-photo-${photo.id}`,
      name: `Civitai photo ${photo.id}`,
      text: photo.prompt,
    });
    this.setStatus(pushed ? "Prompt added to the prompt stack" : "Could not add that prompt", !pushed);
    if (pushed) this.renderDetail();
  }

  copyPhotoPrompt(photo) {
    if (!photo.prompt) return;
    navigator.clipboard?.writeText(photo.prompt).then(
      () => this.setStatus("Prompt copied"),
      () => this.setStatus("Clipboard write failed", true),
    );
  }

  promptTargetNode() {
    if (["IllustriousCombinedStacker", "IllustriousFullStacker"].includes(this.node?.type)) return this.node;
    const nodes = app.graph?._nodes || [];
    const combined = nodes.find((node) => ["IllustriousCombinedStacker", "IllustriousFullStacker"].includes(node?.type));
    if (combined) return combined;
    const stacker = nodes.find((node) => node?.type === "IllustriousPromptStacker");
    if (stacker) return stacker;
    if (this.node?.type === "IllustriousPromptStacker") return this.node;
    return null;
  }

  muteCreator(username) {
    const name = String(username || "").trim();
    if (!name) return;
    if (!this.mutedCreators.some((item) => item.toLowerCase() === name.toLowerCase())) {
      this.mutedCreators.push(name);
      this.persist();
    }
    this.setStatus(`Muted ${name}`);
    this.render();
  }

  // ---------------------------------------------------------------- installed

  // Fork parity (clean-room): early-access / Buzz-unlock detection.
  modelIsEarlyAccess(model) {
    const versions = Array.isArray(model?.modelVersions) ? model.modelVersions : [];
    return versions.some((version) => String(version.availability || "").toLowerCase() === "earlyaccess"
      || version.isEarlyAccess === true
      || (version.earlyAccessDeadline && new Date(version.earlyAccessDeadline).getTime() > Date.now()));
  }

  modelHasDownload(model) {
    const versions = Array.isArray(model?.modelVersions) ? model.modelVersions : [];
    return versions.some((version) => (version.files || []).some((file) => String(file.downloadUrl || file.url || "").startsWith("http")));
  }

  modelInstalled(model) {
    const versions = Array.isArray(model?.modelVersions) ? model.modelVersions : [];
    for (const kind of ["loras", "checkpoints", "unet"]) {
      const items = this.localItems[kind] || [];
      if (!items.length) continue;
      for (const version of versions) {
        if (items.some((item) => String(item.version_id || "") === String(version.id))) return true;
      }
      for (const version of versions) {
        for (const file of version.files || []) {
          const name = baseName(file.name);
          if (name && items.some((item) => baseName(item.name) === name)) return true;
        }
      }
    }
    return false;
  }
}

// ------------------------------------------------------------------ helpers

async function getJson(url) {
  const response = await api.fetchApi(url);
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data?.error || data?.success === false) {
    throw new Error(data?.error || `Request failed (${response.status})`);
  }
  return data;
}

async function postJson(url, body) {
  const response = await api.fetchApi(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data?.success === false || data?.error) {
    throw new Error(data?.error || `Request failed (${response.status})`);
  }
  return data;
}

function ensureStyle() {
  if (document.getElementById("node-gallery-app-style")) return;
  const style = document.createElement("style");
  style.id = "node-gallery-app-style";
  style.textContent = `
    .ng-overlay { position:fixed; inset:0; z-index:9800; padding:18px; background:#05070ac2; color:#e8edf5; font-family:Inter,"Segoe UI",Arial,sans-serif; }
    .ng-overlay * { box-sizing:border-box; }
    .ng-overlay [hidden] { display:none !important; }
    .ng-app { height:100%; min-height:560px; display:grid; grid-template-rows:58px minmax(0,1fr); overflow:hidden; border:1px solid #3a424e; border-radius:12px; background:#111419; box-shadow:0 24px 80px #000c; }
    .ng-topbar { display:flex; align-items:center; gap:16px; padding:0 18px; border-bottom:1px solid #303844; background:#171b22; }
    .ng-brand { display:flex; align-items:center; gap:9px; min-width:180px; font-size:15px; font-weight:750; }
    .ng-brand svg { width:26px; height:26px; color:#66a8ff; }
    .ng-tabs { display:flex; align-items:stretch; height:100%; gap:3px; }
    .ng-tab { display:flex; align-items:center; gap:7px; padding:0 12px; border:0; border-bottom:2px solid transparent; background:transparent; color:#aeb8c6; font-size:12px; cursor:pointer; }
    .ng-tab svg { width:16px; height:16px; }
    .ng-tab:hover { color:#fff; background:#ffffff09; }
    .ng-tab.active { color:#fff; border-bottom-color:#66a8ff; }
    .ng-spacer { flex:1; }
    .ng-icon-button { width:34px; height:34px; border:1px solid #303844; border-radius:8px; background:#202630; color:#d5deeb; font-size:17px; cursor:pointer; }
    .ng-icon-button.active { border-color:#66a8ff; color:#fff; }
    .ng-content { min-height:0; display:grid; grid-template-columns:225px minmax(0,1fr) 365px; }
/* Larger viewer mode: widen the whole detail panel, hide sidebar. */
.ng-overlay.ng-asset-viewer-mode .ng-content { grid-template-columns: minmax(0,1fr) minmax(460px, 52vw); }
.ng-overlay.ng-asset-viewer-mode .ng-sidebar { display:none; }
.ng-overlay.ng-asset-viewer-mode .ng-detail-scroll { padding:14px; }
    .ng-sidebar { min-height:0; overflow:auto; padding:15px 12px; border-right:1px solid #303844; background:#151920; }
    .ng-browse { min-width:0; min-height:0; display:grid; grid-template-rows:auto auto minmax(0,1fr); }
    .ng-toolbar { display:flex; align-items:center; gap:9px; padding:14px 16px 11px; }
    .ng-kind-tabs { display:flex; gap:3px; padding:3px; border:1px solid #303844; border-radius:8px; background:#171c23; }
    .ng-kind { padding:7px 9px; border:0; border-radius:6px; background:transparent; color:#b5bfcc; font-size:11px; cursor:pointer; }
    .ng-kind.active { color:#fff; background:#2b3542; box-shadow:inset 0 0 0 1px #465466; }
    .ng-search { flex:1; min-width:120px; height:38px; padding:0 11px; border:1px solid #394351; border-radius:8px; background:#202630; color:#e8edf5; outline:0; }
    .ng-search:focus, .ng-select:focus, .ng-input:focus { border-color:#66a8ff; }
    .ng-select, .ng-input { width:100%; height:36px; padding:0 9px; border:1px solid #384250; border-radius:7px; background:#202630; color:#e8edf5; outline:0; font-weight:400; }
    .ng-select { font-size:12px; }
    select.ng-mini-select, .ng-select.ng-mini-select { height:30px; padding:0 7px; font-size:11px; font-weight:400; }
    .ng-select option { font-weight:400; }
    .ng-small-select { width:145px; }
    .ng-status { margin-left:auto; color:#9aa5b4; font-size:11px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:250px; }
    .ng-chips { display:flex; align-items:center; gap:6px; flex-wrap:wrap; padding:0 16px 10px; border-bottom:1px solid #303844; }
    .ng-chip { display:flex; align-items:center; gap:6px; padding:5px 8px; border:1px solid #354354; border-radius:6px; background:#1b2b3d; color:#c7e0ff; font-size:11px; }
    .ng-chip-x { border:0; background:none; color:#9fc4f0; cursor:pointer; padding:0; font-size:14px; line-height:1; }
    .ng-results { min-height:0; overflow:auto; padding:14px 16px 24px; }
    .ng-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(168px,1fr)); align-content:start; gap:12px; }
    .ng-card { min-width:0; position:relative; overflow:hidden; border:1px solid #394351; border-radius:9px; background:#1b2028; cursor:pointer; transition:transform .12s,border-color .12s; }
    .ng-card:hover { transform:translateY(-2px); border-color:#638cba; }
    .ng-card.selected { outline:2px solid #66a8ff; }
    .ng-card-art { position:relative; height:185px; overflow:hidden; background:linear-gradient(145deg,#2c4457,#71576a 55%,#28203d); }
    .ng-card-art img { width:100%; height:100%; object-fit:cover; display:block; }
    /* Skip offscreen cards entirely: grids can hold thousands of items and
    decoding every image freezes the tab. Applies to all card grids. */
    .ng-grid > .ng-card, .ng-photo-grid > .ng-photo-card, .ng-asset-grid > .ng-asset-card { content-visibility:auto; contain-intrinsic-size:220px 320px; }
    .ng-card-placeholder { width:100%; height:100%; display:grid; place-items:center; color:#cbd7e6; font-size:38px; font-weight:750; background:linear-gradient(145deg,#25394b,#4b3a4d); }
    .ng-card-placeholder.ng-stack-thumb { font-size:15px; }
    .ng-resource.ng-resource-row { flex-direction:row; align-items:center; }
    .ng-resource-row-body { flex:1 1 auto; display:flex; flex-direction:column; gap:2px; min-width:0; }
    .ng-resource-row-body span:first-child { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .ng-resource-copy { flex:0 0 auto; padding:2px 7px; font-size:11px; border:1px solid #3a4452; border-radius:5px; background:#232a34; color:#cfe0ff; cursor:pointer; }
    .ng-resource-copy:hover { border-color:#5aa9ff; color:#fff; }
    .ng-badge { position:absolute; top:8px; left:8px; padding:4px 7px; border-radius:5px; background:#151a20e8; color:#d7e7fa; font-size:9px; font-weight:700; max-width:70%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .ng-installed { position:absolute; top:8px; right:8px; padding:4px 7px; border-radius:5px; background:#129666; color:#fff; font-size:9px; font-weight:700; }
    .ng-card-art .ng-star + .ng-installed { display:none; }
    .ng-star { position:absolute; top:7px; right:7px; width:29px; height:29px; border:1px solid #657181; border-radius:7px; background:#131820d9; color:#ffd76a; font-size:16px; cursor:pointer; }
    .ng-card-art .ng-installed ~ .ng-star { right:auto; left:8px; top:auto; bottom:8px; }
    .ng-card-body { padding:9px 10px 10px; }
    .ng-card-title { min-height:32px; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; font-size:12px; line-height:1.35; font-weight:650; color:#f1f3f6; }
    .ng-card-creator { margin-top:4px; color:#9eabb9; font-size:10px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .ng-card-stats { display:flex; gap:5px; flex-wrap:wrap; margin-top:8px; }
    .ng-stat { padding:3px 5px; border:1px solid #394351; border-radius:5px; background:#202630; color:#c6d0dc; font-size:9px; }
    .ng-photo-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(180px,1fr)); align-content:start; gap:10px; }
.ng-asset-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(160px,1fr)); align-content:start; gap:10px; padding:12px; }
.ng-asset-card { border:1px solid #29313b; border-radius:8px; background:#101319; overflow:hidden; cursor:pointer; }
.ng-asset-card.selected { border-color:#2f75d6; }
.ng-asset-art { position:relative; aspect-ratio:1; background:#0c1015; }
.ng-asset-art img, .ng-asset-art video { width:100%; height:100%; object-fit:cover; display:block; }
.ng-asset-kind { position:absolute; top:6px; left:6px; background:#0b0e13cc; }
.ng-asset-kind.is-3d { background:#3a2f6bcc; }
.ng-asset-3d { width:100%; height:100%; display:flex; align-items:center; justify-content:center; color:#cfe0ff; font-size:12px; background:radial-gradient(circle,#2a3340,#12161c); }
.ng-asset-media.ng-asset-viewer-lg { height:78vh !important; }
.ng-asset-media.ng-asset-viewer-lg img, .ng-asset-media.ng-asset-viewer-lg video { object-fit:contain; }
    .ng-photo-card { position:relative; overflow:hidden; border:1px solid #394351; border-radius:8px; background:#1b2028; cursor:pointer; }
    .ng-photo-card.selected { outline:2px solid #66a8ff; }
    .ng-photo-art { position:relative; height:205px; background:#10151b; }
    .ng-photo-art img { width:100%; height:100%; object-fit:cover; display:block; }
    .ng-photo-art img.blurred { filter:blur(18px); transform:scale(1.08); }
.ng-nsfw-badge { position:absolute; top:7px; right:7px; z-index:3; padding:2px 6px; border-radius:4px; background:#c43a3a; color:#fff; font-size:9px; font-weight:700; letter-spacing:.04em; }
.ng-nsfw-reveal { position:absolute; inset:0; margin:auto; width:90px; height:32px; border:1px solid #637181; border-radius:7px; background:#111820e8; color:#fff; font-size:11px; cursor:pointer; z-index:4; }
.ng-photo-art { position:relative; }
    .ng-level-badge { position:absolute; bottom:7px; right:7px; padding:3px 6px; border-radius:4px; background:#111820cc; color:#dbe7f6; font-size:9px; }
    .ng-filter-title { display:flex; align-items:center; justify-content:space-between; margin:0 0 14px; font-size:12px; font-weight:750; }
    .ng-filter-group { padding:0 0 14px; margin:0 0 13px; border-bottom:1px solid #29313b; }
    .ng-filter-head { display:flex; align-items:center; justify-content:space-between; margin-bottom:8px; }
    .ng-filter-head h3 { margin:0; color:#c8d0db; font-size:10px; font-weight:700; text-transform:uppercase; letter-spacing:.08em; }
    .ng-filter-options { display:flex; flex-direction:column; gap:6px; }
    .ng-check { display:flex; align-items:center; gap:8px; color:#c4cbd5; font-size:11px; cursor:pointer; }
    .ng-check input { accent-color:#2f75d6; }
    .ng-folder-tree { display:flex; flex-direction:column; gap:2px; }
    .ng-folder-row { display:flex; align-items:center; gap:2px; min-width:0; }
    .ng-dl-folder-tree { max-height:160px; overflow:auto; border:1px solid #29313b; border-radius:6px; padding:4px; margin:4px 0; background:#101319; }
    .ng-dl-folder-row { display:flex; align-items:center; gap:2px; min-width:0; }
    .ng-dl-folder { flex:1 1 auto; text-align:left; padding:3px 6px; border:0; border-radius:4px; background:transparent; color:#b8c3d1; font-size:11px; cursor:pointer; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .ng-dl-folder:hover { background:#202630; }
    .ng-dl-folder.active { background:#24364a; color:#d9eaff; }
    .ng-folder-caret { flex:0 0 16px; width:16px; height:22px; padding:0; border:0; border-radius:4px; background:transparent; color:#8aa0b8; font-size:10px; line-height:1; cursor:pointer; }
    .ng-folder-caret:hover { background:#202630; color:#cfe0ff; }
    .ng-folder-caret.leaf { cursor:default; visibility:hidden; }
    .ng-folder-row .ng-folder { flex:1 1 auto; }
    .ng-folder { text-align:left; padding:6px 8px; border:0; border-radius:5px; background:transparent; color:#b8c3d1; font-size:11px; cursor:pointer; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .ng-folder:hover { background:#202630; }
    .ng-folder.active { background:#24364a; color:#d9eaff; }
    .ng-folder-actions { display:flex; gap:5px; margin-top:8px; }
    .ng-muted-list { display:flex; flex-direction:column; gap:5px; }
    .ng-muted-row { display:flex; align-items:center; justify-content:space-between; gap:6px; color:#b9c3d0; font-size:11px; }
    .ng-note { color:#9aa2ad; font-size:11px; line-height:1.45; }
    .ng-button, .ng-mini, .ng-link, .ng-more, .ng-primary { border:1px solid #394351; border-radius:6px; background:#232a34; color:#d8e0ea; cursor:pointer; }
    .ng-button { padding:7px 10px; font-size:11px; }
    .ng-mini { padding:4px 7px; font-size:10px; }
    .ng-link { border:0; background:none; color:#66a8ff; padding:0; font-size:10px; }
    .ng-primary { padding:11px 12px; border:0; background:#2f75d6; color:#fff; font-size:12px; font-weight:700; }
    .ng-primary:hover { background:#4388e7; }
    /* Button hover highlights across the overlay. */
    .ng-button:hover:not(.ng-primary), .ng-mini:hover { background:#2e3844; border-color:#5a6b84; color:#fff; }
    .ng-button:active:not(.ng-primary), .ng-mini:active { background:#28303b; }
    .ng-button:disabled, .ng-mini:disabled { opacity:.35; cursor:default; }
    .ng-button:disabled:hover, .ng-mini:disabled:hover { background:#232a34; border-color:#394351; color:#d8e0ea; }
    .ng-link:hover { color:#fff; text-decoration:underline; }
    .ng-more:hover { background:#2e3844; border-color:#5a6b84; color:#fff; }
    .ng-chip-x:hover { color:#fff; background:#ffffff22; border-radius:4px; }
    .ng-kind:hover { background:#202630; color:#fff; }
    .ng-kind.active:hover { background:#24364a; color:#fff; }
    .ng-star:hover { border-color:#ffd76a; color:#fff; transform:scale(1.08); }
    .ng-check:hover { color:#fff; }
    .ng-tag-click:hover, button.ng-trigger:hover { border-color:#66a8ff; color:#fff; }
    .ng-tag.copied, button.ng-trigger.copied { border-color:#7fd6a4; color:#7fd6a4; }
    .ng-resource-click:hover { border-color:#66a8ff; }
    .ng-resource-click:hover .ng-resource-link { color:#fff; }
    .ng-gallery-thumb:hover { border-color:#8aa0b8; }
    .ng-gallery-nav:hover { background:#111820f0; color:#fff; }
    .ng-photo-actions .ng-button:hover:not(.ng-primary) { background:#2e3844; border-color:#5a6b84; }
    .ng-dl-folder-row:hover .ng-dl-folder { color:#fff; }
    .ng-folder-row:hover .ng-folder { color:#fff; }
    .ill-folder-expand:hover { background:#28313d; color:#fff; }
    .ng-stack-row .ng-mini:hover { background:#2e3844; border-color:#5a6b84; color:#fff; }
    /* Slim buttons, section dividers, collapsible move panels. */
    .ng-btn-slim { padding:5px 12px !important; font-size:11px !important; font-weight:600 !important; line-height:1.2 !important; }
    hr.ng-divider { border:0; border-top:1px solid #29313b; margin:10px 15px 0; }
    .ng-move-panel.ng-section { padding-bottom:12px; }
    .ng-bulk-bar { display:flex; align-items:center; gap:8px; flex-wrap:wrap; padding:10px 14px 0; }
    .ng-bulk-bar .ng-mini-input { max-width:220px; }
    .ng-select-box { position:absolute; top:7px; left:7px; z-index:4; width:18px; height:18px; accent-color:#2f75d6; cursor:pointer; }
    .ng-mini.ng-danger-text { color:#ff9c9c; }
    .ng-mini.ng-danger-text:hover { border-color:#c43a3a; color:#ffb3b3; }
    .ng-move-panel[hidden] { display:none; }
    .ng-more { display:block; margin:14px auto 0; padding:9px 16px; font-size:11px; }
    .ng-detail { min-width:0; min-height:0; overflow:hidden; border-left:1px solid #303844; background:#171b22; }
    .ng-detail-scroll { height:100%; overflow:auto; padding-bottom:18px; }
    .ng-detail-media { position:relative; height:320px; margin:14px; overflow:hidden; border:1px solid #333d49; border-radius:9px; background:radial-gradient(circle at 50% 35%,#3c5266,#1c2633 62%,#11151b); }
    .ng-detail-media img, .ng-detail-media video { width:100%; height:100%; object-fit:contain; display:block; background:#0c1015; }
    .ng-gallery-hero { flex:1 1 auto; min-height:0; display:flex; }
    .ng-gallery-nav { position:absolute; top:50%; transform:translateY(-50%); width:30px; height:44px; border:1px solid #637181; border-radius:7px; background:#111820cc; color:#fff; font-size:18px; cursor:pointer; z-index:3; }
    .ng-gallery-nav.prev { left:8px; }
    .ng-gallery-nav.next { right:8px; }
    .ng-gallery-count { position:absolute; bottom:8px; right:10px; z-index:3; padding:2px 7px; border-radius:5px; background:#0b0e13cc; color:#dbe4ef; font-size:10px; }
    .ng-gallery-strip { display:flex; gap:5px; overflow-x:auto; padding:4px 0; flex:0 0 auto; }
    .ng-gallery-strip::-webkit-scrollbar { height:6px; }
    .ng-gallery-thumb { flex:0 0 56px; width:56px; height:56px; padding:0; border:1px solid #3a4452; border-radius:5px; background:#0c1015; cursor:pointer; overflow:hidden; }
    .ng-gallery-thumb.active { border-color:#2f75d6; }
    .ng-gallery-thumb img { width:56px !important; height:56px !important; object-fit:cover; display:block; }
    .ng-detail-media img.blurred { filter:blur(26px); transform:scale(1.06); }
    .ng-reveal { position:absolute; inset:0; margin:auto; width:110px; height:38px; border:1px solid #637181; border-radius:7px; background:#111820e8; color:#fff; cursor:pointer; }
    .ng-detail-head { display:flex; align-items:flex-start; justify-content:space-between; gap:8px; padding:0 15px 10px; }
    .ng-detail-head h2 { margin:0; font-size:17px; line-height:1.3; overflow-wrap:anywhere; }
    .ng-detail-head p { margin:4px 0 0; color:#9daab9; font-size:11px; overflow-wrap:anywhere; }
    .ng-facts { display:flex; gap:6px; flex-wrap:wrap; padding:0 15px 12px; }
    .ng-fact { padding:5px 7px; border:1px solid #394351; border-radius:5px; background:#202630; color:#d7e1ed; font-size:9px; }
    .ng-tags { display:flex; gap:5px; flex-wrap:wrap; padding:0 15px 12px; }
    .ng-tag { padding:4px 7px; border:1px solid #354354; border-radius:99px; background:#202630; color:#c2d3e6; font-size:9px; }
    .ng-description { margin:0 15px 14px; color:#adb8c6; font-size:11px; line-height:1.5; overflow-wrap:anywhere; }
    .ng-field-label { display:flex; flex-direction:column; gap:5px; padding:0 15px 10px; color:#aab5c3; font-size:10px; }
    .ng-field-label .ng-select { width:100%; }
    .ng-download-box { display:flex; gap:8px; padding:0 15px 14px; }
    .ng-download-box > * { flex:1; }
    .ng-trigger-block, .ng-prompt-block { padding:0 15px 12px; }
    .ng-file-row { display:flex; gap:8px; padding:4px 0; font-size:10px; min-width:0; }
    .ng-file-label { flex:0 0 92px; color:#8aa0b8; }
    .ng-file-value { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:#d5deeb; }
    .ng-hint { color:#8a94a3; font-size:10px; line-height:1.45; margin:0; }
    button.ng-trigger-head { display:flex; align-items:center; justify-content:space-between; width:100%; padding:0; border:0; background:none; cursor:pointer; }
    button.ng-trigger-head:hover h3 { color:#fff; }
    .ng-trigger-head h3 { margin:0; }
    .ng-trigger-head-static { display:flex; align-items:center; }
    .ng-trigger-head-static h3 { margin:0; }
    .ng-trigger-caret { color:#8aa0b8; font-size:10px; }
    .ng-trigger-body[hidden] { display:none; }
    .ng-trigger-body { display:flex; flex-direction:column; gap:6px; margin-top:7px; }
    .ng-trigger-head { display:flex; align-items:center; justify-content:space-between; gap:8px; }
    .ng-path-summary-row { display:flex; align-items:center; gap:8px; padding:0 15px 8px; }
    .ng-path-summary-main { flex:1 1 auto; display:flex; align-items:center; gap:7px; min-width:0; padding:6px 9px; border:1px solid #29313b; border-radius:7px; background:#101319; }
    .ng-path-folder-icon { font-size:12px; }
    .ng-path-summary-text { flex:1 1 auto; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:#c8d3e2; font-size:10px; }
    .ng-path-toggle-btn { display:flex; align-items:center; gap:5px; padding:4px 8px; border:1px solid #3a4452; border-radius:6px; background:#1d222a; color:#cfe0ff; font-size:10px; cursor:pointer; white-space:nowrap; }
    .ng-path-toggle-btn:hover { border-color:#5a6b84; }
    .ng-path-toggle-btn i { font-style:normal; font-size:9px; color:#8aa0b8; }
    .ng-path-editor { display:flex; flex-direction:column; gap:8px; padding:0 15px 10px; }
    .ng-path-editor[hidden] { display:none; }
    .ng-path-grid { display:grid; grid-template-columns:1fr 1fr; gap:8px; }
    .ng-path-field { display:flex; flex-direction:column; gap:4px; color:#aab5c3; font-size:10px; }
    .ng-path-full { grid-column:1 / -1; }
    .ng-path-small { height:30px !important; padding:0 8px !important; font-size:10px !important; }
    select.ng-path-small { height:30px !important; font-size:10px !important; }
    .ng-hint { color:#8a94a3; font-size:10px; line-height:1.45; margin:0; }
    .ng-new-folder-row { display:flex; gap:6px; }
    .ng-new-folder-row .ng-input { flex:1 1 auto; }
    .ng-save-prompt-form { display:flex; flex-direction:column; gap:6px; padding:0 15px 12px; }
    .ng-save-prompt-form .ng-field-label { padding:0; }
    .ng-save-status { align-self:center; }
    .ng-stack-row-edit { align-items:start; }
    .ng-stack-thumb { width:34px; height:34px; object-fit:cover; border-radius:5px; background:#0c1015; flex:0 0 34px; }
    .ng-stack-row-body { flex:1 1 auto; display:flex; flex-direction:column; gap:4px; min-width:0; }
    .ng-stack-strengths { display:grid; grid-template-columns:1fr 1fr; gap:5px; }
    .ng-stack-strength { display:flex; align-items:center; gap:4px; font-size:10px; color:#9aa2ad; min-width:0; }
    .ng-strength-range { flex:1 1 auto; min-width:0; accent-color:#2f75d6; }
    .ng-stack-order { display:flex; flex-direction:column; gap:2px; }
    .ng-trigger-editor { display:flex; flex-direction:column; gap:5px; padding:7px; border:1px solid #303640; border-radius:6px; background:#101319; grid-column:1 / -1; }
    .ng-trigger-editor[hidden] { display:none; }
    .ng-trigger-text { width:100%; min-height:38px; resize:vertical; font-size:10px; }
    .ng-trigger-actions { display:flex; flex-wrap:wrap; gap:4px; align-items:center; }
    .ng-stack-prompt-name { width:100%; min-width:0; padding:1px 4px; font-size:10px; font-weight:600; background:#171a1f; color:#e4e8ee; border:1px solid #3a4452; border-radius:4px; }
    .ng-stack-prompt-text { width:100%; min-height:34px; padding:4px; font-size:10px; background:#171a1f; color:#e4e8ee; border:1px solid #3a4452; border-radius:4px; resize:vertical; }
    .ng-mini-lib-list { display:flex; flex-direction:column; gap:2px; padding:0 15px 12px; }
    .ng-mini-lib-list .ill-prompt-tree-row { display:flex; align-items:center; gap:2px; }
    .ng-mini-lib-list .ill-prompt-tree-prompt { flex:1 1 auto; }
    .ng-row-save { display:flex; flex-wrap:wrap; gap:4px; align-items:center; }
    .ng-resource.is-static { cursor:default; opacity:.85; }
    .ng-resource-installed { color:#7fd6a4; font-size:10px; }
    .ng-resource-link { align-self:flex-end; color:#66a8ff; font-size:10px; white-space:nowrap; }
    .ng-trigger-block h3, .ng-prompt-block h3 { margin:0 0 7px; color:#cbd6e3; font-size:11px; text-transform:uppercase; letter-spacing:.06em; }
    .ng-prompt { margin:0; padding:10px; max-height:220px; overflow:auto; border:1px solid #333d49; border-radius:7px; background:#121820; color:#c7d2df; font-size:10px; line-height:1.5; white-space:pre-wrap; overflow-wrap:anywhere; }
    .ng-photo-actions { display:flex; gap:6px; flex-wrap:wrap; padding:0 15px 14px; }
    .ng-photo-actions > * { flex:1 1 45%; }
    .ng-resource-list { display:flex; flex-direction:column; gap:6px; }
    button.ng-resource { width:100%; text-align:left; cursor:pointer; }
    .ng-resource { display:flex; flex-direction:column; gap:2px; padding:7px 9px; border:1px solid #333d49; border-radius:6px; background:#1b2028; }
    .ng-resource span { font-size:10px; color:#d5deeb; overflow-wrap:anywhere; }
    .ng-resource small { color:#95a1af; font-size:9px; }
    .ng-stack-panel { margin:0 15px 14px; border:1px solid #343d49; border-radius:8px; overflow:hidden; }
    .ng-stack-head { padding:8px 11px; border-bottom:1px solid #343d49; background:#202630; font-size:10px; font-weight:700; }
    button.ng-stack-head { display:flex; justify-content:space-between; align-items:center; width:100%; cursor:pointer; font-size:10px; font-weight:700; color:inherit; text-align:left; border:0; border-bottom:1px solid #343d49; border-radius:0; padding:8px 11px; background:#202630; }
    button.ng-stack-head:hover { background:#273041; }
    .ng-stack-caret { color:#8aa0b8; font-size:10px; }
    .ng-stack-body[hidden] { display:none; }
    .ng-stack-row { display:flex; align-items:center; gap:7px; padding:8px 10px; border-bottom:1px solid #2e3540; }
    .ng-stack-row:last-child { border-bottom:0; }
    .ng-stack-name { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:10px; }
    .ng-stack-sub { color:#8a94a3; font-size:9px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .ng-strength { width:52px; padding:3px; border:1px solid #3c4653; border-radius:5px; background:#161b22; color:#e8edf5; font-size:9px; }
    .ng-empty-detail, .ng-empty { display:flex; flex-direction:column; align-items:center; justify-content:center; gap:8px; min-height:220px; color:#9aa5b4; font-size:12px; text-align:center; }
    .ng-empty { grid-column:1/-1; padding:40px 12px; }
    .ng-empty-icon { font-size:26px; color:#5f7286; }
    .ng-skeleton { height:250px; border:1px solid #2c3540; border-radius:9px; background:linear-gradient(90deg,#1a2028,#232c37,#1a2028); background-size:200% 100%; animation:ng-pulse 1.2s infinite; }
    @keyframes ng-pulse { 0%{background-position:200% 0} 100%{background-position:-200% 0} }
    .ng-download-bar { display:flex; align-items:center; justify-content:space-between; gap:10px; margin-bottom:10px; }
    .ng-download-list { display:flex; flex-direction:column; gap:8px; }
    .ng-download-row { display:grid; grid-template-columns:minmax(0,1fr) minmax(90px,180px) auto; align-items:center; gap:10px; padding:10px; border:1px solid #343b45; border-radius:8px; background:#1b1f26; }
    .ng-download-row.has-thumb { grid-template-columns:34px minmax(0,1fr) minmax(90px,180px) auto; }
    .ng-dl-thumb { width:34px; height:34px; object-fit:cover; border-radius:6px; background:#0c1015; }
    .ng-download-info { display:flex; flex-direction:column; gap:3px; min-width:0; }
    .ng-download-info strong { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .ng-download-info span, .ng-download-info small { color:#9aa2ad; font-size:10px; overflow-wrap:anywhere; }
    .ng-download-row progress { width:100%; accent-color:#2f75d6; }
    .ng-download-state { padding:4px 7px; border-radius:5px; background:#27313d; color:#d5deeb; font-size:10px; text-transform:capitalize; }
    .ng-download-state.is-failed { color:#ff9e9e; }
    .ng-download-state.is-completed { color:#75e0b0; }
    .ng-settings { width:min(640px,100%); padding:4px; }
    .ng-settings h2 { margin:0 0 6px; font-size:18px; }
    .ng-settings h3 { margin:18px 0 8px; color:#d8e0ea; font-size:13px; }
    .ng-settings-fields { display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-bottom:12px; }
    .ng-settings-fields .ng-field-label { padding:0; }
    .ng-settings-fields .ng-input { width:100%; }
    .ng-settings .ng-check { margin:7px 0; }
    .ng-favorite-controls { display:flex; flex-direction:column; gap:8px; padding:0 15px 14px; }
    .ng-toast { position:fixed; left:50%; bottom:34px; transform:translateX(-50%) translateY(14px); max-width:min(560px,90vw); padding:10px 14px; border:1px solid #6a3b3b; border-radius:8px; background:#2a1717e8; color:#ffb4b4; font-size:12px; opacity:0; pointer-events:none; transition:opacity .15s,transform .15s; }
    .ng-toast.visible { opacity:1; transform:translateX(-50%) translateY(0); }
    @media(max-width:1100px) {
      .ng-content { grid-template-columns:190px minmax(0,1fr); grid-template-rows:minmax(0,1fr) auto; }
      .ng-detail { border-left:0; border-top:1px solid #303844; min-height:420px; max-height:60vh; grid-column:1 / -1; grid-row:2; }
      .ng-results { max-height:none; }
    }
    @media(max-width:760px) { .ng-overlay { padding:0; } .ng-app { border-radius:0; } .ng-content { grid-template-columns:1fr; } .ng-sidebar { display:none; } .ng-brand { min-width:0; } .ng-tab span { display:none; } }
  `;
  document.head.appendChild(style);
}

ensureStyle();

const NO_NODE_KEY = { __nodeGalleryStandalone: true };
window.__nodeGalleryApp = {
  open(node) {
    // Node is optional: sidebar / floating launchers open a standalone
    // overlay; stack actions target any Gallery node on the canvas.
    const key = node || NO_NODE_KEY;
    let instance = apps.get(key);
    if (!instance) {
      instance = new GalleryApp(node || null);
      apps.set(key, instance);
    } else {
      instance.node = node || null;
    }
    if (instance.root.isConnected) {
      instance.root.remove();
      document.removeEventListener("keydown", instance.onKey, true);
    }
    instance.open();
  },
  close(node) {
    apps.get(node || NO_NODE_KEY)?.close();
  },
};
