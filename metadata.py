"""Read Civitai / CM sidecar metadata + preview images next to model files."""
from __future__ import annotations

import json
import os
import re
from typing import Any

import folder_paths

PREVIEW_EXTS = (
    ".preview.png",
    ".preview.jpeg",
    ".preview.jpg",
    ".preview.webp",
    ".png",
    ".jpeg",
    ".jpg",
    ".webp",
)


def resolve_model_path(kind: str, name: str) -> str | None:
    """kind: 'checkpoints' | 'loras'"""
    if not name:
        return None
    try:
        path = folder_paths.get_full_path(kind, name)
    except Exception:
        path = None
    if path and os.path.isfile(path):
        return path
    # Fallback: scan filename lists for exact match
    try:
        for fn in folder_paths.get_filename_list(kind):
            if fn.replace("\\", "/") == name.replace("\\", "/"):
                return folder_paths.get_full_path(kind, fn)
    except Exception:
        pass
    return None


def find_preview_path(model_path: str) -> str | None:
    base, _ = os.path.splitext(model_path)
    dirname = os.path.dirname(model_path)
    stem = os.path.basename(base)

    for ext in PREVIEW_EXTS:
        candidate = base + ext if ext.startswith(".preview") else base + ext
        # For ".png" style, avoid matching other files incorrectly: only stem.ext
        if not ext.startswith(".preview"):
            candidate = os.path.join(dirname, stem + ext)
        if os.path.isfile(candidate):
            return candidate

    # Numbered gallery: stem_0.jpg
    for i in range(0, 8):
        for ext in (".jpg", ".jpeg", ".png", ".webp"):
            candidate = os.path.join(dirname, f"{stem}_{i}{ext}")
            if os.path.isfile(candidate):
                return candidate
    return None


def _strip_html(text: str) -> str:
    text = re.sub(r"(?is)<script.*?>.*?</script>", "", text)
    text = re.sub(r"(?is)<style.*?>.*?</style>", "", text)
    text = re.sub(r"(?s)<[^>]+>", " ", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text


def _load_json(path: str) -> dict[str, Any] | None:
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return None


def read_sidecar_info(model_path: str) -> dict[str, Any]:
    """Return activation text, description, model name from sidecar files."""
    base, _ = os.path.splitext(model_path)
    info: dict[str, Any] = {
        "model_name": os.path.basename(base),
        "activation_text": "",
        "description": "",
        "base_model": "",
        "trained_words": [],
        "tags": [],
    }

    def merge_tags(raw: Any) -> None:
        values = raw if isinstance(raw, list) else [raw] if isinstance(raw, str) else []
        existing = {str(tag).strip().casefold() for tag in info["tags"]}
        for value in values:
            tag = str(value or "").strip()
            if tag and tag.casefold() not in existing:
                info["tags"].append(tag)
                existing.add(tag.casefold())

    def merge_trained_words(raw: Any) -> None:
        if not isinstance(raw, list):
            return
        words = list(dict.fromkeys(str(word).strip() for word in raw if str(word or "").strip()))
        if words and not info["trained_words"]:
            info["trained_words"] = words
        if words and not info["activation_text"]:
            info["activation_text"] = ", ".join(words)

    # Compact CM/Forge style .json (activation text)
    j = _load_json(base + ".json")
    if j:
        act = j.get("activation text") or j.get("activation_text") or j.get("trigger") or ""
        if isinstance(act, list):
            act = ", ".join(str(x) for x in act)
        info["activation_text"] = str(act).strip()
        desc = j.get("description") or ""
        info["description"] = _strip_html(str(desc))[:800]
        merge_tags(j.get("tags"))
        merge_trained_words(j.get("trained_words") or j.get("trainedWords"))
        version_data = j.get("version") if isinstance(j.get("version"), dict) else {}
        merge_trained_words(version_data.get("trainedWords"))
        if j.get("sd version"):
            info["base_model"] = str(j.get("sd version"))

    # Civitai API dump
    api = _load_json(base + ".api_info.json")
    if api:
        if api.get("name"):
            info["model_name"] = str(api["name"])
        if not info["description"] and api.get("description"):
            info["description"] = _strip_html(str(api["description"]))[:800]
        merge_tags(api.get("tags"))
        versions = api.get("modelVersions") or []
        if versions:
            v0 = versions[0] or {}
            words = v0.get("trainedWords") or []
            merge_trained_words(words)
            if v0.get("baseModel"):
                info["base_model"] = str(v0["baseModel"])

    # Civitai .civitai.info dump (also written by Node Gallery downloads)
    civitai = _load_json(base + ".civitai.info")
    if civitai:
        if civitai.get("name"):
            info["model_name"] = str(civitai["name"])
        if not info["description"] and civitai.get("description"):
            info["description"] = _strip_html(str(civitai["description"]))[:800]
        merge_tags(civitai.get("tags"))
        versions = civitai.get("modelVersions") if isinstance(civitai.get("modelVersions"), list) else []
        if versions and isinstance(versions[0], dict):
            v0 = versions[0]
            merge_trained_words(v0.get("trainedWords") or [])
            if v0.get("baseModel"):
                info["base_model"] = str(v0["baseModel"])

    # Stability Matrix / Civitai Manager cm-info
    cm = _load_json(base + ".cm-info.json")
    if cm:
        if cm.get("ModelName"):
            info["model_name"] = str(cm["ModelName"])
        if not info["description"] and cm.get("ModelDescription"):
            info["description"] = _strip_html(str(cm["ModelDescription"]))[:800]
        merge_tags(cm.get("Tags") or cm.get("tags"))
        merge_trained_words(cm.get("TrainedWords") or cm.get("trained_words"))
        if cm.get("BaseModel"):
            info["base_model"] = str(cm["BaseModel"])

    return info


def _sidecar_json_path(model_path: str) -> str:
    base, _ = os.path.splitext(model_path)
    return base + ".json"


def _write_sidecar(path: str, data: dict[str, Any]) -> None:
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        json.dump(data, f, ensure_ascii=False, indent=4)
        f.write("\n")


def _clean_presets(raw: Any) -> list[dict[str, str]]:
    presets: list[dict[str, str]] = []
    if not isinstance(raw, list):
        return presets
    seen: set[str] = set()
    for item in raw:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or "").strip()
        text = str(item.get("text") if item.get("text") is not None else "")
        if not name or name.lower() in seen:
            continue
        seen.add(name.lower())
        presets.append({"name": name, "text": text})
    return presets


def load_trigger_presets(model_path: str) -> dict[str, Any]:
    """Return saved trigger variants. The first one, named default, is the original.

    The original is captured once from the LoRA's trained words and is not replaced
    when another trigger is added.
    """
    path = _sidecar_json_path(model_path)
    data = _load_json(path)
    if not isinstance(data, dict):
        data = {}

    presets = _clean_presets(data.get("trigger presets"))
    if not any(p["name"].lower() == "default" for p in presets):
        meta = read_sidecar_info(model_path)
        original = ", ".join(meta.get("trained_words") or []) or meta.get("activation_text") or ""
        presets.insert(0, {"name": "default", "text": original})
        data["trigger presets"] = presets
        data.setdefault("activation text", original)
        data.setdefault("active trigger", "default")
        _write_sidecar(path, data)

    active = str(data.get("active trigger") or "default")
    if not any(p["name"] == active for p in presets):
        active = "default"
    current = next((p["text"] for p in presets if p["name"] == active), presets[0]["text"])
    return {"presets": presets, "active": active, "activation_text": current, "path": path}


def _store_presets(model_path: str, presets: list[dict[str, str]], active: str) -> dict[str, Any]:
    path = _sidecar_json_path(model_path)
    data = _load_json(path)
    if not isinstance(data, dict):
        data = {}
    chosen = next((p for p in presets if p["name"] == active), presets[0])
    data["trigger presets"] = presets
    data["active trigger"] = chosen["name"]
    data["activation text"] = chosen["text"]
    _write_sidecar(path, data)
    return {
        "presets": presets,
        "active": chosen["name"],
        "activation_text": chosen["text"],
        "saved": os.path.basename(path),
    }


def add_trigger_preset(model_path: str, preset_name: str, text: str) -> dict[str, Any]:
    name = (preset_name or "").strip()
    if not name:
        raise ValueError("Give the new trigger a name")
    if name.lower() == "default":
        raise ValueError("default is the original trigger. Pick another name")
    state = load_trigger_presets(model_path)
    presets = state["presets"]
    if any(p["name"].lower() == name.lower() for p in presets):
        raise ValueError(f"A trigger named {name} already exists")
    presets.append({"name": name, "text": text})
    return _store_presets(model_path, presets, name)


def update_trigger_preset(model_path: str, preset_name: str, text: str) -> dict[str, Any]:
    name = (preset_name or "").strip()
    if name.lower() == "default":
        raise ValueError("The default trigger stays as the original")
    state = load_trigger_presets(model_path)
    presets = state["presets"]
    found = False
    for preset in presets:
        if preset["name"] == name:
            preset["text"] = text
            found = True
            break
    if not found:
        raise ValueError(f"No trigger named {name}")
    return _store_presets(model_path, presets, name)


def select_trigger_preset(model_path: str, preset_name: str) -> dict[str, Any]:
    name = (preset_name or "").strip() or "default"
    state = load_trigger_presets(model_path)
    if not any(p["name"] == name for p in state["presets"]):
        raise ValueError(f"No trigger named {name}")
    return _store_presets(model_path, state["presets"], name)


def save_activation_text(model_path: str, text: str) -> str:
    """Save text onto the active trigger. default is left unchanged."""
    state = load_trigger_presets(model_path)
    active = state["active"]
    if active.lower() == "default":
        added = add_trigger_preset(model_path, "edited", text)
        return added["saved"]
    updated = update_trigger_preset(model_path, active, text)
    return updated["saved"]


def build_info_text(info: dict[str, Any]) -> str:
    parts = []
    if info.get("model_name"):
        parts.append(f"Name: {info['model_name']}")
    if info.get("base_model"):
        parts.append(f"Base: {info['base_model']}")
    if info.get("activation_text"):
        parts.append(f"Activation / trigger:\n{info['activation_text']}")
    elif info.get("trained_words"):
        parts.append("Activation / trigger:\n" + ", ".join(info["trained_words"]))
    if info.get("description"):
        parts.append(f"Description:\n{info['description']}")
    return "\n\n".join(parts) if parts else "(no sidecar metadata found — place .json / .preview next to the model)"
