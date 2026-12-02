import { app } from "/scripts/app.js";
import { api } from "/scripts/api.js";

let library = { groups: [], prompts: [] };
let libraryPromise = null;
const mounted = new Set();

function hideWidget(widget) {
  if (!widget || widget.__illHidden) return;
  widget.__illHidden = true;
  widget.hidden = true;
  widget.computeSize = () => [0, -4];
}

function isCombinedLike(nodeOrType) {
  const type = typeof nodeOrType === "string" ? nodeOrType : nodeOrType?.type;
  return ["IllustriousCombinedStacker", "IllustriousFullStacker"].includes(type);
}

function stackWidget(node) {
  const widgetName = isCombinedLike(node) ? "prompt_stack" : "stack";
  return (node.widgets || []).find((widget) => widget.name === widgetName);
}

function ensureStyle() {
  if (document.getElementById("ill-prompt-stacker-style")) return;
  const style = document.createElement("style");
  style.id = "ill-prompt-stacker-style";
  style.textContent = `
    .ill-ps { display:flex; flex-direction:column; gap:6px; width:100%; height:100%; box-sizing:border-box; color:#ddd; font-size:12px; }
    .ill-ps-bar, .ill-ps-crumbs, .ill-ps-tags, .ill-ps-row-actions { display:flex; gap:6px; align-items:center; flex-wrap:wrap; }
    .ill-ps input, .ill-ps textarea, .ill-ps select, .ill-ps button { font:inherit; color:#eee; background:#1b1b1b; border:1px solid #333; border-radius:4px; }
    .ill-ps button { cursor:pointer; padding:3px 8px; }
    .ill-ps button:hover, .ill-ps-tag.on { border-color:#5ee0c5; }
    .ill-ps-search, .ill-ps-form input, .ill-ps-form textarea, .ill-ps-form select { width:100%; box-sizing:border-box; padding:4px 6px; }
    .ill-ps-form { display:flex; flex-direction:column; gap:6px; background:#141414; border:1px solid #2c2c2c; border-radius:6px; padding:6px; }
    .ill-ps-form textarea { min-height:72px; resize:vertical; }
    .ill-ps-status { color:#9aa; font-size:11px; }
    .ill-ps-stack { display:flex; flex-direction:column; gap:4px; max-height:220px; overflow:auto; }
    .ill-ps-empty { color:#888; padding:4px 2px; }
    .ill-ps-row { display:grid; grid-template-columns:22px 1fr auto; gap:6px; align-items:start; padding:4px; background:#141414; border:1px solid #2c2c2c; border-radius:6px; }
    .ill-ps-row.off { opacity:0.45; }
    .ill-ps-name { font-weight:600; word-break:break-word; }
    .ill-ps-path, .ill-ps-preview { color:#888; font-size:10px; word-break:break-word; }
    .ill-ps-row textarea { width:100%; min-height:42px; margin-top:4px; padding:4px; resize:vertical; box-sizing:border-box; }
    .ill-ps-grid { flex:1; min-height:180px; overflow:auto; display:flex; flex-direction:column; gap:6px; }
    .ill-ps-folders, .ill-ps-cards { display:grid; grid-template-columns:repeat(auto-fill, minmax(140px, 1fr)); gap:6px; align-content:start; }
    .ill-ps-folder, .ill-ps-card { text-align:left; background:#1c2430; min-height:42px; }
    .ill-ps-card { background:#111; display:flex; flex-direction:column; gap:3px; padding:6px; }
    .ill-ps-card.ill-on { outline:2px solid #5ee0c5; }
    .ill-ps-tag { background:#10241f; color:#9fd; padding:2px 6px; }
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
  node.__illPromptStack = data
    .filter((item) => item && (item.id || item.text))
    .map((item) => ({
      id: String(item.id || ""),
      name: String(item.name || "prompt"),
      text: String(item.text || ""),
      on: item.on !== false,
      neg: item.neg === true,
    }));
}

function commit(node) {
  const widget = stackWidget(node);
  if (!widget) return;
  widget.value = JSON.stringify(node.__illPromptStack || []);
}

function groupById(id) {
  return library.groups.find((group) => group.id === id) || null;
}

function groupPath(id) {
  const names = [];
  const seen = new Set();
  let current = id;
  while (current && !seen.has(current)) {
    seen.add(current);
    const group = groupById(current);
    if (!group) break;
    names.push(group.name);
    current = group.parent;
  }
  return names.reverse().join(" / ");
}

function subtreeIds(id) {
  const ids = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const group of library.groups) {
      if (ids.has(group.parent) && !ids.has(group.id)) {
        ids.add(group.id);
        grew = true;
      }
    }
  }
  return ids;
}

function childGroups(parent) {
  return library.groups
    .filter((group) => (group.parent || "") === (parent || ""))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

function promptsIn(group) {
  return library.prompts
    .filter((prompt) => (prompt.group || "") === (group || ""))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

function allTags() {
  const tags = new Set();
  for (const prompt of library.prompts) {
    for (const tag of prompt.tags || []) tags.add(tag);
  }
  return [...tags].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
}

async function loadLibrary(force) {
  if (force) libraryPromise = null;
  if (!libraryPromise) {
    libraryPromise = api
      .fetchApi("/illustrious/prompts")
      .then((res) => res.json())
      .then((data) => {
        if (data.error) throw new Error(data.error);
        library = { groups: data.groups || [], prompts: data.prompts || [] };
        return library;
      })
      .catch((err) => {
        libraryPromise = null;
        throw err;
      });
  }
  return libraryPromise;
}

async function postAction(body) {
  const res = await api.fetchApi("/illustrious/prompts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!data.error) library = { groups: data.groups || [], prompts: data.prompts || [] };
  return data;
}

function paintSelection(node) {
  const ids = new Set((node.__illPromptStack || []).map((item) => item.id));
  node.__illPrompts.root.querySelectorAll(".ill-ps-card").forEach((card) => {
    card.classList.toggle("ill-on", ids.has(card.dataset.id));
  });
}

function renderStack(node) {
  const ui = node.__illPrompts;
  const stack = node.__illPromptStack || [];
  ui.stackHead.textContent = `Stack (${stack.length})`;
  ui.stack.replaceChildren();
  if (!stack.length) {
    const empty = document.createElement("div");
    empty.className = "ill-ps-empty";
    empty.textContent = "Click a prompt to add it. Click it again to take it off.";
    ui.stack.appendChild(empty);
    return;
  }
  stack.forEach((item, index) => {
    const row = document.createElement("div");
    row.className = item.on ? "ill-ps-row" : "ill-ps-row off";
    const enabled = document.createElement("input");
    enabled.type = "checkbox";
    enabled.checked = item.on;
    enabled.title = "Include this text";
    enabled.addEventListener("change", () => {
      item.on = enabled.checked;
      row.className = item.on ? "ill-ps-row" : "ill-ps-row off";
      commit(node);
    });
    const body = document.createElement("div");
    const name = document.createElement("div");
    name.className = "ill-ps-name";
    name.textContent = item.name || "prompt";
    const text = document.createElement("textarea");
    text.value = item.text || "";
    text.addEventListener("input", () => {
      item.text = text.value;
      commit(node);
    });
    body.append(name, text);
    const actions = document.createElement("div");
    actions.className = "ill-ps-row-actions";
    actions.style.flexDirection = "column";
    const routeLabel = item.neg ? "Neg" : "Pos";
    const route = smallButton(routeLabel, () => {
      item.neg = !item.neg;
      commit(node);
      renderStack(node);
    });
    route.title = item.neg ? "Sends to negative (click for positive)" : "Sends to positive (click for negative)";
    actions.append(
      route,
      smallButton("Up", () => moveItem(node, index, -1)),
      smallButton("Down", () => moveItem(node, index, 1)),
      smallButton("Save", () => saveStackItem(node, item)),
      smallButton("Remove", () => {
        node.__illPromptStack.splice(index, 1);
        commit(node);
        renderStack(node);
        paintSelection(node);
      })
    );
    row.append(enabled, body, actions);
    ui.stack.appendChild(row);
  });
}

function smallButton(text, onClick) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = text;
  button.addEventListener("click", onClick);
  return button;
}

function moveItem(node, index, delta) {
  const stack = node.__illPromptStack;
  const next = index + delta;
  if (next < 0 || next >= stack.length) return;
  const [item] = stack.splice(index, 1);
  stack.splice(next, 0, item);
  commit(node);
  renderStack(node);
}

function togglePrompt(node, prompt) {
  const stack = node.__illPromptStack || (node.__illPromptStack = []);
  const index = stack.findIndex((item) => item.id === prompt.id);
  if (index >= 0) stack.splice(index, 1);
  else stack.push({ id: prompt.id, name: prompt.name, text: prompt.text, on: true, neg: false });
  commit(node);
  renderStack(node);
  paintSelection(node);
}

async function saveStackItem(node, item) {
  const status = node.__illPrompts?.status;
  try {
    await loadLibrary(true);
    const existing = library.prompts.find((prompt) => prompt.id === item.id);
    const knownIds = new Set(library.prompts.map((prompt) => prompt.id));
    const body = existing
      ? {
          action: "update_prompt",
          id: existing.id,
          name: existing.name,
          text: String(item.text || "").trim(),
          group: existing.group || "",
          tags: existing.tags || [],
        }
      : {
          action: "add_prompt",
          name: String(item.name || "Saved prompt").trim(),
          text: String(item.text || "").trim(),
          group: node.__illPrompts?.folder || "",
          tags: [],
        };
    if (!body.name || !body.text) {
      if (status) {
        status.style.color = "#f99";
        status.textContent = "Prompt title and text are required";
      }
      return;
    }
    const data = await postAction(body);
    if (data.error) {
      if (status) {
        status.style.color = "#f99";
        status.textContent = data.error;
      }
      return;
    }
    if (!existing) {
      const saved = (data.prompts || []).find(
        (prompt) => !knownIds.has(prompt.id) && prompt.name === body.name && prompt.text === body.text
      );
      if (saved) {
        item.id = saved.id;
        commit(node);
      }
    }
    renderStack(node);
    renderLibrary(node);
    if (status) {
      status.style.color = "#9c9";
      status.textContent = existing ? "Saved changes to prompt library" : "Added to prompt library";
    }
  } catch (error) {
    if (status) {
      status.style.color = "#f99";
      status.textContent = String(error?.message || error);
    }
  }
}

// External API for other extensions (e.g. the Node Gallery photo viewer).
// Goes through the same read/commit/render cycle as the built-in UI so the
// entry shows up immediately and survives the next interaction.
function pushStackEntry(node, entry) {
  if (!node) return false;
  if (!Array.isArray(node.__illPromptStack)) readStack(node);
  const stack = node.__illPromptStack;
  const clean = {
    id: String(entry?.id || `external-${Date.now()}`),
    name: String(entry?.name || "prompt").slice(0, 120),
    text: String(entry?.text || ""),
    on: entry?.on !== false,
    neg: entry?.neg === true,
  };
  if (!clean.text.trim()) return false;
  const existing = stack.findIndex((item) => item && item.id === clean.id);
  if (existing >= 0) stack[existing] = clean;
  else stack.push(clean);
  commit(node);
  if (node.__illPrompts) {
    renderStack(node);
    paintSelection(node);
  }
  if (isCombinedLike(node)) {
    window.__illGalleryAPI?.refreshPromptStack?.(node);
  }
  return true;
}

window.__illPromptStackAPI = Object.assign(window.__illPromptStackAPI || {}, {
  pushStackEntry,
  stackWidget,
  getLibrary: (force = false) => loadLibrary(Boolean(force)),
  // Shared saved-library actions (edit/create/rename/delete) for other UIs.
  postAction,
  reloadLibrary: (force = true) => loadLibrary(Boolean(force)),
});

function renderCrumbs(node) {
  const ui = node.__illPrompts;
  ui.crumbs.replaceChildren();
  const all = smallButton("All", () => {
    ui.folder = "";
    ui.tag = "";
    ui.query = "";
    ui.search.value = "";
    ui.mode = "browse";
    renderLibrary(node);
  });
  ui.crumbs.appendChild(all);
  if (!ui.folder) return;
  const chain = [];
  const seen = new Set();
  let current = ui.folder;
  while (current && !seen.has(current)) {
    seen.add(current);
    const group = groupById(current);
    if (!group) break;
    chain.push(group);
    current = group.parent;
  }
  for (const group of chain.reverse()) {
    ui.crumbs.appendChild(
      smallButton(group.name, () => {
        ui.folder = group.id;
        ui.tag = "";
        ui.query = "";
        ui.search.value = "";
        ui.mode = "browse";
        renderLibrary(node);
      })
    );
  }
}

function matchingPrompts(ui) {
  const query = ui.query.trim().toLowerCase();
  const tag = (ui.tag || "").toLowerCase();
  return library.prompts.filter((prompt) => {
    if (tag && !(prompt.tags || []).some((item) => item.toLowerCase() === tag)) return false;
    if (!query) return true;
    const haystack = [prompt.name, prompt.text, ...(prompt.tags || []), groupPath(prompt.group)].join("\n").toLowerCase();
    return haystack.includes(query);
  });
}

function renderTags(node) {
  const ui = node.__illPrompts;
  ui.tags.replaceChildren();
  for (const tag of allTags()) {
    const button = smallButton(tag, () => {
      ui.tag = ui.tag === tag ? "" : tag;
      ui.mode = "browse";
      renderLibrary(node);
    });
    button.className = ui.tag === tag ? "ill-ps-tag on" : "ill-ps-tag";
    ui.tags.appendChild(button);
  }
}

function renderLibrary(node) {
  const ui = node.__illPrompts;
  renderCrumbs(node);
  renderTags(node);
  ui.grid.replaceChildren();
  if (ui.mode === "group") {
    ui.grid.appendChild(groupForm(node));
    return;
  }
  if (ui.mode === "prompt") {
    ui.grid.appendChild(promptForm(node));
    return;
  }

  const filtering = Boolean(ui.query.trim() || ui.tag);
  const prompts = filtering ? matchingPrompts(ui) : promptsIn(ui.folder);
  ui.status.textContent = filtering
    ? `${prompts.length} match${prompts.length === 1 ? "" : "es"}`
    : `${library.prompts.length} prompts`;

  if (!filtering) {
    const folders = childGroups(ui.folder);
    if (folders.length) {
      const row = document.createElement("div");
      row.className = "ill-ps-folders";
      for (const group of folders) {
        const button = smallButton(`${group.name}  ${countPrompts(group.id)}`, () => {
          ui.folder = group.id;
          renderLibrary(node);
        });
        button.className = "ill-ps-folder";
        row.appendChild(button);
      }
      ui.grid.appendChild(row);
    }
  }

  if (!prompts.length && !childGroups(ui.folder).length) {
    const empty = document.createElement("div");
    empty.className = "ill-ps-empty";
    empty.textContent = "New group makes a folder. New prompt saves text into the folder you have open.";
    ui.grid.appendChild(empty);
    return;
  }

  const cards = document.createElement("div");
  cards.className = "ill-ps-cards";
  for (const prompt of prompts) cards.appendChild(promptCard(node, prompt, filtering));
  ui.grid.appendChild(cards);
  paintSelection(node);
}

function countPrompts(groupId) {
  const ids = subtreeIds(groupId);
  return library.prompts.filter((prompt) => ids.has(prompt.group)).length;
}

function promptCard(node, prompt, showPath) {
  const card = document.createElement("div");
  card.className = "ill-ps-card";
  card.dataset.id = prompt.id;
  const name = document.createElement("div");
  name.className = "ill-ps-name";
  name.textContent = prompt.name;
  const preview = document.createElement("div");
  preview.className = "ill-ps-preview";
  preview.textContent = prompt.text;
  card.append(name, preview);
  if (showPath && prompt.group) {
    const path = document.createElement("div");
    path.className = "ill-ps-path";
    path.textContent = groupPath(prompt.group);
    card.appendChild(path);
  }
  if ((prompt.tags || []).length) {
    const tags = document.createElement("div");
    tags.className = "ill-ps-tags";
    for (const tag of prompt.tags) {
      const chip = document.createElement("span");
      chip.className = "ill-ps-tag";
      chip.textContent = tag;
      tags.appendChild(chip);
    }
    card.appendChild(tags);
  }
  const edit = smallButton("Edit", (event) => {
    event.stopPropagation();
    const ui = node.__illPrompts;
    ui.mode = "prompt";
    ui.editId = prompt.id;
    renderLibrary(node);
  });
  card.appendChild(edit);
  card.addEventListener("click", (event) => {
    if (event.target.closest("button")) return;
    togglePrompt(node, prompt);
  });
  return card;
}

function groupOptions(selected) {
  const select = document.createElement("select");
  const root = document.createElement("option");
  root.value = "";
  root.textContent = "All";
  select.appendChild(root);
  const ordered = [...library.groups].sort((a, b) => groupPath(a.id).localeCompare(groupPath(b.id)));
  for (const group of ordered) {
    const option = document.createElement("option");
    option.value = group.id;
    option.textContent = groupPath(group.id);
    select.appendChild(option);
  }
  select.value = selected || "";
  return select;
}

function groupForm(node) {
  const ui = node.__illPrompts;
  const form = document.createElement("form");
  form.className = "ill-ps-form";
  const existing = groupById(ui.editId);
  const title = document.createElement("div");
  title.className = "ill-ps-name";
  title.textContent = existing ? "Rename group" : "New group";
  const name = document.createElement("input");
  name.placeholder = "Group name";
  name.value = existing?.name || "";
  const row = document.createElement("div");
  row.className = "ill-ps-bar";
  row.append(
    smallButton(existing ? "Rename" : "Add group", async () => {
      const known = new Set(library.groups.map((group) => group.id));
      const data = await postAction(
        existing
          ? { action: "rename_group", id: existing.id, name: name.value }
          : { action: "add_group", name: name.value, parent: ui.folder || "" }
      );
      showResult(node, data);
      if (!data.error) {
        ui.mode = "browse";
        if (!existing) {
          const created = (data.groups || []).find((group) => !known.has(group.id));
          if (created) ui.folder = created.id;
        }
        refreshMounted();
      }
    }),
    smallButton("Cancel", () => {
      ui.mode = "browse";
      renderLibrary(node);
    })
  );
  form.append(title, name, row);
  form.addEventListener("submit", (event) => event.preventDefault());
  return form;
}

function promptForm(node) {
  const ui = node.__illPrompts;
  const existing = library.prompts.find((prompt) => prompt.id === ui.editId);
  const form = document.createElement("form");
  form.className = "ill-ps-form";
  const title = document.createElement("div");
  title.className = "ill-ps-name";
  title.textContent = existing ? "Edit prompt" : "New prompt";
  const name = document.createElement("input");
  name.placeholder = "Name";
  name.value = existing?.name || "";
  const text = document.createElement("textarea");
  text.placeholder = "Prompt text";
  text.value = existing?.text || "";
  const tags = document.createElement("input");
  tags.placeholder = "Tags, separated by commas";
  tags.value = (existing?.tags || []).join(", ");
  const group = groupOptions(existing ? existing.group : ui.folder);
  const row = document.createElement("div");
  row.className = "ill-ps-bar";
  row.append(
    smallButton("Save", async () => {
      const body = {
        action: existing ? "update_prompt" : "add_prompt",
        name: name.value,
        text: text.value,
        group: group.value,
        tags: tags.value,
      };
      if (existing) body.id = existing.id;
      const data = await postAction(body);
      showResult(node, data);
      if (!data.error) {
        ui.mode = "browse";
        ui.folder = group.value || "";
        refreshMounted();
      }
    }),
    smallButton("Cancel", () => {
      ui.mode = "browse";
      renderLibrary(node);
    })
  );
  if (existing) {
    row.appendChild(
      smallButton("Delete", async () => {
        const data = await postAction({ action: "delete_prompt", id: existing.id });
        showResult(node, data);
        if (!data.error) {
          ui.mode = "browse";
          ui.editId = "";
          refreshMounted();
        }
      })
    );
  }
  form.append(title, name, text, tags, group, row);
  form.addEventListener("submit", (event) => event.preventDefault());
  return form;
}

function showResult(node, data) {
  const status = node.__illPrompts.status;
  if (data.error) {
    status.style.color = "#f99";
    status.textContent = data.error;
    return;
  }
  status.style.color = "#9c9";
  status.textContent = "Saved";
}

function refreshMounted() {
  for (const node of mounted) {
    if (node.__illPrompts) renderLibrary(node);
  }
}

function fit(node) {
  const open = node.__illPrompts?.open !== false;
  const height = open ? 640 : 250;
  const dom = (node.widgets || []).find((widget) => widget.name === "ill_prompt_stacker");
  if (dom) dom.computeSize = () => [node.size[0], height];
  node.setSize([Math.max(node.size[0], 500), height + 90]);
}

function attach(node) {
  if (node.__illPrompts) return;
  ensureStyle();
  hideWidget(stackWidget(node));
  readStack(node);
  mounted.add(node);

  const root = document.createElement("div");
  root.className = "ill-ps";
  root.addEventListener("pointerdown", (event) => event.stopPropagation());

  const stackHead = document.createElement("div");
  stackHead.className = "ill-ps-name";
  const stack = document.createElement("div");
  stack.className = "ill-ps-stack";

  const bar = document.createElement("div");
  bar.className = "ill-ps-bar";
  const search = document.createElement("input");
  search.className = "ill-ps-search";
  search.type = "search";
  search.placeholder = "Filter by name, text, or tag";
  const status = document.createElement("div");
  status.className = "ill-ps-status";
  status.textContent = "Loading prompts…";
  bar.append(
    search,
    smallButton("New group", () => {
      ui.mode = "group";
      ui.editId = "";
      renderLibrary(node);
    }),
    smallButton("New prompt", () => {
      ui.mode = "prompt";
      ui.editId = "";
      renderLibrary(node);
    }),
    smallButton("Rename group", () => {
      if (!ui.folder) {
        status.style.color = "#f99";
        status.textContent = "Open a group first";
        return;
      }
      ui.mode = "group";
      ui.editId = ui.folder;
      renderLibrary(node);
    }),
    smallButton("Delete group", async () => {
      if (!ui.folder) {
        status.style.color = "#f99";
        status.textContent = "Open a group first";
        return;
      }
      const parent = groupById(ui.folder)?.parent || "";
      const data = await postAction({ action: "delete_group", id: ui.folder });
      showResult(node, data);
      if (!data.error) {
        ui.folder = parent;
        ui.mode = "browse";
        refreshMounted();
        status.style.color = "#9c9";
        status.textContent = "Group removed. Its prompts moved up one level.";
      }
    }),
    smallButton("Refresh", async () => {
      status.style.color = "";
      status.textContent = "Refreshing saved prompts…";
      try {
        await loadLibrary(true);
        refreshMounted();
        status.style.color = "#9c9";
        status.textContent = "Saved prompts refreshed";
      } catch (error) {
        status.style.color = "#f99";
        status.textContent = String(error?.message || error);
      }
    }),
    smallButton("Hide library", () => {
      ui.open = !ui.open;
      ui.grid.style.display = ui.open ? "flex" : "none";
      ui.crumbs.style.display = ui.open ? "flex" : "none";
      ui.tags.style.display = ui.open ? "flex" : "none";
      const toggle = bar.querySelector("[data-toggle]");
      if (toggle) toggle.textContent = ui.open ? "Hide library" : "Show library";
      fit(node);
    })
  );
  bar.lastChild.dataset.toggle = "1";

  const crumbs = document.createElement("div");
  crumbs.className = "ill-ps-crumbs";
  const tags = document.createElement("div");
  tags.className = "ill-ps-tags";
  const grid = document.createElement("div");
  grid.className = "ill-ps-grid";
  root.append(stackHead, stack, bar, status, crumbs, tags, grid);

  const promptDOMWidget = node.addDOMWidget("ill_prompt_stacker", "ILLPROMPTS", root, {
    serialize: false,
    hideOnZoom: false,
    getMinHeight: () => (node.__illPrompts?.open === false ? 250 : 640),
  });
  // Friendly App Mode header that sticks (widget labels survive save/load).
  if (promptDOMWidget) promptDOMWidget.label = "Prompt stack";

  const ui = {
    root,
    stackHead,
    stack,
    search,
    status,
    crumbs,
    tags,
    grid,
    folder: "",
    query: "",
    tag: "",
    mode: "browse",
    editId: "",
    open: true,
  };
  node.__illPrompts = ui;

  let searchTimer = 0;
  search.addEventListener("input", () => {
    ui.query = search.value;
    ui.mode = "browse";
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => renderLibrary(node), 160);
  });

  renderStack(node);
  fit(node);
  loadLibrary(false)
    .then(() => renderLibrary(node))
    .catch((err) => {
      status.style.color = "#f99";
      status.textContent = String(err);
    });
}

app.registerExtension({
  name: "IllustriousLoaders.PromptStacker",
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== "IllustriousPromptStacker") return;
    const onCreated = nodeType.prototype.onNodeCreated;
    const onConfigured = nodeType.prototype.onConfigure;
    const onRemoved = nodeType.prototype.onRemoved;
    nodeType.prototype.onNodeCreated = function () {
      const result = onCreated?.apply(this, arguments);
      attach(this);
      return result;
    };
    nodeType.prototype.onConfigure = function (info) {
      const result = onConfigured?.apply(this, arguments);
      if (this.__illPrompts) {
        readStack(this);
        renderStack(this);
        paintSelection(this);
      }
      return result;
    };
    nodeType.prototype.onRemoved = function () {
      mounted.delete(this);
      return onRemoved?.apply(this, arguments);
    };
  },
});
