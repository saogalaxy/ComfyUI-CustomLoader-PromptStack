import { app } from "/scripts/app.js";
import { api } from "/scripts/api.js";

const MAX_CARDS = 120;
let catalogPromise = null;
let catalog = [];
const infoCache = new Map();

function hideWidget(widget) {
  if (!widget || widget.__illHidden) return;
  widget.__illHidden = true;
  widget.hidden = true;
  widget.computeSize = () => [0, -4];
}

const COMBINED_LIKE = ["IllustriousCombinedStacker", "IllustriousFullStacker"];
function isCombinedLike(nodeOrType) {
  const type = typeof nodeOrType === "string" ? nodeOrType : nodeOrType?.type;
  return COMBINED_LIKE.includes(type);
}

function stackWidget(node) {
  const name = isCombinedLike(node) ? "lora_stack" : "stack";
  return (node.widgets || []).find((w) => w.name === name);
}

function promptStackWidget(node) {
  if (!isCombinedLike(node)) return null;
  return (node.widgets || []).find((w) => w.name === "prompt_stack");
}

function promptSeparatorWidget(node) {
  if (!isCombinedLike(node)) return null;
  return (node.widgets || []).find((w) => w.name === "prompt_separator");
}

function ensureStyle() {
  if (document.getElementById("ill-lora-gallery-style")) return;
  const style = document.createElement("style");
  style.id = "ill-lora-gallery-style";
  style.textContent = `
    .ill-gal-launcher { display:flex; flex-direction:column; gap:5px; width:100%; min-width:300px; box-sizing:border-box; padding:5px; color:#e4e8ee; font-size:12px; background:#1b1f26; border:1px solid #39414d; border-radius:8px; }
    /* Narrow panels (e.g. app mode): the launcher gets .ill-narrow via
       ResizeObserver (see syncNarrow) so 10+ LoRA rows stay usable. */
    .ill-gal-launcher.ill-narrow .ill-launcher-row { grid-template-columns:16px 28px minmax(0,1fr) auto 24px; gap:4px; padding:4px; }
    .ill-gal-launcher.ill-narrow .ill-launcher-thumb, .ill-gal-launcher.ill-narrow .ill-launcher-thumb-fallback { width:28px !important; height:34px !important; }
    .ill-gal-launcher.ill-narrow .ill-launcher-strengths { grid-template-columns:minmax(0,1fr); gap:3px; }
    .ill-gal-launcher.ill-narrow .ill-launcher-strength input[type="number"] { width:44px; font-size:10px; }
    .ill-gal-launcher.ill-narrow .ill-launcher-move { min-width:16px; padding:0 3px !important; }
    .ill-gal-launcher.ill-narrow .ill-launcher-prompt-row { gap:3px; padding:4px; }
    .ill-gal-launcher-button { min-height:34px; font-weight:700; background:#2f6fdd !important; border-color:#2f6fdd !important; }
    .ill-gal-launcher-summary { color:#9aa2ad; font-size:11px; }
    .ill-gal-launcher-stack { display:flex; flex-direction:column; gap:4px; max-height:172px; overflow:auto; }
    .ill-launcher-row { display:grid; grid-template-columns:16px 34px minmax(0,1fr) auto 24px; align-items:center; gap:6px; padding:4px; background:#14171c; border:1px solid #303640; border-radius:6px; }
    .ill-launcher-row.off { opacity:.5; }
    .ill-launcher-row-body { display:flex; flex-direction:column; min-width:0; gap:3px; }
    .ill-launcher-row-body > strong { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:11px; }
    .ill-launcher-thumb { width:34px !important; height:42px !important; object-fit:cover; border-radius:4px; background:#101318; }
    .ill-launcher-thumb-fallback { width:34px !important; height:42px !important; }
    .ill-launcher-strengths { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1fr); gap:4px; }
.ill-launcher-trig-toggle { align-self:flex-start; margin-top:2px; padding:1px 6px; font-size:10px; border:1px solid #3a4452; border-radius:5px; background:#1d222a; color:#cfe0ff; cursor:pointer; }
.ill-launcher-trig-toggle:hover { border-color:#5a6b84; }
.ill-launcher-trig { grid-column:1 / -1; display:flex; flex-direction:column; gap:4px; padding:5px; border:1px solid #303640; border-radius:5px; background:#101319; }
.ill-launcher-trig[hidden] { display:none; }
.ill-launcher-trig-preset, .ill-launcher-trig-save input { min-width:0; padding:2px 4px; font-size:10px; background:#171a1f; color:#e4e8ee; border:1px solid #3a4452; border-radius:4px; }
.ill-launcher-trig-text { width:100%; min-height:38px; padding:4px; font-size:10px; background:#171a1f; color:#e4e8ee; border:1px solid #3a4452; border-radius:4px; resize:vertical; }
.ill-launcher-trig-save { display:flex; flex-wrap:wrap; gap:4px; align-items:center; }
.ill-launcher-trig-save button { padding:1px 6px; font-size:10px; border:1px solid #3a4452; border-radius:4px; background:#1d222a; color:#cfe0ff; cursor:pointer; }
.ill-launcher-trig-tags { font-size:10px; }
    .ill-launcher-strength { display:grid; grid-template-columns:auto minmax(30px,1fr) 56px; align-items:center; gap:3px; color:#9aa2ad; font-size:9px; }
    .ill-launcher-strength input[type="range"] { width:100%; min-width:0; accent-color:#5aa9ff; }
    .ill-launcher-strength input[type="number"] { width:54px; min-width:0; padding:1px 2px; font-size:10px; }
    .ill-launcher-slider { display:flex; flex-direction:column; min-width:0; }
    .ill-launcher-slider-val { font-size:10px; font-weight:600; color:#cfe3ff; text-align:center; line-height:1.4; font-variant-numeric:tabular-nums; }
    .ill-launcher-strength-block { display:flex; flex-direction:column; min-width:0; }
    .ill-launcher-syncbar { display:flex; gap:4px; margin-bottom:2px; }
    .ill-mini-toggle { padding:1px 7px; font-size:9px; border:1px solid #3a4452; border-radius:4px; background:#1d222a; color:#cfe0ff; cursor:pointer; }
    .ill-mini-toggle[aria-pressed="true"] { border-color:#5aa9ff; color:#fff; }
    .ill-launcher-remove { padding:2px 5px !important; color:#ffaaaa !important; justify-self:end; white-space:nowrap; }
.ill-launcher-order { display:flex; flex-direction:column; gap:2px; align-items:center; justify-content:center; }
.ill-launcher-move { padding:0 5px !important; font-size:9px !important; line-height:1.4 !important; min-width:20px; }
.ill-launcher-move:disabled { opacity:.3; cursor:default; }
    .ill-launcher-prompt-bar { display:flex; align-items:center; gap:5px; }
    .ill-launcher-prompt-bar button { flex:0 0 auto; }
    .ill-launcher-prompt-status { min-width:0; overflow:hidden; color:#9aa2ad; font-size:10px; text-overflow:ellipsis; white-space:nowrap; }
    .ill-launcher-prompt-panel { display:flex; flex-direction:column; min-height:0; max-height:190px; overflow:hidden; border:1px solid #303a47; border-radius:6px; background:#141820; }
    .ill-launcher-prompt-panel[hidden] { display:none !important; }
    .ill-launcher-prompt-search { width:100%; padding:5px 7px; border:0 !important; border-bottom:1px solid #303a47 !important; border-radius:0 !important; }
    .ill-launcher-prompt-tree { min-height:0; overflow:auto; padding:4px; }
    .ill-launcher-prompt-stack { display:flex; flex-direction:column; gap:4px; max-height:145px; overflow:auto; }
    .ill-launcher-prompt-stack-head { display:flex; align-items:center; justify-content:space-between; gap:6px; padding:5px 7px; border-bottom:1px solid #303a47; color:#d5deeb; font-size:10px; }
    .ill-launcher-separator { width:auto !important; max-width:100px; padding:2px 4px !important; font-size:10px !important; }
    .ill-launcher-prompt-row { display:grid; grid-template-columns:16px minmax(0,1fr) auto auto 28px; align-items:start; gap:5px; padding:5px; border:1px solid #303640; border-radius:5px; background:#1b2028; }
    .ill-launcher-prompt-row.off { opacity:.5; }
    .ill-launcher-prompt-body { display:flex; flex-direction:column; gap:3px; min-width:0; }
    .ill-launcher-prompt-body strong { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:10px; }
.ill-launcher-prompt-name { width:100%; min-width:0; padding:1px 4px; font-size:10px; font-weight:600; background:#171a1f; color:#e4e8ee; border:1px solid #3a4452; border-radius:4px; }
    .ill-launcher-prompt-body textarea { width:100%; min-height:34px; padding:4px; resize:vertical; font-size:10px; }
    .ill-prompt-tree-row { display:flex; align-items:center; gap:4px; min-width:0; }
    .ill-prompt-tree-group { width:100%; text-align:left; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; background:transparent !important; border-color:transparent !important; }
    .ill-prompt-tree-group:hover, .ill-prompt-tree-prompt:hover { background:#28313d !important; }
    .ill-prompt-tree-prompt { display:block; width:100%; min-width:0; padding:5px 7px !important; overflow:hidden; text-align:left; text-overflow:ellipsis; white-space:nowrap; background:transparent !important; border-color:transparent !important; font-size:10px !important; }
    .ill-prompt-tree-path { flex:0 0 auto; color:#8290a1; font-size:9px; }
    .ill-gal-hidden-host { display:none !important; }
    .ill-gal-overlay { position:fixed; inset:0; z-index:10020; display:flex; align-items:center; justify-content:center; padding:2vh 2vw; box-sizing:border-box; background:rgba(0,0,0,.72); backdrop-filter:blur(4px); }
    .ill-gal-dialog { display:flex; flex-direction:column; width:min(1580px,97vw); height:min(960px,96vh); min-height:0; overflow:hidden; border:1px solid #39414d; border-radius:12px; background:#15181d; color:#e4e8ee; box-shadow:0 24px 80px rgba(0,0,0,.7); }
    .ill-gal-dialog-header { display:flex; flex:0 0 auto; align-items:center; justify-content:space-between; gap:12px; padding:10px 16px; border-bottom:1px solid #303640; background:#1b1f26; }
    .ill-gal-dialog-header strong { font-size:15px; }
    .ill-gal-dialog-body { display:flex; flex:1 1 auto; min-height:0; overflow:hidden; padding:0; }
    .ill-gal-dialog-body > .ill-gal { display:grid !important; grid-template-columns:220px minmax(0,1fr) minmax(350px,27vw) !important; grid-template-rows:auto auto minmax(0,1fr) !important; grid-template-areas:"toolbar toolbar toolbar" "sidebar crumbs stackhead" "sidebar browser stack"; width:100%; height:100%; min-height:0; }
    .ill-gal { display:grid !important; grid-template-columns:220px minmax(0,1fr) minmax(350px,27vw); grid-template-rows:auto auto minmax(0,1fr); grid-template-areas:"toolbar toolbar toolbar" "sidebar crumbs stackhead" "sidebar browser stack"; gap:0; width:100%; height:100%; min-height:0; box-sizing:border-box; color:#e4e8ee; font-size:12px; background:#171a1f; }
    .ill-gal-bar { grid-area:toolbar; min-width:0; display:flex; gap:8px; align-items:center; flex-wrap:wrap; padding:12px 16px; border-bottom:1px solid #303640; background:#1b1f26; }
    .ill-gal-sidebar { grid-area:sidebar; display:flex; flex-direction:column; gap:5px; min-width:0; min-height:0; overflow:auto; padding:10px; border-right:1px solid #303640; background:#1b1f26; }
    .ill-sidebar-title { margin:7px 0 2px; color:#9aa2ad; font-size:10px; font-weight:700; text-transform:uppercase; letter-spacing:.06em; }
    .ill-gal-sidebar select { width:100%; padding:6px; }
    .ill-folder-tree-row { display:flex; align-items:center; gap:2px; min-width:0; width:100%; }
    .ill-folder-expand, .ill-folder-expand-spacer { flex:0 0 20px; width:20px; min-width:20px; padding:3px 0 !important; text-align:center; }
    .ill-folder-expand-spacer { display:inline-block; }
    .ill-tree-item { width:100%; text-align:left; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; background:transparent !important; border-color:transparent !important; }
    .ill-folder-tree-row .ill-tree-item { flex:1 1 auto; min-width:0; }
    .ill-tree-item:hover, .ill-tree-item.selected { background:#28313d !important; border-color:#39414d !important; }
    .ill-gal-crumbs { grid-area:crumbs; min-width:0; display:flex; gap:6px; align-items:center; flex-wrap:wrap; min-height:38px; padding:5px 14px; border-bottom:1px solid #303640; }
    .ill-stack-head { grid-area:stackhead; min-width:0; display:flex; gap:6px; align-items:center; flex-wrap:wrap; min-height:38px; padding:5px 12px; border-left:1px solid #303640; border-bottom:1px solid #303640; background:#1b1f26; font-weight:700; }
    .ill-gal input, .ill-gal select, .ill-gal textarea, .ill-gal button { font:inherit; color:#e4e8ee; background:#20252d; border:1px solid #39414d; border-radius:6px; }
    .ill-gal button { cursor:pointer; padding:5px 9px; transition:background .12s,border-color .12s; }
    .ill-gal button:hover { border-color:#5aa9ff; background:#28313d; }
    .ill-gal button.ill-mode-active { border-color:#5aa9ff; background:#203858; color:#cfe3ff; }
    .ill-gal-search { flex:1; min-width:160px; padding:8px 10px; }
    .ill-gal-sort { max-width:150px; padding:7px; }
    .ill-gal-status { color:#9aa2ad; font-size:11px; }
    .ill-stack { grid-area:stack; min-width:0; min-height:0; display:flex; flex-direction:column; gap:6px; max-height:none; overflow:auto; padding:10px; border-left:1px solid #303640; background:#14171c; }
    .ill-stack-empty { color:#9aa2ad; padding:10px 4px; }
    .ill-row { display:grid; grid-template-columns:22px 48px minmax(0,1fr) auto; gap:8px; align-items:start; padding:8px; background:#1b1f26; border:1px solid #343b45; border-radius:8px; }
    .ill-row.off { opacity:0.45; }
    .ill-row img, .ill-thumb-fallback { width:48px; height:64px; object-fit:cover; border-radius:5px; background:#111; }
    .ill-thumb-fallback { display:flex; align-items:center; justify-content:center; color:#666; font-size:10px; text-align:center; }
    .ill-row-name { font-weight:600; word-break:break-word; }
    .ill-row-path { color:#888; font-size:10px; word-break:break-all; }
    .ill-row-tags { display:flex; gap:3px; flex-wrap:wrap; margin-top:4px; }
    .ill-tag-chip { padding:2px 5px; border-radius:10px; background:#183044; color:#b8dcff; font-size:9px; line-height:1.3; }
    .ill-strengths { display:flex; gap:6px; align-items:center; margin-top:4px; }
    .ill-strengths input { width:64px; padding:2px 4px; }
    .ill-row textarea { width:100%; min-height:36px; margin-top:4px; padding:4px; resize:vertical; box-sizing:border-box; }
    .ill-row select { width:100%; margin-top:4px; padding:2px; }
    .ill-row-save { display:flex; gap:4px; align-items:center; flex-wrap:wrap; margin-top:4px; }
    .ill-row-save input[type="text"] { flex:1; min-width:70px; padding:2px 4px; }
    .ill-prompt-form-host { padding:6px; border-bottom:1px solid #303a47; }
    .ill-prompt-form-host:empty { display:none; }
    .ill-prompt-edit-form { display:flex; flex-direction:column; gap:4px; min-width:0; }
    .ill-prompt-edit-form input[type="text"], .ill-prompt-edit-form textarea, .ill-prompt-edit-form select { width:100%; min-width:0; box-sizing:border-box; padding:4px 6px; font-size:10px; background:#171a1f; color:#e4e8ee; border:1px solid #3a4452; border-radius:4px; }
    .ill-prompt-edit-form textarea { min-height:44px; resize:vertical; }
    .ill-save-status { font-size:10px; color:#9c9; flex-basis:100%; word-break:break-word; }
    .ill-row-actions { display:flex; flex-direction:column; gap:3px; }
    .ill-grid { grid-area:browser; min-width:0; min-height:0; overflow:auto; display:flex; flex-direction:column; gap:10px; padding:12px; align-content:start; }
    .ill-folders, .ill-cards { display:grid; grid-template-columns:repeat(auto-fill, minmax(165px, 1fr)); gap:10px; align-content:start; }
    .ill-folder { text-align:left; min-height:48px; background:#20252d !important; }
    .ill-card { padding:0 !important; overflow:hidden; text-align:left; background:#1b1f26 !important; display:flex; flex-direction:column; min-height:210px; border-color:#343b45 !important; border-radius:8px !important; }
    .ill-card:hover { border-color:#5aa9ff !important; transform:translateY(-1px); }
    .ill-card.ill-on { outline:2px solid #5aa9ff; }
    .ill-card img { width:100%; height:160px; object-fit:cover; background:#0c0c0c; display:block; }
    .ill-card-name { padding:7px; font-size:11px; line-height:1.3; max-height:3em; overflow:hidden; }
    .ill-local-meta { padding:0 7px 4px; color:#9aa2ad; font-size:9px; }
    .ill-local-tags { display:flex; flex-wrap:wrap; gap:3px; padding:0 7px 7px; }
    .ill-local-tags span { padding:2px 5px; border-radius:9px; background:#202c38; color:#b8d7f5; font-size:9px; line-height:1.2; }
    .ill-sidebar-note { padding:7px; color:#9aa2ad; font-size:11px; line-height:1.4; }
    .ill-download-toolbar { display:flex; justify-content:flex-end; padding:2px 4px 8px; }
    .ill-download-row { display:grid; grid-template-columns:minmax(0,1fr) minmax(90px,180px) auto; align-items:center; gap:10px; padding:10px; border:1px solid #343b45; border-radius:8px; background:#1b1f26; }
    .ill-download-info { display:flex; flex-direction:column; gap:3px; min-width:0; }
    .ill-download-info strong { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .ill-download-info span, .ill-download-info small { color:#9aa2ad; font-size:10px; overflow-wrap:anywhere; }
    .ill-download-row progress { width:100%; accent-color:#2f75d6; }
    .ill-download-state { padding:4px 7px; border-radius:5px; background:#27313d; color:#d5deeb; font-size:10px; text-transform:capitalize; }
    .ill-download-state.is-failed { color:#ff9e9e; }
    .ill-download-state.is-completed { color:#75e0b0; }
    .ill-gallery-settings { display:flex; flex-direction:column; gap:8px; width:min(620px,100%); padding:12px; }
    .ill-gallery-settings h3 { margin:5px 0; color:#d8e0ea; }
    .ill-gallery-settings label { color:#aab5c3; font-size:11px; }
    .ill-gallery-settings input:not([type="checkbox"]) { width:100%; padding:7px; }
    .ill-gallery-check { display:flex; align-items:center; gap:7px; }
    .ill-gallery-settings-status { color:#9c9; font-size:11px; }
    .ill-remote-card { min-width:0; }
    .ill-remote-meta { padding:0 7px 7px; color:#9aa2ad; font-size:10px; }
    .ill-remote-actions { display:flex; gap:5px; margin-top:auto; padding:0 7px 7px; }
    .ill-remote-actions button { flex:1; min-width:0; padding:5px 6px; font-size:10px; }
    .ill-discover-more { align-self:center; min-width:180px; }
    @media (max-width:900px) {
      .ill-gal-dialog-body > .ill-gal, .ill-gal { grid-template-columns:minmax(0,1fr) !important; grid-template-rows:auto auto auto minmax(220px,1fr) auto minmax(160px,.7fr) !important; grid-template-areas:"toolbar" "sidebar" "crumbs" "browser" "stackhead" "stack"; }
      .ill-gal-sidebar { border-right:0; border-bottom:1px solid #303640; max-height:190px; }
      .ill-stack-head { border-left:0; }
      .ill-stack { max-height:260px; border-left:0; border-top:1px solid #303640; }
    }
  `;
  document.head.appendChild(style);
}

function readStack(node) {
  const widget = stackWidget(node);
  let data = [];
  try {
    data = JSON.parse(widget?.value || "[]");
  } catch {
    data = [];
  }
  if (!Array.isArray(data)) data = [];
  node.__illStack = data
    .filter((item) => item && typeof item.name === "string")
    .map((item) => ({
      name: item.name.replaceAll("\\", "/"),
      strength_model: Number(item.strength_model ?? 1),
      strength_clip: Number(item.strength_clip ?? item.strength_model ?? 1),
      on: item.on !== false,
      locked: Boolean(item.locked),
      trigger: item.trigger || "",
      preset: item.preset || "default",
      trigger_loaded: Boolean(item.trigger_loaded),
    }));
}

function commit(node) {
  const widget = stackWidget(node);
  if (!widget) return;
  widget.value = JSON.stringify(node.__illStack || []);
}

function readCombinedPromptStack(node) {
  const widget = promptStackWidget(node);
  let items = [];
  try {
    items = JSON.parse(widget?.value || "[]");
  } catch {
    items = [];
  }
  node.__illPromptStack = (Array.isArray(items) ? items : [])
    .filter((item) => item && (item.id || item.text))
    .map((item) => ({
      id: String(item.id || ""),
      name: String(item.name || "prompt"),
      text: String(item.text || ""),
      on: item.on !== false,
      neg: item.neg === true,
    }));
}

function commitCombinedPromptStack(node) {
  const widget = promptStackWidget(node);
  if (widget) widget.value = JSON.stringify(node.__illPromptStack || []);
}

function previewUrl(name) {
  return `/illustrious/preview?kind=loras&name=${encodeURIComponent(name)}`;
}

function thumb(name, className) {
  const img = document.createElement("img");
  img.alt = "";
  img.loading = "lazy";
  img.src = previewUrl(name);
  img.addEventListener("error", () => {
    const fallback = document.createElement("div");
    fallback.className = className || "ill-thumb-fallback";
    fallback.textContent = "no preview";
    img.replaceWith(fallback);
  });
  return img;
}

async function infoFor(name) {
  if (!infoCache.has(name)) {
    infoCache.set(
      name,
      api
        .fetchApi(`/illustrious/info?kind=loras&name=${encodeURIComponent(name)}`)
        .then((res) => res.json())
    );
  }
  return infoCache.get(name);
}

function fillPresetOptions(select, triggers, selected) {
  select.replaceChildren();
  for (const entry of triggers || []) {
    const option = document.createElement("option");
    option.value = entry.name;
    option.textContent = entry.name === "default" ? "default (original)" : entry.name;
    select.appendChild(option);
  }
  if ([...select.options].some((option) => option.value === selected)) select.value = selected;
}

function patchInfoCache(name, patch) {
  const existing = infoCache.get(name);
  if (!existing) return;
  infoCache.set(
    name,
    existing.then((data) => ({ ...data, ...patch })).catch(() => ({ ...patch }))
  );
}

async function postTriggerPreset(item, action, preset, text) {
  const res = await api.fetchApi("/illustrious/trigger", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      kind: "loras",
      name: item.name,
      action,
      preset,
      activation_text: text ?? "",
    }),
  });
  const data = await res.json();
  if (data.error) throw new Error(data.error);
  return data;
}

async function loadCatalog(force) {
  if (force) {
    catalogPromise = null;
    catalog = [];
  }
  if (!catalogPromise) {
    catalogPromise = api
      .fetchApi("/illustrious/lora-catalog")
      .then((res) => res.json())
      .then((data) => {
        if (data.error) throw new Error(data.error);
        catalog = data.items || [];
        return catalog;
      })
      .catch((err) => {
        catalogPromise = null;
        throw err;
      });
  }
  return catalogPromise;
}

function childFolders(folder) {
  const prefix = folder ? `${folder}/` : "";
  const counts = new Map();
  for (const item of catalog) {
    const itemFolder = item.folder || "";
    if (prefix) {
      if (itemFolder !== folder && !itemFolder.startsWith(prefix)) continue;
    }
    const rest = prefix ? itemFolder.slice(prefix.length) : itemFolder;
    if (!rest) continue;
    const child = rest.split("/")[0];
    counts.set(child, (counts.get(child) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0], undefined, { sensitivity: "base" }));
}

function filesIn(folder) {
  return catalog
    .filter((item) => (item.folder || "") === folder)
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: "base" }));
}

function paintSelection(node) {
  const names = new Set((node.__illStack || []).map((item) => item.name));
  node.__illGallery.root.querySelectorAll(".ill-card").forEach((card) => {
    card.classList.toggle("ill-on", names.has(card.dataset.name));
  });
}

function renderCrumbs(node) {
  const ui = node.__illGallery;
  ui.crumbs.replaceChildren();
  const all = document.createElement("button");
  all.type = "button";
  all.textContent = "All";
  all.addEventListener("click", () => {
    ui.folder = "";
    ui.search.value = "";
    ui.query = "";
    renderGrid(node);
  });
  ui.crumbs.appendChild(all);
  if (!ui.folder) return;
  const parts = ui.folder.split("/");
  let path = "";
  for (const part of parts) {
    path = path ? `${path}/${part}` : part;
    const target = path;
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = part;
    button.addEventListener("click", () => {
      ui.folder = target;
      ui.search.value = "";
      ui.query = "";
      renderGrid(node);
    });
    ui.crumbs.appendChild(button);
  }
}

function renderStack(node) {
  const ui = node.__illGallery;
  const stack = node.__illStack || [];
  ui.stackHead.textContent = `Stack (${stack.length})`;
  if (ui.launcherSummary) {
    ui.launcherSummary.textContent = stack.length
      ? `${stack.length} LoRA${stack.length === 1 ? "" : "s"} in stack`
      : "No LoRAs stacked";
  }
  renderLauncherStack(node);
  renderLauncherPromptStack(node);
  ui.stack.replaceChildren();
  if (!stack.length) {
    const empty = document.createElement("div");
    empty.className = "ill-stack-empty";
    empty.textContent = "Click a preview to add that LoRA. Click it again to take it off.";
    ui.stack.appendChild(empty);
    return;
  }

  stack.forEach((item, index) => {
    const row = document.createElement("div");
    row.className = item.on ? "ill-row" : "ill-row off";

    const enabled = document.createElement("input");
    enabled.type = "checkbox";
    enabled.checked = item.on;
    enabled.title = "Apply this LoRA";
    enabled.addEventListener("change", () => {
      item.on = enabled.checked;
      row.className = item.on ? "ill-row" : "ill-row off";
      commit(node);
    });

    const body = document.createElement("div");
    const name = document.createElement("div");
    name.className = "ill-row-name";
    name.textContent = item.name.split("/").pop().replace(/\.safetensors$/i, "");
    const path = document.createElement("div");
    path.className = "ill-row-path";
    path.textContent = item.name;
    const strengths = document.createElement("div");
    strengths.className = "ill-strengths";
    strengths.append(
      labeledNumber("model", item.strength_model, (value) => {
        item.strength_model = value;
        commit(node);
      }),
      labeledNumber("clip", item.strength_clip, (value) => {
        item.strength_clip = value;
        commit(node);
      })
    );
    const preset = document.createElement("select");
    const current = document.createElement("option");
    current.value = item.preset || "default";
    current.textContent = item.preset === "default" ? "default (original)" : item.preset || "default (original)";
    preset.appendChild(current);
    const trigger = document.createElement("textarea");
    trigger.value = item.trigger || "";
    trigger.placeholder = "Trigger words sent out the activation output";
    trigger.addEventListener("input", () => {
      item.trigger = trigger.value;
      item.trigger_loaded = true;
      commit(node);
    });
    const tags = document.createElement("div");
    tags.className = "ill-row-tags";
    renderTagChips(tags, item.__tags || []);

    const saveRow = document.createElement("div");
    saveRow.className = "ill-row-save";
    const presetName = document.createElement("input");
    presetName.type = "text";
    presetName.placeholder = "name for a new trigger";
    const status = document.createElement("span");
    status.className = "ill-save-status";
    const addBtn = actionButton("Add", () => saveRowPreset(node, item, "add", preset, trigger, presetName, status));
    const updateBtn = actionButton("Update", () => saveRowPreset(node, item, "update", preset, trigger, presetName, status));
    const useTags = actionButton("Add tags to trigger", () => addTagsToTrigger(node, item, trigger, status));
    saveRow.append(presetName, addBtn, updateBtn, useTags, status);

    preset.addEventListener("change", () => {
      const known = (item.__triggers || []).find((entry) => entry.name === preset.value);
      item.preset = preset.value;
      if (known) {
        item.trigger = known.text || "";
        item.trigger_loaded = true;
        trigger.value = item.trigger;
      }
      commit(node);
      status.style.color = "#9c9";
      status.textContent = "Saving…";
      postTriggerPreset(item, "select", item.preset, item.trigger)
        .then((data) => {
          item.__triggers = data.presets || item.__triggers;
          item.preset = data.active || item.preset;
          item.trigger = data.activation_text ?? item.trigger;
          item.trigger_loaded = true;
          trigger.value = item.trigger;
          fillPresetOptions(preset, item.__triggers, item.preset);
          patchInfoCache(item.name, {
            triggers: data.presets,
            active_trigger: data.active,
            activation_text: data.activation_text,
          });
          commit(node);
          status.textContent = `Using ${item.preset}`;
        })
        .catch((err) => {
          status.style.color = "#f99";
          status.textContent = String(err);
        });
    });

    body.append(name, path, strengths, preset, trigger, tags, saveRow);

    const actions = document.createElement("div");
    actions.className = "ill-row-actions";
    actions.append(
      actionButton("Up", () => moveItem(node, index, -1)),
      actionButton("Down", () => moveItem(node, index, 1)),
      actionButton("Remove", () => {
        node.__illStack.splice(index, 1);
        commit(node);
        renderStack(node);
        paintSelection(node);
      })
    );

    row.append(enabled, thumb(item.name), body, actions);
    ui.stack.appendChild(row);
    hydratePresets(node, item, preset, trigger, tags);
  });
}

function renderLauncherStack(node) {
  const ui = node.__illGallery;
  const host = ui?.launcherStack;
  if (!host) return;
  host.replaceChildren();
  for (const [index, item] of (node.__illStack || []).entries()) {
    const row = document.createElement("div");
    row.className = item.on ? "ill-launcher-row" : "ill-launcher-row off";
    const enabled = document.createElement("input");
    enabled.type = "checkbox";
    enabled.checked = item.on;
    enabled.title = "Apply this LoRA";
    enabled.addEventListener("change", () => {
      item.on = enabled.checked;
      commit(node);
      renderStack(node);
    });
    const image = thumb(item.name, "ill-launcher-thumb-fallback");
    image.classList.add("ill-launcher-thumb");
    const body = document.createElement("div");
    body.className = "ill-launcher-row-body";
    const name = document.createElement("strong");
    name.textContent = item.name.split("/").pop().replace(/\.safetensors$/i, "");
    const controls = document.createElement("div");
    controls.className = "ill-launcher-strengths";
    const modelCtl = compactStrength("model", item.strength_model, (value) => {
      item.strength_model = value;
      if (item.locked && item.strength_clip !== value) {
        item.strength_clip = value;
        clipCtl.set(value);
      }
      commit(node);
    });
    const clipCtl = compactStrength("clip", item.strength_clip, (value) => {
      item.strength_clip = value;
      if (item.locked && item.strength_model !== value) {
        item.strength_model = value;
        modelCtl.set(value);
      }
      commit(node);
    });
    controls.append(modelCtl, clipCtl);
    const syncbar = document.createElement("div");
    syncbar.className = "ill-launcher-syncbar";
    const lockBtn = document.createElement("button");
    lockBtn.type = "button";
    lockBtn.className = "ill-mini-toggle";
    const paintLock = () => {
      lockBtn.textContent = item.locked ? "🔒 Locked" : "🔓 Lock";
      lockBtn.title = item.locked ? "Clip follows model — click to unlock" : "Lock clip to model strength — click to lock";
      lockBtn.setAttribute("aria-pressed", item.locked ? "true" : "false");
    };
    paintLock();
    lockBtn.addEventListener("click", () => {
      item.locked = !item.locked;
      if (item.locked && item.strength_clip !== item.strength_model) {
        item.strength_clip = item.strength_model;
        clipCtl.set(item.strength_clip);
      }
      commit(node);
      paintLock();
    });
    const resetBtn = document.createElement("button");
    resetBtn.type = "button";
    resetBtn.className = "ill-mini-toggle";
    resetBtn.textContent = "Reset";
    resetBtn.title = "Reset model and clip to 1";
    resetBtn.addEventListener("click", () => {
      item.strength_model = 1;
      item.strength_clip = 1;
      modelCtl.set(1);
      clipCtl.set(1);
      commit(node);
    });
    syncbar.append(lockBtn, resetBtn);
    const strengthBlock = document.createElement("div");
    strengthBlock.className = "ill-launcher-strength-block";
    strengthBlock.append(syncbar, controls);
    body.append(name, strengthBlock);
    const remove = actionButton("×", () => {
      node.__illStack.splice(index, 1);
      commit(node);
      renderStack(node);
      paintSelection(node);
    });
    remove.className = "ill-launcher-remove";
    // Reorder controls (up/down arrows) — fork parity.
    const order = document.createElement("div");
    order.className = "ill-launcher-order";
    const up = actionButton("▲", () => moveItem(node, index, -1));
    up.className = "ill-launcher-move";
    up.title = "Move up";
    up.disabled = index === 0;
    const down = actionButton("▼", () => moveItem(node, index, 1));
    down.className = "ill-launcher-move";
    down.title = "Move down";
    down.disabled = index === (node.__illStack || []).length - 1;
    order.append(up, down);
    row.append(enabled, image, body, order, remove);

    // Compact "edit trigger words" section per stacked LoRA (restores the
    // previous trigger editor on the visible stack, reusing preset storage).
    const trigToggle = actionButton("Triggers", () => {
      const panel = row.querySelector(".ill-launcher-trig");
      if (panel) panel.hidden = !panel.hidden;
      trigToggle.textContent = panel && !panel.hidden ? "Triggers ▾" : "Triggers";
    });
    trigToggle.className = "ill-launcher-trig-toggle";
    trigToggle.title = "Edit trigger words sent out the activation output";
    const trigPanel = buildLauncherTriggerEditor(node, item);
    trigPanel.hidden = true;
    body.appendChild(trigToggle);
    row.appendChild(trigPanel);
    host.appendChild(row);
  }
}

function buildLauncherTriggerEditor(node, item) {
  const panel = document.createElement("div");
  panel.className = "ill-launcher-trig";

  const preset = document.createElement("select");
  preset.className = "ill-launcher-trig-preset";
  const current = document.createElement("option");
  current.value = item.preset || "default";
  current.textContent = item.preset === "default" ? "default (original)" : item.preset || "default (original)";
  preset.appendChild(current);

  const trigger = document.createElement("textarea");
  trigger.className = "ill-launcher-trig-text";
  trigger.value = item.trigger || "";
  trigger.placeholder = "Trigger words sent out the activation output";
  trigger.rows = 2;
  trigger.addEventListener("input", () => {
    item.trigger = trigger.value;
    item.trigger_loaded = true;
    commit(node);
  });

  const tags = document.createElement("div");
  tags.className = "ill-row-tags ill-launcher-trig-tags";

  const saveRow = document.createElement("div");
  saveRow.className = "ill-row-save ill-launcher-trig-save";
  const presetName = document.createElement("input");
  presetName.type = "text";
  presetName.placeholder = "name for a new trigger";
  const status = document.createElement("span");
  status.className = "ill-save-status";
  const addBtn = actionButton("Add", () => saveRowPreset(node, item, "add", preset, trigger, presetName, status));
  const updateBtn = actionButton("Update", () => saveRowPreset(node, item, "update", preset, trigger, presetName, status));
  const useTags = actionButton("Add tags to trigger", () => addTagsToTrigger(node, item, trigger, status));
  saveRow.append(presetName, addBtn, updateBtn, useTags, status);

  preset.addEventListener("change", () => {
    const known = (item.__triggers || []).find((entry) => entry.name === preset.value);
    item.preset = preset.value;
    if (known) {
      item.trigger = known.text || "";
      item.trigger_loaded = true;
      trigger.value = item.trigger;
    }
    commit(node);
    status.style.color = "#9c9";
    status.textContent = "Saving…";
    postTriggerPreset(item, "select", item.preset, item.trigger)
      .then((data) => {
        item.__triggers = data.presets || item.__triggers;
        item.preset = data.active || item.preset;
        item.trigger = data.activation_text ?? item.trigger;
        item.trigger_loaded = true;
        trigger.value = item.trigger;
        fillPresetOptions(preset, item.__triggers, item.preset);
        patchInfoCache(item.name, {
          triggers: data.presets,
          active_trigger: data.active,
          activation_text: data.activation_text,
        });
        commit(node);
        status.textContent = `Using ${item.preset}`;
      })
      .catch((err) => {
        status.style.color = "#f99";
        status.textContent = String(err);
      });
  });

  panel.append(preset, trigger, tags, saveRow);
  hydratePresets(node, item, preset, trigger, tags);
  return panel;
}

function renderLauncherPromptStack(node) {
  const ui = node.__illGallery;
  const host = ui?.launcherPromptStack;
  if (!host || !ui.combined) return;
  host.hidden = false;
  const prompts = Array.isArray(node.__illPromptStack) ? node.__illPromptStack : [];
  host.replaceChildren();
  const header = document.createElement("div");
  header.className = "ill-launcher-prompt-stack-head";
  const title = document.createElement("strong");
  const negCount = prompts.filter((item) => item?.neg && item?.on !== false).length;
  title.textContent = `Prompt Stack (${prompts.length})${negCount ? ` · ${negCount} neg` : ""}`;
  const separator = document.createElement("select");
  separator.className = "ill-launcher-separator";
  for (const [value, label] of [["comma", "comma"], ["newline", "newline"], ["space", "space"]]) {
    separator.appendChild(new Option(label, value));
  }
  const separatorWidget = promptSeparatorWidget(node);
  separator.value = separatorWidget?.value || "comma";
  separator.addEventListener("change", () => {
    if (separatorWidget) separatorWidget.value = separator.value;
    node.setDirtyCanvas?.(true, true);
  });
  header.append(title, separator);
  host.appendChild(header);
  for (const [index, item] of prompts.entries()) {
    const row = document.createElement("div");
    row.className = item.on ? "ill-launcher-prompt-row" : "ill-launcher-prompt-row off";
    const enabled = document.createElement("input");
    enabled.type = "checkbox";
    enabled.checked = item.on;
    enabled.title = "Include this prompt";
    enabled.addEventListener("change", () => {
      item.on = enabled.checked;
      commitCombinedPromptStack(node);
      renderLauncherPromptStack(node);
      node.setDirtyCanvas?.(true, true);
    });
    const body = document.createElement("div");
    body.className = "ill-launcher-prompt-body";
    // Editable prompt name (fork parity: stacked prompts are editable).
    const name = document.createElement("input");
    name.type = "text";
    name.className = "ill-launcher-prompt-name";
    name.value = item.name || "prompt";
    name.placeholder = "prompt name";
    name.addEventListener("input", () => {
      item.name = name.value;
      commitCombinedPromptStack(node);
      node.setDirtyCanvas?.(true, true);
    });
    const text = document.createElement("textarea");
    text.value = item.text || "";
    text.addEventListener("input", () => {
      item.text = text.value;
      commitCombinedPromptStack(node);
      node.setDirtyCanvas?.(true, true);
    });
    body.append(name, text);
    // Route this entry to the positive or the neg_prompt output lead.
    const route = actionButton(item.neg ? "neg" : "pos", () => {
      item.neg = !item.neg;
      commitCombinedPromptStack(node);
      renderLauncherPromptStack(node);
      node.setDirtyCanvas?.(true, true);
    });
    route.className = "ill-launcher-move";
    route.title = item.neg ? "Sends to the neg_prompt output (click for positive)" : "Sends to the prompt output (click for negative)";
    route.style.minWidth = "34px";
    const remove = actionButton("×", () => {
      node.__illPromptStack.splice(index, 1);
      commitCombinedPromptStack(node);
      renderLauncherPromptStack(node);
      renderCompactPromptTree(node);
      node.setDirtyCanvas?.(true, true);
    });
    remove.className = "ill-launcher-remove";
    // Reorder controls (up/down arrows) for the combined prompt stack.
    const order = document.createElement("div");
    order.className = "ill-launcher-order";
    const up = actionButton("▲", () => movePromptItem(node, index, -1));
    up.className = "ill-launcher-move";
    up.title = "Move up";
    up.disabled = index === 0;
    const down = actionButton("▼", () => movePromptItem(node, index, 1));
    down.className = "ill-launcher-move";
    down.title = "Move down";
    down.disabled = index === prompts.length - 1;
    order.append(up, down);
    row.append(enabled, body, route, order, remove);
    host.appendChild(row);
  }
}

function movePromptItem(node, index, delta) {
  const stack = node.__illPromptStack || [];
  const next = index + delta;
  if (next < 0 || next >= stack.length) return;
  const [item] = stack.splice(index, 1);
  stack.splice(next, 0, item);
  commitCombinedPromptStack(node);
  renderLauncherPromptStack(node);
  node.setDirtyCanvas?.(true, true);
}

function compactStrength(label, value, onChange) {
  const wrap = document.createElement("label");
  wrap.className = "ill-launcher-strength";
  const caption = document.createElement("span");
  caption.textContent = label;
  const sliderWrap = document.createElement("span");
  sliderWrap.className = "ill-launcher-slider";
  const bubble = document.createElement("span");
  bubble.className = "ill-launcher-slider-val";
  bubble.setAttribute("aria-hidden", "true");
  const range = document.createElement("input");
  range.type = "range";
  range.min = "-10";
  range.max = "10";
  range.step = "0.1";
  range.value = Number.isFinite(Number(value)) ? String(value) : "1";
  const number = document.createElement("input");
  number.type = "number";
  number.min = "-10";
  number.max = "10";
  number.step = "0.1";
  number.value = range.value;
  // Quantize to 0.1 so slider float dust (e.g. 0.30000000000000004) never
  // lands in the saved workflow.
  const clean = (raw) => {
    const next = Number(raw);
    if (!Number.isFinite(next)) return null;
    return Math.round(next * 10) / 10;
  };
  const paint = (next) => {
    bubble.textContent = next === 0 ? "0" : String(next);
    number.value = String(next);
    range.value = String(Math.max(-10, Math.min(10, next)));
  };
  const update = (raw) => {
    const next = clean(raw);
    if (next === null) return;
    paint(next);
    onChange(next);
  };
  range.addEventListener("input", () => update(range.value));
  number.addEventListener("change", () => update(number.value));
  const initial = clean(range.value);
  paint(initial === null ? 1 : initial);
  sliderWrap.append(bubble, range);
  wrap.append(caption, sliderWrap, number);
  // UI-only sync (no onChange): the caller writes the model value first.
  wrap.set = (raw) => {
    const next = clean(raw);
    if (next !== null) paint(next);
  };
  return wrap;
}

function renderTagChips(container, tags) {
  container.replaceChildren();
  for (const value of tags || []) {
    const chip = document.createElement("span");
    chip.className = "ill-tag-chip";
    chip.textContent = String(value);
    container.appendChild(chip);
  }
  container.hidden = !container.childElementCount;
}

function addTagsToTrigger(node, item, trigger, status) {
  const tags = (item.__tags || []).map((tag) => String(tag || "").trim()).filter(Boolean);
  if (!tags.length) {
    status.style.color = "#f99";
    status.textContent = "No Civitai tags found in this LoRA's sidecar";
    return;
  }
  const current = String(trigger.value || "").trim();
  const currentLower = current.toLowerCase();
  const additions = tags.filter((tag) => !currentLower.includes(tag.toLowerCase()));
  if (additions.length) trigger.value = [current, ...additions].filter(Boolean).join(", ");
  item.trigger = trigger.value;
  item.trigger_loaded = true;
  commit(node);
  status.style.color = "#9c9";
  status.textContent = additions.length
    ? `Added ${additions.length} Civitai tags to the live trigger; use Add or Update to save the preset`
    : "Civitai tags are already in the trigger";
}

function labeledNumber(label, value, onChange) {
  const wrap = document.createElement("label");
  wrap.textContent = label;
  wrap.style.display = "flex";
  wrap.style.gap = "4px";
  wrap.style.alignItems = "center";
  const input = document.createElement("input");
  input.type = "number";
  input.step = "0.05";
  input.min = "-10";
  input.max = "10";
  input.value = Number.isFinite(value) ? String(value) : "1";
  input.addEventListener("input", () => {
    const next = Number(input.value);
    if (Number.isFinite(next)) onChange(next);
  });
  wrap.appendChild(input);
  return wrap;
}

function actionButton(text, onClick) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = text;
  button.addEventListener("click", onClick);
  return button;
}

function moveItem(node, index, delta) {
  const stack = node.__illStack;
  const next = index + delta;
  if (next < 0 || next >= stack.length) return;
  const [item] = stack.splice(index, 1);
  stack.splice(next, 0, item);
  commit(node);
  renderStack(node);
}

async function hydratePresets(node, item, preset, trigger, tagsElement) {
  try {
    const data = await infoFor(item.name);
    if (!node.__illStack.includes(item)) return;
    const triggers = data.triggers || [];
    item.__triggers = triggers;
    item.__tags = Array.isArray(data.tags) ? data.tags : [];
    renderTagChips(tagsElement, item.__tags);
    const selected = item.preset || data.active_trigger || "default";
    const source = triggers.length ? triggers : [{ name: selected, text: item.trigger || "" }];
    fillPresetOptions(preset, source, selected);
    if (!item.trigger_loaded && !item.trigger) {
      item.trigger = data.activation_text || "";
      item.preset = data.active_trigger || "default";
      item.trigger_loaded = true;
      trigger.value = item.trigger;
      if ([...preset.options].some((option) => option.value === item.preset)) preset.value = item.preset;
      commit(node);
    }
  } catch {
    /* The row still keeps the trigger saved on the node. */
  }
}

async function saveRowPreset(node, item, action, preset, trigger, presetName, status) {
  const text = trigger.value ?? "";
  item.trigger = text;
  item.trigger_loaded = true;
  commit(node);
  let name = preset.value;
  if (action === "add") {
    name = (presetName.value || "").trim();
    if (!name) {
      status.style.color = "#f99";
      status.textContent = "Type a name, then Add";
      return;
    }
  }
  status.style.color = "#9c9";
  status.textContent = "Saving…";
  try {
    const data = await postTriggerPreset(item, action, name, text);
    item.__triggers = data.presets || item.__triggers || [];
    item.preset = data.active || item.preset;
    item.trigger = data.activation_text ?? text;
    item.trigger_loaded = true;
    trigger.value = item.trigger;
    fillPresetOptions(preset, item.__triggers, item.preset);
    patchInfoCache(item.name, {
      triggers: data.presets,
      active_trigger: data.active,
      activation_text: data.activation_text,
    });
    commit(node);
    if (action === "add") {
      presetName.value = "";
      status.textContent = `Added ${item.preset}. default is unchanged`;
    } else {
      status.textContent = `Updated ${item.preset}`;
    }
  } catch (err) {
    status.style.color = "#f99";
    status.textContent = String(err);
  }
}

function setGalleryMode(node, mode) {
  const ui = node.__illGallery;
  window.clearTimeout(ui.downloadTimer);
  ui.mode = ["discover", "downloads", "settings"].includes(mode) ? mode : "local";
  ui.search.value = ui.mode === "discover" ? ui.discoverQuery : ui.query;
  ui.search.placeholder = ui.mode === "discover" ? "Search Civitai models" : "Filter local models";
  ui.search.hidden = ui.mode === "downloads" || ui.mode === "settings";
  ui.sort.hidden = ui.mode !== "discover";
  ui.localMode.classList.toggle("ill-mode-active", ui.mode === "local");
  ui.discoverMode.classList.toggle("ill-mode-active", ui.mode === "discover");
  ui.downloadMode.classList.toggle("ill-mode-active", ui.mode === "downloads");
  ui.settingsMode.classList.toggle("ill-mode-active", ui.mode === "settings");
  if (ui.mode === "discover") void loadDiscover(node, true);
  else if (ui.mode === "downloads") void loadDownloads(node);
  else if (ui.mode === "settings") void loadGallerySettings(node);
  else renderGrid(node);
}

function renderGrid(node) {
  const ui = node.__illGallery;
  if (ui.mode === "discover") {
    renderDiscoverGrid(node);
    return;
  }
  ui.grid.replaceChildren();
  ui.crumbs.style.display = "flex";
  renderCrumbs(node);
  renderBrowserSidebar(node);
  if (!catalog.length) {
    ui.status.textContent = "No LoRAs in the model folders.";
    return;
  }

  const query = ui.query.trim().toLowerCase();
  const folder = String(ui.folder || "").toLowerCase();
  const matches = catalog.filter((item) => {
    const name = String(item.name || "").toLowerCase();
    const label = String(item.label || "").toLowerCase();
    const itemFolder = String(item.folder || "").toLowerCase();
    const tags = Array.isArray(item.tags) ? item.tags.map((tag) => String(tag).toLowerCase()) : [];
    if (folder && itemFolder !== folder && !itemFolder.startsWith(`${folder}/`)) return false;
    if (query && !name.includes(query) && !label.includes(query) && !tags.some((tag) => tag.includes(query))) return false;
    if (ui.localBaseModel && String(item.base_model || "").toLowerCase() !== ui.localBaseModel.toLowerCase()) return false;
    if (ui.localTag && !tags.some((tag) => tag === ui.localTag.toLowerCase())) return false;
    return true;
  });
  ui.status.textContent = `${matches.length} LoRA${matches.length === 1 ? "" : "s"}`;
  const cards = document.createElement("div");
  cards.className = "ill-cards";
  for (const item of matches) cards.appendChild(cardButton(node, item));
  ui.grid.appendChild(cards);
  paintSelection(node);
}

function renderBrowserSidebar(node) {
  const ui = node.__illGallery;
  if (!ui.sidebar) return;
  ui.sidebar.replaceChildren();
  const addGroupTitle = (text) => {
    const title = document.createElement("div");
    title.className = "ill-sidebar-title";
    title.textContent = text;
    ui.sidebar.appendChild(title);
  };
  if (ui.mode === "downloads" || ui.mode === "settings") {
    addGroupTitle(ui.mode === "downloads" ? "Download history" : "Gallery settings");
    const note = document.createElement("div");
    note.className = "ill-sidebar-note";
    note.textContent = ui.mode === "downloads"
      ? "This history is stored locally by ModelVault."
      : "Civitai key and download folders are stored in your ComfyUI user folder.";
    ui.sidebar.appendChild(note);
    return;
  }
  if (ui.mode === "discover") {
    const baseModels = [...new Set(ui.discoverItems.map((model) => model.modelVersions?.[0]?.baseModel).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
    const tags = [...new Set(ui.discoverItems.flatMap((model) => Array.isArray(model.tags) ? model.tags : []))]
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
    addGroupTitle("Base Model");
    const base = document.createElement("select");
    base.innerHTML = "";
    const allBase = document.createElement("option");
    allBase.value = "";
    allBase.textContent = "All base models";
    base.appendChild(allBase);
    for (const name of baseModels) {
      const option = document.createElement("option");
      option.value = name;
      option.textContent = name;
      base.appendChild(option);
    }
    if (ui.discoverBaseModel && !baseModels.includes(ui.discoverBaseModel)) {
      const option = document.createElement("option");
      option.value = ui.discoverBaseModel;
      option.textContent = ui.discoverBaseModel;
      base.appendChild(option);
    }
    base.value = ui.discoverBaseModel || "";
    base.addEventListener("change", () => {
      ui.discoverBaseModel = base.value;
      void loadDiscover(node, true);
    });
    ui.sidebar.appendChild(base);
    addGroupTitle("Search Tags");
    const tag = document.createElement("select");
    const allTags = document.createElement("option");
    allTags.value = "";
    allTags.textContent = "All tags";
    tag.appendChild(allTags);
    for (const name of tags) {
      const option = document.createElement("option");
      option.value = name;
      option.textContent = name;
      tag.appendChild(option);
    }
    if (ui.discoverTag && !tags.includes(ui.discoverTag)) {
      const option = document.createElement("option");
      option.value = ui.discoverTag;
      option.textContent = ui.discoverTag;
      tag.appendChild(option);
    }
    tag.value = ui.discoverTag || "";
    tag.addEventListener("change", () => {
      ui.discoverTag = tag.value;
      void loadDiscover(node, true);
    });
    ui.sidebar.appendChild(tag);
    return;
  }

  addGroupTitle("Local Folders");
  const all = actionButton(`All LoRAs  ${catalog.length}`, () => {
    ui.folder = "";
    renderGrid(node);
  });
  all.className = ui.folder ? "ill-tree-item" : "ill-tree-item selected";
  ui.sidebar.appendChild(all);

  const root = { path: "", name: "", children: new Map(), count: 0 };
  const nodes = new Map([["", root]]);
  for (const item of catalog) {
    const parts = String(item.folder || "").replaceAll("\\", "/").split("/").filter(Boolean);
    let path = "";
    let parent = root;
    for (const part of parts) {
      path = path ? `${path}/${part}` : part;
      if (!nodes.has(path)) {
        const child = { path, name: part, children: new Map(), count: 0 };
        nodes.set(path, child);
        parent.children.set(part, child);
      }
      parent = nodes.get(path);
      parent.count += 1;
    }
  }
  const drawTree = (parent, depth = 0) => {
    const children = [...parent.children.values()].sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
    );
    for (const child of children) {
      const row = document.createElement("div");
      row.className = "ill-folder-tree-row";
      row.style.paddingLeft = `${Math.min(depth, 5) * 9}px`;
      if (child.children.size) {
        const expand = actionButton(ui.expandedFolders[child.path] ? "▾" : "▸", () => {
          ui.expandedFolders[child.path] = !ui.expandedFolders[child.path];
          renderBrowserSidebar(node);
        });
        expand.className = "ill-folder-expand";
        expand.setAttribute("aria-label", ui.expandedFolders[child.path] ? "Collapse folder" : "Expand folder");
        row.appendChild(expand);
      } else {
        const spacer = document.createElement("span");
        spacer.className = "ill-folder-expand-spacer";
        row.appendChild(spacer);
      }
      const select = actionButton(`${child.name}  ${child.count}`, () => {
        ui.folder = child.path;
        const parts = child.path.split("/");
        let current = "";
        for (const part of parts.slice(0, -1)) {
          current = current ? `${current}/${part}` : part;
          ui.expandedFolders[current] = true;
        }
        renderGrid(node);
      });
      select.className = child.path === ui.folder ? "ill-tree-item selected" : "ill-tree-item";
      select.title = child.path;
      row.appendChild(select);
      ui.sidebar.appendChild(row);
      if (child.children.size && ui.expandedFolders[child.path]) drawTree(child, depth + 1);
    }
  };
  drawTree(root);

  addGroupTitle("Base Model");
  const baseModels = [...new Set(catalog.map((item) => String(item.base_model || "").trim()).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
  const base = document.createElement("select");
  base.appendChild(new Option("All base models", ""));
  for (const name of baseModels) base.appendChild(new Option(name, name));
  base.value = ui.localBaseModel || "";
  base.addEventListener("change", () => {
    ui.localBaseModel = base.value;
    renderGrid(node);
  });
  ui.sidebar.appendChild(base);

  addGroupTitle("Tags");
  const tagNames = [...new Set(catalog.flatMap((item) => Array.isArray(item.tags) ? item.tags : []).map((tag) => String(tag).trim()).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
  const tag = document.createElement("select");
  tag.appendChild(new Option("All tags", ""));
  for (const name of tagNames) tag.appendChild(new Option(name, name));
  tag.value = ui.localTag || "";
  tag.addEventListener("change", () => {
    ui.localTag = tag.value;
    renderGrid(node);
  });
  ui.sidebar.appendChild(tag);
}

function renderDiscoverGrid(node) {
  const ui = node.__illGallery;
  ui.grid.replaceChildren();
  ui.crumbs.style.display = "none";
  renderBrowserSidebar(node);
  if (ui.discoverError) {
    ui.status.textContent = ui.discoverError;
  } else {
    const count = ui.discoverItems.length;
    ui.status.textContent = `${count} Civitai LoRAs${ui.discoverCursor ? " · more available" : ""}`;
  }

  const cards = document.createElement("div");
  cards.className = "ill-cards";
  for (const model of ui.discoverItems) {
    const version = (model.modelVersions || [])[0] || {};
    const images = Array.isArray(version.images) ? version.images : [];
    const preview = images.find((image) => image && image.url && !/video/i.test(String(image.type || "")));
    const card = document.createElement("article");
    card.className = "ill-card ill-remote-card";
    const img = document.createElement("img");
    img.alt = "";
    img.loading = "lazy";
    if (preview?.url) img.src = preview.url;
    else img.style.display = "none";
    img.onerror = () => { img.style.display = "none"; };
    const title = document.createElement("div");
    title.className = "ill-card-name";
    title.textContent = model.name || "Untitled Civitai model";
    const meta = document.createElement("div");
    meta.className = "ill-remote-meta";
    const size = version.files?.find((file) => file.primary)?.sizeKB || version.files?.[0]?.sizeKB;
    meta.textContent = [version.baseModel || "", size ? `${Math.round(size / 1024)} MB` : ""].filter(Boolean).join(" · ");
    const actions = document.createElement("div");
    actions.className = "ill-remote-actions";
    const download = actionButton("Download", () => queueCivitaiLora(node, model, false));
    const downloadAdd = actionButton("Download + add", () => queueCivitaiLora(node, model, true));
    actions.append(download, downloadAdd);
    card.append(img, title, meta, actions);
    cards.appendChild(card);
  }
  if (!ui.discoverItems.length && !ui.discoverLoading) {
    const empty = document.createElement("div");
    empty.className = "ill-stack-empty";
    empty.textContent = ui.discoverError || "Search Civitai LoRAs. Add an API key in Settings if results are restricted.";
    cards.appendChild(empty);
  }
  ui.grid.appendChild(cards);

  if (ui.discoverCursor) {
    const more = actionButton(ui.discoverLoading ? "Loading…" : "Load more", () => loadDiscover(node, false));
    more.disabled = ui.discoverLoading;
    more.className = "ill-discover-more";
    ui.grid.appendChild(more);
  }
}

async function loadDiscover(node, reset = true) {
  const ui = node.__illGallery;
  if (ui.discoverLoading) return;
  if (!reset && !ui.discoverCursor) return;
  ui.discoverLoading = true;
  ui.discoverError = "";
  if (reset) {
    ui.discoverItems = [];
    ui.discoverCursor = "";
  }
  renderDiscoverGrid(node);
  const params = new URLSearchParams({
    kind: "lora",
    query: ui.discoverQuery || "",
    sort: ui.discoverSort || "Highest Rated",
    limit: "40",
  });
  if (ui.discoverBaseModel) params.set("baseModels", ui.discoverBaseModel);
  if (ui.discoverTag) params.set("tag", ui.discoverTag);
  if (!reset && ui.discoverCursor) params.set("cursor", ui.discoverCursor);
  try {
    const response = await api.fetchApi(`/illustrious/gallery/search?${params.toString()}`);
    const data = await response.json();
    if (!response.ok || data?.error) throw new Error(data?.error || `Search failed (${response.status})`);
    const seen = new Set(ui.discoverItems.map((item) => String(item.id)));
    for (const model of data.items || []) {
      if (!seen.has(String(model.id))) {
        seen.add(String(model.id));
        ui.discoverItems.push(model);
      }
    }
    ui.discoverCursor = data?.metadata?.nextCursor || "";
  } catch (error) {
    ui.discoverError = `Civitai search failed: ${String(error?.message || error)}`;
  } finally {
    ui.discoverLoading = false;
    renderDiscoverGrid(node);
  }
}

async function loadDownloads(node) {
  const ui = node.__illGallery;
  if (ui.downloadsLoading) return;
  ui.downloadsLoading = true;
  window.clearTimeout(ui.downloadTimer);
  ui.grid.replaceChildren();
  ui.crumbs.style.display = "none";
  renderBrowserSidebar(node);
  ui.status.textContent = "Loading download history…";
  try {
    const response = await api.fetchApi("/illustrious/gallery/downloads");
    const data = await response.json();
    if (!response.ok || data?.success === false) throw new Error(data?.error || `Request failed (${response.status})`);
    ui.downloadItems = Array.isArray(data.items) ? data.items : [];
    renderDownloadHistory(node);
    const active = ui.downloadItems.some((job) => ["queued", "downloading"].includes(job.status));
    if (active && ui.overlay && ui.mode === "downloads") {
      ui.downloadTimer = window.setTimeout(() => {
        void loadDownloads(node);
      }, 2500);
    }
  } catch (error) {
    ui.status.textContent = `Could not load downloads: ${String(error?.message || error)}`;
  } finally {
    ui.downloadsLoading = false;
  }
}

function renderDownloadHistory(node) {
  const ui = node.__illGallery;
  ui.grid.replaceChildren();
  renderBrowserSidebar(node);
  const jobs = [...(ui.downloadItems || [])].sort((a, b) => Number(b.created_at || 0) - Number(a.created_at || 0));
  const active = jobs.filter((job) => ["queued", "downloading"].includes(job.status)).length;
  ui.status.textContent = `${active} active · ${jobs.length - active} finished`;
  const toolbar = document.createElement("div");
  toolbar.className = "ill-download-toolbar";
  const clear = actionButton("Clear finished", async () => {
    await postGalleryDownloadAction({ action: "clear_finished" }, node);
  });
  toolbar.append(clear);
  ui.grid.appendChild(toolbar);
  if (!jobs.length) {
    const empty = document.createElement("div");
    empty.className = "ill-stack-empty";
    empty.textContent = "Downloads queued from Civitai Discover will appear here.";
    ui.grid.appendChild(empty);
    return;
  }
  for (const job of jobs) {
    const row = document.createElement("div");
    row.className = "ill-download-row";
    const info = document.createElement("div");
    info.className = "ill-download-info";
    const title = document.createElement("strong");
    title.textContent = job.model_name || job.filename || "Civitai download";
    const detail = document.createElement("span");
    detail.textContent = [job.version_name, job.status, job.error].filter(Boolean).join(" · ");
    const location = document.createElement("small");
    location.textContent = job.target_path || "";
    info.append(title, detail, location);
    row.appendChild(info);
    if (["queued", "downloading"].includes(job.status)) {
      const progress = document.createElement("progress");
      progress.max = Number(job.total || 0) || 1;
      progress.value = Number(job.progress || 0);
      row.appendChild(progress);
      const cancel = actionButton("Cancel", () => postGalleryDownloadAction({ action: "cancel", id: job.id }, node));
      row.appendChild(cancel);
    } else {
      const stateLabel = document.createElement("span");
      stateLabel.className = `ill-download-state is-${job.status}`;
      stateLabel.textContent = job.status;
      row.appendChild(stateLabel);
    }
    ui.grid.appendChild(row);
  }
}

async function postGalleryDownloadAction(body, node) {
  const ui = node.__illGallery;
  try {
    const response = await api.fetchApi("/illustrious/gallery/downloads", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await response.json();
    if (!response.ok || data?.success === false) throw new Error(data?.error || `Request failed (${response.status})`);
    await loadDownloads(node);
  } catch (error) {
    ui.status.textContent = String(error?.message || error);
  }
}

async function loadGallerySettings(node) {
  const ui = node.__illGallery;
  ui.grid.replaceChildren();
  ui.crumbs.style.display = "none";
  renderBrowserSidebar(node);
  ui.status.textContent = "Loading settings…";
  try {
    const response = await api.fetchApi("/illustrious/gallery/settings");
    const config = await response.json();
    if (!response.ok) throw new Error(config?.error || `Request failed (${response.status})`);
    ui.settings = config;
    renderGallerySettings(node);
  } catch (error) {
    ui.status.textContent = `Could not load settings: ${String(error?.message || error)}`;
  }
}

function renderGallerySettings(node) {
  const ui = node.__illGallery;
  ui.grid.replaceChildren();
  renderBrowserSidebar(node);
  ui.status.textContent = "Gallery settings";
  const form = document.createElement("div");
  form.className = "ill-gallery-settings";
  const heading = document.createElement("h3");
  heading.textContent = "Civitai connection";
  const keyLabel = document.createElement("label");
  keyLabel.textContent = "Civitai API key";
  const key = document.createElement("input");
  key.type = "password";
  key.placeholder = ui.settings?.api_key_set ? "Saved key — leave blank to keep it" : "Optional; needed for restricted downloads";
  const clearKeyLabel = document.createElement("label");
  clearKeyLabel.className = "ill-gallery-check";
  const clearKey = document.createElement("input");
  clearKey.type = "checkbox";
  clearKeyLabel.append(clearKey, document.createTextNode(" Clear saved key"));
  const nsfwLabel = document.createElement("label");
  nsfwLabel.className = "ill-gallery-check";
  const nsfw = document.createElement("input");
  nsfw.type = "checkbox";
  nsfw.checked = Boolean(ui.settings?.allow_nsfw);
  nsfwLabel.append(nsfw, document.createTextNode(" Allow NSFW results"));
  const foldersHeading = document.createElement("h3");
  foldersHeading.textContent = "Download locations";
  const loraLabel = document.createElement("label");
  loraLabel.textContent = "LoRAs";
  const loraDir = document.createElement("input");
  loraDir.value = ui.settings?.download_dirs?.loras || "";
  loraDir.placeholder = ui.settings?.roots?.loras || "ComfyUI default LoRA folder";
  const checkpointLabel = document.createElement("label");
  checkpointLabel.textContent = "Checkpoints";
  const checkpointDir = document.createElement("input");
  checkpointDir.value = ui.settings?.download_dirs?.checkpoints || "";
  checkpointDir.placeholder = ui.settings?.roots?.checkpoints || "ComfyUI default checkpoint folder";
  const status = document.createElement("div");
  status.className = "ill-gallery-settings-status";
  const save = actionButton("Save settings", async () => {
    status.textContent = "Saving…";
    try {
      const payload = {
        allow_nsfw: nsfw.checked,
        clear_api_key: clearKey.checked,
        download_dirs: { loras: loraDir.value.trim(), checkpoints: checkpointDir.value.trim() },
      };
      if (key.value.trim()) payload.civitai_api_key = key.value.trim();
      const response = await api.fetchApi("/illustrious/gallery/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await response.json();
      if (!response.ok || data?.success === false) throw new Error(data?.error || `Request failed (${response.status})`);
      ui.settings = data;
      key.value = "";
      clearKey.checked = false;
      status.textContent = "Settings saved";
    } catch (error) {
      status.textContent = String(error?.message || error);
    }
  });
  form.append(heading, keyLabel, key, clearKeyLabel, nsfwLabel, foldersHeading, loraLabel, loraDir, checkpointLabel, checkpointDir, save, status);
  ui.grid.appendChild(form);
}

async function queueCivitaiLora(node, model, addToStack) {
  const ui = node.__illGallery;
  const version = (model.modelVersions || [])[0] || {};
  const files = Array.isArray(version.files) ? version.files : [];
  const file = files.find((item) => item.primary) || files[0];
  if (!version.id || !file?.id) {
    ui.status.textContent = "No downloadable model file in this version";
    return;
  }
  ui.status.textContent = `Queueing ${model.name || "LoRA"}…`;
  try {
    const downloadResponse = await api.fetchApi("/illustrious/gallery/downloads", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind: "loras",
        model,
        version,
        file,
        subfolder: ui.downloadSubfolder || "",
      }),
    });
    const downloadData = await downloadResponse.json();
    if (!downloadResponse.ok || downloadData?.success === false) {
      throw new Error(downloadData?.error || `Download queue failed (${downloadResponse.status})`);
    }
    if (addToStack) {
      const localName = String(downloadData.relative_path || file.name || "");
      if (!localName) throw new Error("Download queued, but no local model path was returned");
      const stack = node.__illStack || (node.__illStack = []);
      if (!stack.some((item) => item.name.toLowerCase() === localName.toLowerCase())) {
        stack.push({
          name: localName.replaceAll("\\", "/"),
          strength_model: 1,
          strength_clip: 1,
          on: true,
          trigger: (version.trainedWords || []).join(", "),
          preset: "default",
          trigger_loaded: true,
        });
        commit(node);
        renderStack(node);
      }
    }
    ui.status.textContent = addToStack
      ? "Download queued and added to stack; it loads after the file finishes downloading"
      : `Download queued: ${model.name || file.name}`;
  } catch (error) {
    ui.status.textContent = String(error?.message || error);
  }
}

function cardButton(node, item) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "ill-card";
  button.dataset.name = item.name;
  button.title = item.name;
  const img = document.createElement("img");
  img.alt = item.label;
  img.loading = "lazy";
  img.src = previewUrl(item.name);
  img.addEventListener("error", () => {
    img.removeAttribute("src");
    img.style.display = "none";
  });
  const label = document.createElement("div");
  label.className = "ill-card-name";
  label.textContent = item.label;
  const meta = document.createElement("div");
  meta.className = "ill-local-meta";
  meta.textContent = item.base_model || "";
  const tags = document.createElement("div");
  tags.className = "ill-local-tags";
  for (const tag of (Array.isArray(item.tags) ? item.tags : []).slice(0, 3)) {
    const chip = document.createElement("span");
    chip.textContent = String(tag);
    tags.appendChild(chip);
  }
  button.append(img, label, meta, tags);
  button.addEventListener("click", () => toggleLora(node, item.name));
  return button;
}

function toggleLora(node, name) {
  const stack = node.__illStack || (node.__illStack = []);
  const index = stack.findIndex((item) => item.name === name);
  if (index >= 0) {
    stack.splice(index, 1);
    commit(node);
    renderStack(node);
    paintSelection(node);
    return;
  }
  const item = {
    name,
    strength_model: 1,
    strength_clip: 1,
    on: true,
    trigger: "",
    preset: "default",
    trigger_loaded: false,
  };
  stack.push(item);
  commit(node);
  renderStack(node);
  paintSelection(node);
}

function fit(node) {
  const base = node?.type === "IllustriousFullStacker" ? 600 : node.type === "IllustriousCombinedStacker" ? 460 : 265;
  const height = node.__illGallery?.promptBrowserOpen ? 610 : base;
  const dom = (node.widgets || []).find((widget) => widget.name === "ill_lora_gallery");
  if (dom) dom.computeSize = () => [node.size[0], height];
  node.setSize([Math.max(node.size[0], 420), height + 40]);
  syncNarrow(node);
}

// Narrow launcher panels (e.g. the app-mode side panel): toggle a class
// instead of container queries so restyling is deterministic.
function syncNarrow(node) {
  try {
    const ui = node?.__illGallery;
    const root = ui?.nodeRoot;
    if (!root || typeof root.clientWidth !== "number") return;
    root.classList.toggle("ill-narrow", root.clientWidth < 480);
  } catch { /* layout stays as-is */ }
}

async function loadCompactPromptLibrary(node, force = false) {
  const ui = node.__illGallery;
  ui.promptStatus.textContent = "Loading saved prompts…";
  try {
    const bridge = window.__illPromptStackAPI;
    const library = typeof bridge?.getLibrary === "function"
      ? await bridge.getLibrary(force)
      : await api.fetchApi("/illustrious/prompts").then((response) => response.json());
    if (library?.error) throw new Error(library.error);
    ui.promptLibrary = {
      groups: Array.isArray(library?.groups) ? library.groups : [],
      prompts: Array.isArray(library?.prompts) ? library.prompts : [],
    };
    ui.promptStatus.textContent = `${ui.promptLibrary.prompts.length} saved prompts`;
    ui.promptLibraryLoaded = true;
    renderCompactPromptTree(node);
  } catch (error) {
    ui.promptStatus.textContent = `Could not load prompt library: ${String(error?.message || error)}`;
    ui.promptTree.replaceChildren();
  }
}

function renderCompactPromptTree(node) {
  const ui = node.__illGallery;
  if (!ui?.promptTree) return;
  ui.promptTree.replaceChildren();
  const library = ui.promptLibrary || { groups: [], prompts: [] };
  const query = String(ui.promptQuery || "").trim().toLowerCase();
  const groupPath = (group) => {
    const names = [];
    const seen = new Set();
    let current = group;
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      names.unshift(current.name);
      current = library.groups.find((item) => item.id === current.parent);
    }
    return names.join(" / ");
  };
  const api = window.__illPromptStackAPI;
  const reload = async () => { await loadCompactPromptLibrary(node, true); };
  const addPrompt = (prompt, path = "") => {
    const wrap = document.createElement("div");
    wrap.className = "ill-prompt-tree-row ill-prompt-editable";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "ill-prompt-tree-prompt";
    button.textContent = `${prompt.name}${path ? `  ·  ${path}` : ""}`;
    button.title = prompt.text || prompt.name;
    button.addEventListener("click", () => {
      const stacker = ui.combined
        ? node
        : (app.graph?._nodes || []).find((item) => item?.type === "IllustriousPromptStacker" || isCombinedLike(item));
      const push = window.__illPromptStackAPI?.pushStackEntry;
      if (!stacker || typeof push !== "function") {
        ui.promptStatus.textContent = "Add an Illustrious Prompt Stacker or Combined Stack Builder node first";
        return;
      }
      const added = push(stacker, { id: prompt.id, name: prompt.name, text: prompt.text, on: true });
      if (ui.combined && added) renderLauncherPromptStack(node);
      ui.promptStatus.textContent = added ? `Added “${prompt.name}” to the Prompt Stacker` : "Could not add that prompt";
    });
    const edit = actionButton("✎", () => openPromptEditor(node, wrap, prompt, reload));
    edit.className = "ill-folder-expand";
    edit.title = "Edit saved prompt";
    wrap.append(button, edit);
    ui.promptTree.appendChild(wrap);
  };

  if (query) {
    const matches = library.prompts.filter((prompt) =>
      [prompt.name, prompt.text, ...(prompt.tags || []), groupPath(library.groups.find((group) => group.id === prompt.group))]
        .join(" ")
        .toLowerCase()
        .includes(query)
    );
    for (const prompt of matches) addPrompt(prompt, groupPath(library.groups.find((group) => group.id === prompt.group)));
    if (!matches.length) ui.promptTree.textContent = "No prompts match this filter.";
    return;
  }

  const promptsIn = (groupId) => library.prompts.filter((prompt) => String(prompt.group || "") === String(groupId || ""));
  for (const prompt of promptsIn("")) addPrompt(prompt);
  const drawGroups = (parentId, depth = 0) => {
    const groups = library.groups
      .filter((group) => String(group.parent || "") === String(parentId || ""))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
    for (const group of groups) {
      const groupRow = document.createElement("div");
      groupRow.className = "ill-prompt-tree-row";
      groupRow.style.paddingLeft = `${Math.min(depth, 4) * 10}px`;
      const children = library.groups.some((item) => item.parent === group.id);
      const directCount = promptsIn(group.id).length;
      const expand = actionButton(ui.promptExpandedGroups[group.id] ? "▾" : "▸", () => {
        ui.promptExpandedGroups[group.id] = !ui.promptExpandedGroups[group.id];
        renderCompactPromptTree(node);
      });
      expand.className = "ill-folder-expand";
      if (!children && !directCount) expand.style.visibility = "hidden";
      const select = actionButton(`${group.name} (${directCount})`, () => {
        ui.promptFolder = group.id;
        ui.promptExpandedGroups[group.id] = !ui.promptExpandedGroups[group.id];
        renderCompactPromptTree(node);
      });
      select.className = "ill-prompt-tree-group";
      select.title = groupPath(group);
      // rename + delete group editing (fork parity)
      const rename = actionButton("✎", () => {
        // Inline rename (Comfy Desktop has no window.prompt).
        const form = document.createElement("div");
        form.className = "ill-prompt-edit-form";
        const input = document.createElement("input");
        input.type = "text";
        input.value = group.name;
        input.placeholder = "Group name";
        const row = document.createElement("div");
        row.className = "ill-row-save";
        const save = actionButton("Save", async () => {
          if (!input.value.trim() || input.value.trim() === group.name) { renderCompactPromptTree(node); return; }
          await window.__illPromptStackAPI?.postAction?.({ action: "rename_group", id: group.id, name: input.value.trim() });
          await reload();
        });
        const cancel = actionButton("Cancel", () => renderCompactPromptTree(node));
        row.append(save, cancel);
        form.append(input, row);
        groupRow.replaceChildren(form);
        input.focus();
        input.select();
      });
      rename.className = "ill-folder-expand";
      rename.title = "Rename group";
      const del = actionButton("×", async () => {
        if (!window.confirm(`Delete group "${group.name}"? Its prompts move up one level.`)) return;
        await window.__illPromptStackAPI?.postAction?.({ action: "delete_group", id: group.id });
        await reload();
      });
      del.className = "ill-folder-expand";
      del.title = "Delete group";
      groupRow.append(expand, select, rename, del);
      ui.promptTree.appendChild(groupRow);
      if (ui.promptExpandedGroups[group.id]) {
        for (const prompt of promptsIn(group.id)) addPrompt(prompt, "");
        drawGroups(group.id, depth + 1);
      }
    }
  };
  drawGroups("");
}

// Inline saved-prompt editor (name + text + tags + group), saving via the
// shared prompt-library actions. `host` is replaced in place.
function openPromptEditor(node, host, prompt, reload) {
  const form = document.createElement("div");
  form.className = "ill-prompt-edit-form";
  const name = document.createElement("input");
  name.type = "text";
  name.value = prompt.name || "";
  name.placeholder = "Name";
  const text = document.createElement("textarea");
  text.value = prompt.text || "";
  text.placeholder = "Prompt text";
  const tags = document.createElement("input");
  tags.type = "text";
  tags.value = Array.isArray(prompt.tags) ? prompt.tags.join(", ") : "";
  tags.placeholder = "Tags, separated by commas";
  const group = promptGroupSelect(node, prompt.group);
  const row = document.createElement("div");
  row.className = "ill-row-save";
  const save = actionButton("Save", async () => {
    const tagList = tags.value.split(",").map((t) => t.trim()).filter(Boolean);
    await window.__illPromptStackAPI?.postAction?.({
      action: "update_prompt",
      id: prompt.id,
      name: name.value.trim() || prompt.name,
      text: text.value.trim(),
      group: group.value,
      tags: tagList,
    });
    await reload();
  });
  const cancel = actionButton("Cancel", () => reload());
  const del = actionButton("Delete", async () => {
    if (!window.confirm(`Delete saved prompt "${prompt.name}"?`)) return;
    await window.__illPromptStackAPI?.postAction?.({ action: "delete_prompt", id: prompt.id });
    await reload();
  });
  row.append(save, cancel, del);
  form.append(name, text, tags, group, row);
  host.replaceChildren(form);
}

// Inline create forms for the launcher Prompt Builder (Comfy Desktop has
// no window.prompt, so the old dialog-based buttons silently did nothing).
function ensurePromptFormHost(node) {
  const ui = node.__illGallery;
  if (!ui?.promptPanel) return null;
  if (!ui.promptFormHost) {
    ui.promptFormHost = document.createElement("div");
    ui.promptFormHost.className = "ill-prompt-form-host";
    ui.promptPanel.prepend(ui.promptFormHost);
  }
  return ui.promptFormHost;
}

function openPromptBrowser(node) {
  const ui = node.__illGallery;
  if (ui && !ui.promptBrowserOpen) toggleCompactPromptBrowser(node);
}

// Group picker for the prompt forms: "All" plus every group by full path.
function promptGroupSelect(node, selected) {
  const library = node.__illGallery?.promptLibrary || { groups: [] };
  const path = (group) => {
    const names = [];
    const seen = new Set();
    let current = group;
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      names.unshift(current.name);
      current = library.groups.find((item) => item.id === current.parent);
    }
    return names.join(" / ");
  };
  const select = document.createElement("select");
  const root = document.createElement("option");
  root.value = "";
  root.textContent = "All (top level)";
  select.appendChild(root);
  const ordered = [...library.groups].sort((a, b) => path(a).localeCompare(path(b)));
  for (const group of ordered) {
    const option = document.createElement("option");
    option.value = group.id;
    option.textContent = path(group);
    select.appendChild(option);
  }
  select.value = selected || "";
  return select;
}

function openNewPromptForm(node) {
  const ui = node.__illGallery;
  const host = ensurePromptFormHost(node);
  if (!host) return;
  openPromptBrowser(node);
  // The group picker needs the library; if it hasn't loaded yet, fetch it
  // first instead of showing an empty "All" list.
  if (!ui.promptLibraryLoaded) {
    host.replaceChildren();
    loadCompactPromptLibrary(node, true).then(() => openNewPromptForm(node)).catch(() => {});
    return;
  }
  const done = () => { host.replaceChildren(); return loadCompactPromptLibrary(node, true); };
  const form = document.createElement("div");
  form.className = "ill-prompt-edit-form";
  const name = document.createElement("input");
  name.type = "text";
  name.placeholder = "Name";
  const text = document.createElement("textarea");
  text.placeholder = "Prompt text";
  const tags = document.createElement("input");
  tags.type = "text";
  tags.placeholder = "Tags, separated by commas";
  const group = promptGroupSelect(node, ui.promptFolder);
  const row = document.createElement("div");
  row.className = "ill-row-save";
  const save = actionButton("Save", async () => {
    if (!name.value.trim() || !text.value.trim()) {
      ui.promptStatus.textContent = "Name and text are required";
      return;
    }
    await window.__illPromptStackAPI?.postAction?.({
      action: "add_prompt",
      name: name.value.trim(),
      text: text.value.trim(),
      group: group.value,
      tags: tags.value.split(",").map((t) => t.trim()).filter(Boolean),
    });
    ui.promptFolder = group.value || "";
    if (group.value) ui.promptExpandedGroups[group.value] = true;
    await done();
  });
  const cancel = actionButton("Cancel", () => host.replaceChildren());
  row.append(save, cancel);
  form.append(name, text, tags, group, row);
  host.replaceChildren(form);
  try { name.focus(); } catch { /* focus is best-effort */ }
}

function openNewGroupForm(node) {
  const ui = node.__illGallery;
  const host = ensurePromptFormHost(node);
  if (!host) return;
  openPromptBrowser(node);
  const done = () => { host.replaceChildren(); return loadCompactPromptLibrary(node, true); };
  const form = document.createElement("div");
  form.className = "ill-prompt-edit-form";
  const name = document.createElement("input");
  name.type = "text";
  name.placeholder = "Group name";
  const row = document.createElement("div");
  row.className = "ill-row-save";
  const save = actionButton("Save", async () => {
    if (!name.value.trim()) {
      ui.promptStatus.textContent = "Group name is required";
      return;
    }
    await window.__illPromptStackAPI?.postAction?.({ action: "add_group", name: name.value.trim(), parent: ui.promptFolder || "" });
    await done();
  });
  const cancel = actionButton("Cancel", () => host.replaceChildren());
  row.append(save, cancel);
  form.append(name, row);
  host.replaceChildren(form);
  try { name.focus(); } catch { /* focus is best-effort */ }
}

function toggleCompactPromptBrowser(node) {
  const ui = node.__illGallery;
  ui.promptBrowserOpen = !ui.promptBrowserOpen;
  ui.promptPanel.hidden = !ui.promptBrowserOpen;
  ui.promptToggle.textContent = ui.promptBrowserOpen ? "Hide Prompt Builder" : "Prompt Builder";
  fit(node);
  if (ui.promptBrowserOpen) void loadCompactPromptLibrary(node, false);
}

function closeGalleryOverlay(node) {
  const ui = node?.__illGallery;
  if (!ui?.overlay) return;
  window.clearTimeout(ui.downloadTimer);
  document.removeEventListener("keydown", ui.onKeyDown, true);
  ui.hiddenHost.appendChild(ui.root);
  ui.overlay.remove();
  ui.overlay = null;
}

function openGalleryOverlay(node) {
  const ui = node?.__illGallery;
  if (!ui) return;
  if (window.__nodeGalleryApp?.open) {
    window.__nodeGalleryApp.open(node);
    return;
  }
  if (ui.overlay) return;

  const overlay = document.createElement("div");
  overlay.className = "ill-gal-overlay";
  const dialog = document.createElement("div");
  dialog.className = "ill-gal-dialog";
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-label", "LoRA Gallery");
  const header = document.createElement("div");
  header.className = "ill-gal-dialog-header";
  const title = document.createElement("strong");
  title.textContent = "LoRA Gallery";
  const close = actionButton("Close", () => closeGalleryOverlay(node));
  header.append(title, close);
  const body = document.createElement("div");
  body.className = "ill-gal-dialog-body";
  body.appendChild(ui.root);
  dialog.append(header, body);
  overlay.appendChild(dialog);
  overlay.addEventListener("pointerdown", (event) => {
    if (event.target === overlay) closeGalleryOverlay(node);
  });
  ui.onKeyDown = (event) => {
    if (event.key === "Escape") closeGalleryOverlay(node);
  };
  document.addEventListener("keydown", ui.onKeyDown, true);
  document.body.appendChild(overlay);
  ui.overlay = overlay;
  ui.root.style.display = "flex";
  if (ui.mode === "discover" && !ui.discoverItems.length) void loadDiscover(node, true);
  else if (ui.mode === "downloads") void loadDownloads(node);
  else if (ui.mode === "settings") void loadGallerySettings(node);
  else renderGrid(node);
}

function attachGallery(node) {
  if (node.__illGallery) return;
  ensureStyle();
  hideWidget(stackWidget(node));
  readStack(node);

  const nodeRoot = document.createElement("div");
  nodeRoot.className = "ill-gal-launcher";
  const openButton = actionButton("Open LoRA Gallery", () => openGalleryOverlay(node));
  openButton.className = "ill-gal-launcher-button";
  const launcherSummary = document.createElement("div");
  launcherSummary.className = "ill-gal-launcher-summary";
  const launcherStack = document.createElement("div");
  launcherStack.className = "ill-gal-launcher-stack";
  const launcherPromptStack = document.createElement("div");
  launcherPromptStack.className = "ill-launcher-prompt-stack";
  launcherPromptStack.hidden = !isCombinedLike(node);
  const promptBar = document.createElement("div");
  promptBar.className = "ill-launcher-prompt-bar";
  const promptToggle = actionButton("Prompt Builder", () => toggleCompactPromptBrowser(node));
  const promptStatus = document.createElement("div");
  promptStatus.className = "ill-launcher-prompt-status";
  const promptRefresh = actionButton("Refresh", () => void loadCompactPromptLibrary(node, true));
  const promptNew = actionButton("New prompt", () => openNewPromptForm(node));
  const promptNewGroup = actionButton("New group", () => openNewGroupForm(node));
  promptBar.append(promptToggle, promptRefresh, promptNew, promptNewGroup, promptStatus);
  const promptPanel = document.createElement("div");
  promptPanel.className = "ill-launcher-prompt-panel";
  promptPanel.hidden = true;
  const promptSearch = document.createElement("input");
  promptSearch.className = "ill-launcher-prompt-search";
  promptSearch.type = "search";
  promptSearch.placeholder = "Filter saved prompts";
  const promptTree = document.createElement("div");
  promptTree.className = "ill-launcher-prompt-tree";
  promptPanel.append(promptSearch, promptTree);
  nodeRoot.append(openButton, launcherSummary, launcherStack, launcherPromptStack, promptBar, promptPanel);

  const hiddenHost = document.createElement("div");
  hiddenHost.className = "ill-gal-hidden-host";
  const root = document.createElement("div");
  root.className = "ill-gal";
  root.__illNode = node;
  root.addEventListener("pointerdown", (event) => event.stopPropagation());
  const combined = isCombinedLike(node);
  if (combined) {
    hideWidget(promptStackWidget(node));
    hideWidget(promptSeparatorWidget(node));
  }

  const bar = document.createElement("div");
  bar.className = "ill-gal-bar";
  const localMode = actionButton("Local", () => setGalleryMode(node, "local"));
  const discoverMode = actionButton("Civitai", () => setGalleryMode(node, "discover"));
  const downloadMode = actionButton("Downloads", () => setGalleryMode(node, "downloads"));
  const settingsMode = actionButton("Settings", () => setGalleryMode(node, "settings"));
  const search = document.createElement("input");
  search.className = "ill-gal-search";
  search.type = "search";
  search.placeholder = "Filter by name";
    const sort = document.createElement("select");
    sort.className = "ill-gal-sort";
    sort.hidden = true;
  for (const name of ["Highest Rated", "Most Downloaded", "Newest"]) {
    const option = document.createElement("option");
    option.value = name;
    option.textContent = name;
    sort.appendChild(option);
  }
  const refresh = actionButton("Refresh", () => {
    if (ui.mode === "discover") void loadDiscover(node, true);
    else if (ui.mode === "downloads") void loadDownloads(node);
    else if (ui.mode === "settings") void loadGallerySettings(node);
    else {
      ui.status.textContent = "Refreshing…";
      loadCatalog(true)
        .then(() => renderGrid(node))
        .catch((err) => {
          ui.status.textContent = String(err);
        });
    }
  });
  const toggle = actionButton("Hide gallery", () => {
    ui.open = !ui.open;
    ui.grid.style.display = ui.open ? "flex" : "none";
    ui.crumbs.style.display = ui.open ? "flex" : "none";
    toggle.textContent = ui.open ? "Hide gallery" : "Show gallery";
    fit(node);
  });
    const status = document.createElement("div");
  status.className = "ill-gal-status";
  status.textContent = "Loading LoRAs…";
  bar.append(localMode, discoverMode, downloadMode, settingsMode, search, sort, refresh, toggle, status);

  const stackHead = document.createElement("div");
  stackHead.className = "ill-stack-head";
  const sidebar = document.createElement("div");
  sidebar.className = "ill-gal-sidebar";
  const stack = document.createElement("div");
  stack.className = "ill-stack";
  const crumbs = document.createElement("div");
  crumbs.className = "ill-gal-crumbs";
  const grid = document.createElement("div");
  grid.className = "ill-grid";

  bar.style.gridArea = "toolbar";
  sidebar.style.gridArea = "sidebar";
  crumbs.style.gridArea = "crumbs";
  stackHead.style.gridArea = "stackhead";
  grid.style.gridArea = "browser";
  stack.style.gridArea = "stack";
  root.append(bar, sidebar, stackHead, stack, crumbs, grid);
  hiddenHost.appendChild(root);
  nodeRoot.appendChild(hiddenHost);
  const galleryDOMWidget = node.addDOMWidget("ill_lora_gallery", "ILLGALLERY", nodeRoot, {
    serialize: false,
    hideOnZoom: false,
    getMinHeight: () => 305,
  });
  // Friendly App Mode header that sticks (widget labels survive save/load).
  if (galleryDOMWidget) {
    galleryDOMWidget.label = isCombinedLike(node) ? "Lora + Prompt stack" : "LoRA stack";
  }

  const ui = {
    root,
    nodeRoot,
    hiddenHost,
    launcherSummary,
    launcherStack,
    promptBar,
    promptToggle,
    promptStatus,
    promptRefresh,
    promptPanel,
    promptSearch,
    promptTree,
    promptBrowserOpen: false,
    promptQuery: "",
    promptLibrary: { groups: [], prompts: [] },
    promptLibraryLoaded: false,
    promptExpandedGroups: {},
    promptFolder: "",
    combined,
    launcherPromptStack,
    overlay: null,
    localMode,
    discoverMode,
    downloadMode,
    settingsMode,
    search,
    sort,
    status,
    sidebar,
    stackHead,
    stack,
    crumbs,
    grid,
    folder: "",
    expandedFolders: {},
    query: "",
    mode: "local",
    discoverQuery: "",
    discoverItems: [],
    discoverCursor: "",
    discoverLoading: false,
    discoverError: "",
    discoverSort: "Highest Rated",
    downloadItems: [],
    downloadSubfolder: "",
    downloadsLoading: false,
    downloadTimer: 0,
    settings: null,
    open: true,
  };
  node.__illGallery = ui;
  // Friendly default header for the merge toggle (app mode shows widget
  // labels). Only fills in a blank/default label so a rename always wins.
  try {
    const mergeWidget = (node.widgets || []).find((w) => w?.name === "merge_activation");
    if (mergeWidget && (!mergeWidget.label || mergeWidget.label === mergeWidget.name)) {
      mergeWidget.label = "Merge triggers";
    }
  } catch { /* keep the stock widget name */ }
  if (combined) {
    readCombinedPromptStack(node);
    renderLauncherPromptStack(node);
  }
  localMode.classList.add("ill-mode-active");
  promptSearch.addEventListener("input", () => {
    ui.promptQuery = promptSearch.value;
    renderCompactPromptTree(node);
  });
  let searchTimer = 0;
  search.addEventListener("input", () => {
    if (ui.mode === "discover") ui.discoverQuery = search.value;
    else ui.query = search.value;
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => {
      if (ui.mode === "discover") void loadDiscover(node, true);
      else renderGrid(node);
    }, ui.mode === "discover" ? 350 : 160);
  });
  sort.addEventListener("change", () => {
    ui.discoverSort = sort.value;
    if (ui.mode === "discover") void loadDiscover(node, true);
  });
  renderStack(node);
  fit(node);
  // Track launcher width so narrow panels (app mode) get compact rows.
  try {
    if (typeof ResizeObserver === "function" && !ui.narrowRO) {
      ui.narrowRO = new ResizeObserver(() => syncNarrow(node));
      ui.narrowRO.observe(nodeRoot);
    }
  } catch { /* compact rows simply stay off */ }
  syncNarrow(node);
  loadCatalog(false)
    .then(() => renderGrid(node))
    .catch((err) => {
      status.textContent = String(err);
    });
}

app.registerExtension({
  name: "IllustriousLoaders.LoraGallery",
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (!["IllustriousLoraGallery", "IllustriousCombinedStacker", "IllustriousFullStacker"].includes(nodeData.name)) return;
    const onCreated = nodeType.prototype.onNodeCreated;
    const onConfigured = nodeType.prototype.onConfigure;
    nodeType.prototype.onNodeCreated = function () {
      const result = onCreated?.apply(this, arguments);
      attachGallery(this);
      return result;
    };
    nodeType.prototype.onConfigure = function (info) {
      const result = onConfigured?.apply(this, arguments);
      if (this.__illGallery) {
        readStack(this);
        if (isCombinedLike(this)) readCombinedPromptStack(this);
        renderStack(this);
        if (isCombinedLike(this)) renderLauncherPromptStack(this);
        paintSelection(this);
      }
      return result;
    };
  },
});

window.__illGalleryAPI = Object.assign(window.__illGalleryAPI || {}, {
  refreshPromptStack(node) {
    if (!node?.__illGallery || !isCombinedLike(node)) return false;
    readCombinedPromptStack(node);
    renderLauncherPromptStack(node);
    return true;
  },
  getStack(node) {
    if (!node) return [];
    readStack(node);
    return (node.__illStack || []).map((item) => ({ ...item }));
  },
  addStackItem(node, item) {
    if (!node || !item?.name) return false;
    readStack(node);
    const name = String(item.name).replaceAll("\\", "/");
    const stack = node.__illStack || (node.__illStack = []);
    if (stack.some((entry) => String(entry.name).toLowerCase() === name.toLowerCase())) return false;
    stack.push({
      name,
      strength_model: Number(item.strength_model ?? item.strength ?? 1),
      strength_clip: Number(item.strength_clip ?? item.strength_model ?? item.strength ?? 1),
      on: item.on !== false,
      trigger: String(item.trigger || ""),
      preset: String(item.preset || "default"),
      trigger_loaded: item.trigger_loaded !== false,
    });
    commit(node);
    renderStack(node);
    return true;
  },
  updateStackItem(node, name, updates) {
    if (!node || !name) return false;
    readStack(node);
    const target = (node.__illStack || []).find((item) => String(item.name).toLowerCase() === String(name).toLowerCase());
    if (!target) return false;
    Object.assign(target, updates || {});
    commit(node);
    renderStack(node);
    return true;
  },
  removeStackItem(node, name) {
    if (!node || !name) return false;
    readStack(node);
    const before = (node.__illStack || []).length;
    node.__illStack = (node.__illStack || []).filter((item) => String(item.name).toLowerCase() !== String(name).toLowerCase());
    if (node.__illStack.length === before) return false;
    commit(node);
    renderStack(node);
    return true;
  },
  commitStack(node) {
    if (!node) return;
    commit(node);
    renderStack(node);
  },
});
