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

function stackWidget(node) {
  return (node.widgets || []).find((w) => w.name === "stack");
}

function ensureStyle() {
  if (document.getElementById("ill-lora-gallery-style")) return;
  const style = document.createElement("style");
  style.id = "ill-lora-gallery-style";
  style.textContent = `
    .ill-gal-launcher { display:flex; flex-direction:column; gap:5px; width:100%; min-width:250px; box-sizing:border-box; padding:5px; color:#e4e8ee; font-size:12px; background:#1b1f26; border:1px solid #39414d; border-radius:8px; }
    .ill-gal-launcher-button { min-height:34px; font-weight:700; background:#2f6fdd !important; border-color:#2f6fdd !important; }
    .ill-gal-launcher-summary { color:#9aa2ad; font-size:11px; }
    .ill-gal-hidden-host { display:none !important; }
    .ill-gal-overlay { position:fixed; inset:0; z-index:10020; display:flex; align-items:center; justify-content:center; padding:2vh 2vw; box-sizing:border-box; background:rgba(0,0,0,.72); backdrop-filter:blur(4px); }
    .ill-gal-dialog { display:flex; flex-direction:column; width:min(1580px,97vw); height:min(960px,96vh); min-height:0; overflow:hidden; border:1px solid #39414d; border-radius:12px; background:#15181d; color:#e4e8ee; box-shadow:0 24px 80px rgba(0,0,0,.7); }
    .ill-gal-dialog-header { display:flex; flex:0 0 auto; align-items:center; justify-content:space-between; gap:12px; padding:10px 16px; border-bottom:1px solid #303640; background:#1b1f26; }
    .ill-gal-dialog-header strong { font-size:15px; }
    .ill-gal-dialog-body { display:flex; flex:1 1 auto; min-height:0; overflow:hidden; padding:0; }
    .ill-gal-dialog-body > .ill-gal { display:grid !important; grid-template-columns:minmax(0,1fr) minmax(350px,27vw) !important; grid-template-rows:auto auto minmax(0,1fr) !important; grid-template-areas:"toolbar toolbar" "crumbs stackhead" "browser stack"; width:100%; height:100%; min-height:0; }
    .ill-gal { display:grid !important; grid-template-columns:minmax(0,1fr) minmax(350px,27vw); grid-template-rows:auto auto minmax(0,1fr); grid-template-areas:"toolbar toolbar" "crumbs stackhead" "browser stack"; gap:0; width:100%; height:100%; min-height:0; box-sizing:border-box; color:#e4e8ee; font-size:12px; background:#171a1f; }
    .ill-gal-bar { grid-area:toolbar; min-width:0; display:flex; gap:8px; align-items:center; flex-wrap:wrap; padding:12px 16px; border-bottom:1px solid #303640; background:#1b1f26; }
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
    .ill-remote-card { min-width:0; }
    .ill-remote-meta { padding:0 7px 7px; color:#9aa2ad; font-size:10px; }
    .ill-remote-actions { display:flex; gap:5px; margin-top:auto; padding:0 7px 7px; }
    .ill-remote-actions button { flex:1; min-width:0; padding:5px 6px; font-size:10px; }
    .ill-discover-more { align-self:center; min-width:180px; }
    @media (max-width:900px) {
      .ill-gal-dialog-body > .ill-gal, .ill-gal { grid-template-columns:minmax(0,1fr) !important; grid-template-rows:auto auto minmax(220px,1fr) auto minmax(160px,.7fr) !important; grid-template-areas:"toolbar" "crumbs" "browser" "stackhead" "stack"; }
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
      actionButton("Open in CivitaiManager", async () => {
        const bridge = window.__civitaiManagerAPI?.openLibraryAsset;
        if (typeof bridge !== "function") {
          status.style.color = "#f99";
          status.textContent = "CivitaiManager is not loaded";
          return;
        }
        const found = await bridge(item.name);
        status.style.color = found ? "#9c9" : "#f99";
        status.textContent = found ? "Opened local LoRA in CivitaiManager" : "LoRA was not found in the Manager library";
      }),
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
  ui.mode = mode === "discover" ? "discover" : "local";
  ui.search.value = ui.mode === "discover" ? ui.discoverQuery : ui.query;
  ui.search.placeholder = ui.mode === "discover" ? "Search Civitai LoRAs" : "Filter local LoRAs";
  ui.sort.hidden = ui.mode !== "discover";
  ui.localMode.classList.toggle("ill-mode-active", ui.mode === "local");
  ui.discoverMode.classList.toggle("ill-mode-active", ui.mode === "discover");
  if (ui.mode === "discover") void loadDiscover(node, true);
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
  if (!catalog.length) {
    ui.status.textContent = "No LoRAs in the model folders.";
    return;
  }

  const query = ui.query.trim().toLowerCase();
  if (query) {
    const matches = catalog.filter(
      (item) => item.name.toLowerCase().includes(query) || item.label.toLowerCase().includes(query)
    );
    ui.status.textContent = matches.length > MAX_CARDS
      ? `Showing ${MAX_CARDS} of ${matches.length}`
      : `${matches.length} match${matches.length === 1 ? "" : "es"}`;
    const cards = document.createElement("div");
    cards.className = "ill-cards";
    for (const item of matches.slice(0, MAX_CARDS)) cards.appendChild(cardButton(node, item));
    ui.grid.appendChild(cards);
    paintSelection(node);
    return;
  }

  const folders = childFolders(ui.folder);
  const files = filesIn(ui.folder);
  ui.status.textContent = `${catalog.length} LoRAs`;
  if (folders.length) {
    const folderRow = document.createElement("div");
    folderRow.className = "ill-folders";
    for (const [name, count] of folders) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "ill-folder";
      button.textContent = `${name}  ${count}`;
      button.addEventListener("click", () => {
        ui.folder = ui.folder ? `${ui.folder}/${name}` : name;
        renderGrid(node);
      });
      folderRow.appendChild(button);
    }
    ui.grid.appendChild(folderRow);
  }
  const shown = files.slice(0, MAX_CARDS);
  if (files.length > MAX_CARDS) {
    ui.status.textContent = `Showing ${MAX_CARDS} of ${files.length} in this folder`;
  }
  const cards = document.createElement("div");
  cards.className = "ill-cards";
  for (const item of shown) cards.appendChild(cardButton(node, item));
  ui.grid.appendChild(cards);
  paintSelection(node);
}

function renderDiscoverGrid(node) {
  const ui = node.__illGallery;
  ui.grid.replaceChildren();
  ui.crumbs.style.display = "none";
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
    empty.textContent = ui.discoverError || "Search Civitai LoRAs. CivitaiManager must be installed and running.";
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
  if (!reset && ui.discoverCursor) params.set("cursor", ui.discoverCursor);
  try {
    const response = await api.fetchApi(`/civitai-manager/api/search?${params.toString()}`);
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

async function queueCivitaiLora(node, model, addToStack) {
  const ui = node.__illGallery;
  const version = (model.modelVersions || [])[0] || {};
  const files = Array.isArray(version.files) ? version.files : [];
  const file = files.find((item) => item.primary) || files[0];
  if (!version.id || !file?.id) {
    ui.status.textContent = "No downloadable model file in this version";
    return;
  }
  ui.status.textContent = `Resolving download path for ${model.name || "LoRA"}…`;
  try {
    const resolvedResponse = await api.fetchApi("/civitai-manager/api/resolve-path", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "lora", model, version, file, overrides: {} }),
    });
    const resolvedData = await resolvedResponse.json();
    if (!resolvedResponse.ok || resolvedData?.success === false) {
      throw new Error(resolvedData?.error || `Path resolution failed (${resolvedResponse.status})`);
    }
    const resolution = resolvedData.resolution || {};
    const downloadResponse = await api.fetchApi("/civitai-manager/api/download", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "lora", model, version, file, overrides: {} }),
    });
    const downloadData = await downloadResponse.json();
    if (!downloadResponse.ok || downloadData?.success === false) {
      throw new Error(downloadData?.error || `Download queue failed (${downloadResponse.status})`);
    }
    if (addToStack) {
      const localName = String(resolution.relative_path || resolution.filename || file.name || "");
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
  button.append(img, label);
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
  const height = 150;
  const dom = (node.widgets || []).find((widget) => widget.name === "ill_lora_gallery");
  if (dom) dom.computeSize = () => [node.size[0], height];
  node.setSize([Math.max(node.size[0], 360), height + 40]);
}

function closeGalleryOverlay(node) {
  const ui = node?.__illGallery;
  if (!ui?.overlay) return;
  document.removeEventListener("keydown", ui.onKeyDown, true);
  ui.hiddenHost.appendChild(ui.root);
  ui.overlay.remove();
  ui.overlay = null;
}

function openGalleryOverlay(node) {
  const ui = node?.__illGallery;
  if (!ui) return;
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
  nodeRoot.append(openButton, launcherSummary);

  const hiddenHost = document.createElement("div");
  hiddenHost.className = "ill-gal-hidden-host";
  const root = document.createElement("div");
  root.className = "ill-gal";
  root.__illNode = node;
  root.addEventListener("pointerdown", (event) => event.stopPropagation());

  const bar = document.createElement("div");
  bar.className = "ill-gal-bar";
  const localMode = actionButton("Local", () => setGalleryMode(node, "local"));
  const discoverMode = actionButton("Civitai", () => setGalleryMode(node, "discover"));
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
  bar.append(localMode, discoverMode, search, sort, refresh, toggle, status);

  const stackHead = document.createElement("div");
  stackHead.className = "ill-stack-head";
  const stack = document.createElement("div");
  stack.className = "ill-stack";
  const crumbs = document.createElement("div");
  crumbs.className = "ill-gal-crumbs";
  const grid = document.createElement("div");
  grid.className = "ill-grid";

  root.append(bar, stackHead, stack, crumbs, grid);
  hiddenHost.appendChild(root);
  nodeRoot.appendChild(hiddenHost);
  node.addDOMWidget("ill_lora_gallery", "ILLGALLERY", nodeRoot, {
    serialize: false,
    hideOnZoom: false,
    getMinHeight: () => 190,
  });

  const ui = {
    root,
    hiddenHost,
    launcherSummary,
    overlay: null,
    localMode,
    discoverMode,
    search,
    sort,
    status,
    stackHead,
    stack,
    crumbs,
    grid,
    folder: "",
    query: "",
    mode: "local",
    discoverQuery: "",
    discoverItems: [],
    discoverCursor: "",
    discoverLoading: false,
    discoverError: "",
    discoverSort: "Highest Rated",
    open: true,
  };
  node.__illGallery = ui;
  localMode.classList.add("ill-mode-active");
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
  loadCatalog(false)
    .then(() => renderGrid(node))
    .catch((err) => {
      status.textContent = String(err);
    });
}

app.registerExtension({
  name: "IllustriousLoaders.LoraGallery",
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== "IllustriousLoraGallery") return;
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
        renderStack(this);
        paintSelection(this);
      }
      return result;
    };
  },
});
