import { app } from "/scripts/app.js";
import { api } from "/scripts/api.js";

const LOADER_NODES = new Set([
  "IllustriousLoraLoader",
  "IllustriousCheckpointLoader",
  "IllustriousFullStacker",
]);

function nodeKind(node) {
  return node.comfyClass || node.type || "";
}

function kindForNode(comfyClass) {
  const cls = typeof comfyClass === "string" ? comfyClass : comfyClass?.comfyClass || comfyClass?.type;
  return cls === "IllustriousFullStacker" ? "checkpoints"
    : cls === "IllustriousCheckpointLoader" ? "checkpoints" : "loras";
}

function nameWidgetForNode(node) {
  const cls = node.comfyClass || node.type;
  const want =
    cls === "IllustriousCheckpointLoader" ? "ckpt_name"
    : cls === "IllustriousFullStacker" ? "ckpt_name" : "lora_name";
  return (node.widgets || []).find((w) => w.name === want);
}

function triggerWidgetForNode(node) {
  return (node.widgets || []).find((w) => w.name === "trigger");
}

function hideWidget(widget) {
  if (!widget || widget.__illHidden) return;
  widget.__illHidden = true;
  widget.hidden = true;
  widget.computeSize = () => [0, -4];
}

// Keep the checkpoint card visually near the top of the node body WITHOUT
// reordering node.widgets: widgets_values serializes in widget-array order,
// so moving the widget would shift saved values onto the wrong widgets on
// the next load (prompt_separator receiving LoRA JSON = input errors).
// DOM-only move: both the preview card and the gallery are DOM widgets, so
// inserting the preview element before the gallery element paints it on top
// while serialization order stays [ckpt, lora, sep, prompt, gallery, preview].
function dockPreviewTop(node) {
  try {
    const widgets = node.widgets || [];
    const panel = widgets.find((w) => w?.name === "ill_preview_panel");
    const gallery = widgets.find((w) => w?.name === "ill_lora_gallery");
    const panelEl = panel?.element || panel?.inputEl || null;
    const galleryEl = gallery?.element || gallery?.inputEl || null;
    if (panelEl && galleryEl && panelEl.parentElement === galleryEl.parentElement && panelEl.nextSibling !== galleryEl) {
      galleryEl.parentElement.insertBefore(panelEl, galleryEl);
    } else if (panelEl?.parentElement && galleryEl && panelEl.parentElement !== galleryEl.parentElement) {
      // Different containers (frontend version differences): prepend in its own
      // container so it still paints above the gallery block.
      panelEl.parentElement.prepend(panelEl);
    }
    node.setDirtyCanvas?.(true, true);
  } catch { /* layout stays as-is */ }
}

function ensurePanel(node) {
  if (node.__illPanel) {
    const cls0 = node.comfyClass || node.type || "";
    if (cls0 === "IllustriousFullStacker") dockPreviewTop(node);
    return node.__illPanel;
  }

  const root = document.createElement("div");
  root.className = "ill-loader-panel";
  root.style.cssText = [
    "display:flex",
    "flex-direction:column",
    "gap:6px",
    "padding:6px 2px 2px 2px",
    "width:100%",
    "box-sizing:border-box",
  ].join(";");

  const img = document.createElement("img");
  img.alt = "model preview";
  img.style.cssText = [
    "width:100%",
    "max-height:220px",
    "object-fit:contain",
    "border-radius:6px",
    "background:#111",
    "display:none",
  ].join(";");

  const title = document.createElement("div");
  title.style.cssText = "font-weight:600;font-size:12px;color:#ddd;word-break:break-word;";

  const cls = node.comfyClass || node.type || "";
  const isLora = cls === "IllustriousLoraLoader";
  const isFull = cls === "IllustriousFullStacker";
  const activation = document.createElement(isLora ? "textarea" : "div");
  activation.style.cssText = [
    "font-size:11px",
    "color:#9fd",
    "white-space:pre-wrap",
    "word-break:break-word",
    "max-height:110px",
    isLora ? "min-height:72px" : "overflow:auto",
    "background:#0b1a16",
    "border:1px solid #234",
    "border-radius:4px",
    "padding:6px",
    "width:100%",
    "box-sizing:border-box",
    "resize:vertical",
    "font-family:inherit",
  ].join(";");
  if (isLora) {
    activation.placeholder = "Trigger words for this LoRA";
    activation.addEventListener("input", () => {
      const trigger = triggerWidgetForNode(node);
      if (trigger) trigger.value = activation.value;
    });
  }

  const desc = document.createElement("div");
  desc.style.cssText = [
    "font-size:11px",
    "color:#bbb",
    "white-space:pre-wrap",
    "word-break:break-word",
    "max-height:90px",
    "overflow:auto",
    "background:#141414",
    "border:1px solid #333",
    "border-radius:4px",
    "padding:6px",
  ].join(";");

  const presetSelect = document.createElement("select");
  presetSelect.style.cssText = "width:100%;font-size:11px;padding:3px;";
  presetSelect.addEventListener("change", () => selectTrigger(node));

  const saveRow = document.createElement("div");
  saveRow.style.cssText = "display:flex;gap:6px;align-items:center;flex-wrap:wrap;";
  const presetName = document.createElement("input");
  presetName.type = "text";
  presetName.placeholder = "name for a new trigger";
  presetName.style.cssText = "flex:1;min-width:90px;font-size:11px;padding:3px;";
  const addBtn = document.createElement("button");
  addBtn.type = "button";
  addBtn.textContent = "Add";
  addBtn.style.cssText = "font-size:11px;padding:3px 8px;cursor:pointer;";
  const updateBtn = document.createElement("button");
  updateBtn.type = "button";
  updateBtn.textContent = "Update";
  updateBtn.style.cssText = "font-size:11px;padding:3px 8px;cursor:pointer;";
  const saveStatus = document.createElement("span");
  saveStatus.style.cssText = "font-size:11px;color:#9c9;flex-basis:100%;";
  saveRow.appendChild(presetName);
  saveRow.appendChild(addBtn);
  saveRow.appendChild(updateBtn);
  saveRow.appendChild(saveStatus);
  if (!isLora) {
    presetSelect.style.display = "none";
    saveRow.style.display = "none";
  }

  addBtn.addEventListener("click", () => saveTrigger(node, "add"));
  updateBtn.addEventListener("click", () => saveTrigger(node, "update"));

  root.appendChild(img);
  root.appendChild(title);
  root.appendChild(presetSelect);
  root.appendChild(activation);
  root.appendChild(saveRow);
  root.appendChild(desc);

  // Full stacker: small preview card + collapsible info (compact by default).
  let infoToggle = null;
  let infoBox = null;
  if (isFull) {
    img.style.cssText = [
      "width:72px",
      "height:72px",
      "min-width:72px",
      "object-fit:cover",
      "border-radius:6px",
      "background:#111",
      "display:none",
    ].join(";");
    const card = document.createElement("div");
    card.style.cssText = "display:flex;gap:8px;align-items:center;width:100%;box-sizing:border-box;";
    const nameCol = document.createElement("div");
    nameCol.style.cssText = "display:flex;flex-direction:column;gap:4px;flex:1;min-width:0;";
    // Re-parent img + title into the compact card row.
    card.appendChild(img);
    nameCol.appendChild(title);
    infoToggle = document.createElement("button");
    infoToggle.type = "button";
    infoToggle.textContent = "Show info";
    infoToggle.style.cssText = "font-size:11px;padding:2px 8px;cursor:pointer;align-self:flex-start;";
    nameCol.appendChild(infoToggle);
    card.appendChild(nameCol);
    root.prepend(card);
    infoBox = document.createElement("div");
    infoBox.style.cssText = "display:none;flex-direction:column;gap:6px;width:100%;box-sizing:border-box;";
    infoBox.appendChild(activation);
    infoBox.appendChild(desc);
    root.appendChild(infoBox);
    // activation/desc already appended above; move keeps single instance:
    // remove the earlier direct appends by re-appending (DOM move).
    infoToggle.addEventListener("click", () => {
      const open = infoBox.style.display !== "none";
      infoBox.style.display = open ? "none" : "flex";
      infoToggle.textContent = open ? "Show info" : "Hide info";
      node.setDirtyCanvas?.(true, true);
    });
  }

  // Prefer DOM widget so it lives inside the node body.
  // Full stacker: dock the checkpoint card near the top (under ckpt combo).
  if (typeof node.addDOMWidget === "function") {
    const previewDOMWidget = node.addDOMWidget("ill_preview_panel", "ILL Preview", root, {
      serialize: false,
      hideOnZoom: false,
      getMinHeight: () => (isFull ? 110 : 320),
    });
    // Friendly App Mode header that sticks (widget labels survive save/load).
    if (previewDOMWidget) previewDOMWidget.label = isLora ? "LoRA Preview" : "Checkpoint Preview";
    if (isFull) dockPreviewTop(node);
  } else {
    // Fallback: attach under the node element if present
    const host = node?.widgets?.[0]?.inputEl?.closest?.(".litegraph") || null;
    if (node.widgets_container) node.widgets_container.appendChild(root);
  }

  node.__illPanel = {
    root, img, title, activation, desc, saveStatus, isLora, isFull, presetSelect, presetName,
    infoToggle, infoBox,
  };
  return node.__illPanel;
}

function applyTriggerText(node, text) {
  const panel = ensurePanel(node);
  const trigger = triggerWidgetForNode(node);
  if (trigger) trigger.value = text;
  if (document.activeElement !== panel.activation) panel.activation.value = text;
}

function fillPresetSelect(panel, triggers, active) {
  panel.presetSelect.replaceChildren();
  for (const preset of triggers || []) {
    const option = document.createElement("option");
    option.value = preset.name;
    option.textContent = preset.name === "default" ? "default (original)" : preset.name;
    panel.presetSelect.appendChild(option);
  }
  if (active) panel.presetSelect.value = active;
}

async function postTrigger(node, action, preset, text) {
  const panel = ensurePanel(node);
  const name = nameWidgetForNode(node)?.value;
  if (!name) {
    panel.saveStatus.textContent = "Pick a LoRA first";
    panel.saveStatus.style.color = "#f99";
    return null;
  }
  panel.saveStatus.style.color = "#9c9";
  panel.saveStatus.textContent = "Saving…";
  const res = await api.fetchApi("/illustrious/trigger", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      kind: "loras",
      name,
      action,
      preset,
      activation_text: text ?? "",
    }),
  });
  const data = await res.json();
  if (data.error) {
    panel.saveStatus.style.color = "#f99";
    panel.saveStatus.textContent = data.error;
    return null;
  }
  fillPresetSelect(panel, data.presets, data.active);
  applyTriggerText(node, data.activation_text || "");
  node.__illTriggers = data.presets || [];
  panel.saveStatus.style.color = "#9c9";
  return data;
}

async function selectTrigger(node) {
  const panel = ensurePanel(node);
  const preset = panel.presetSelect.value;
  const known = (node.__illTriggers || []).find((item) => item.name === preset);
  if (known) applyTriggerText(node, known.text || "");
  try {
    const data = await postTrigger(node, "select", preset, known?.text || "");
    if (data) panel.saveStatus.textContent = `Using ${data.active}`;
  } catch (err) {
    panel.saveStatus.style.color = "#f99";
    panel.saveStatus.textContent = String(err);
  }
}

async function saveTrigger(node, action) {
  const panel = ensurePanel(node);
  const text = panel.activation.value ?? "";
  const trigger = triggerWidgetForNode(node);
  if (trigger) trigger.value = text;
  let preset = panel.presetSelect.value;
  if (action === "add") {
    preset = (panel.presetName.value || "").trim();
    if (!preset) {
      panel.saveStatus.style.color = "#f99";
      panel.saveStatus.textContent = "Type a name, then Add";
      return;
    }
  }
  try {
    const data = await postTrigger(node, action, preset, text);
    if (!data) return;
    if (action === "add") {
      panel.presetName.value = "";
      panel.saveStatus.textContent = `Added ${data.active}. default is unchanged`;
    } else {
      panel.saveStatus.textContent = `Updated ${data.active}`;
    }
  } catch (err) {
    panel.saveStatus.style.color = "#f99";
    panel.saveStatus.textContent = String(err);
  }
}

async function refreshPanel(node) {
  const panel = ensurePanel(node);
  const widget = nameWidgetForNode(node);
  const name = widget?.value;
  if (!name) {
    panel.img.style.display = "none";
    panel.title.textContent = "No model selected";
    panel.activation.textContent = "";
    panel.desc.textContent = "";
    return;
  }

  const kind = kindForNode(node);
  panel.title.textContent = "Loading info…";
  if (!panel.isLora) panel.activation.textContent = "";
  panel.desc.textContent = "";

  try {
    const res = await api.fetchApi(
      `/illustrious/info?kind=${encodeURIComponent(kind)}&name=${encodeURIComponent(name)}`
    );
    const data = await res.json();
    if (data.error) {
      panel.title.textContent = data.error;
      panel.img.style.display = "none";
      return;
    }

    panel.title.textContent = data.model_name || name;
    const sidecar = data.activation_text || "";
    if (panel.isLora) {
      hideWidget(triggerWidgetForNode(node));
      const triggers = data.triggers || [];
      node.__illTriggers = triggers;
      fillPresetSelect(panel, triggers, data.active_trigger || "default");
      const switched = node.__illLastName && node.__illLastName !== name;
      const trigger = triggerWidgetForNode(node);
      const keepEdited = !switched && (trigger?.value || "").trim();
      applyTriggerText(node, keepEdited ? trigger.value : sidecar);
      node.__illLastName = name;
    } else {
      panel.activation.textContent = sidecar
        ? `Activation / trigger:\n${sidecar}`
        : "(no activation text in sidecar .json)";
    }
    panel.desc.textContent = data.description
      ? data.description
      : data.info_text || "";

    if (data.has_preview) {
      panel.img.style.display = "block";
      panel.img.src = `/illustrious/preview?kind=${encodeURIComponent(kind)}&name=${encodeURIComponent(name)}&t=${Date.now()}`;
    } else {
      panel.img.style.display = "none";
    }

    node.setDirtyCanvas?.(true, true);
  } catch (err) {
    panel.title.textContent = "Failed to load model info";
    panel.desc.textContent = String(err);
  }
}

function hookWidget(node) {
  const widget = nameWidgetForNode(node);
  if (!widget || widget.__illHooked) return;
  widget.__illHooked = true;
  // Friendly default header (app mode shows widget labels). Only fills in
  // a blank/default label so a user's own rename always wins.
  try {
    if (!widget.label || widget.label === widget.name) {
      widget.label = kindForNode(node) === "checkpoints" ? "Checkpoint" : "LoRA";
    }
  } catch { /* keep the stock widget name */ }
  const prev = widget.callback;
  widget.callback = function () {
    const r = prev?.apply(this, arguments);
    refreshPanel(node);
    return r;
  };
}

app.registerExtension({
  name: "IllustriousLoaders.PreviewPanel",
  async nodeCreated(node) {
    if (!LOADER_NODES.has(node.comfyClass || node.type)) return;
    // Defer until widgets exist
    setTimeout(() => {
      ensurePanel(node);
      hookWidget(node);
      refreshPanel(node);
    }, 50);
  },
});
