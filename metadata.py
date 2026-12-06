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
        if isinstance(raw, list):
            source = raw
        elif isinstance(raw, str):
            source = raw.splitlines()
        else:
            return
        words: list[str] = []
        for item in source:
            if isinstance(item, str):
                parts = [p.strip() for p in re.split(r"[,\n]+", item)]
                expanded: list[str] = []
                for part in parts:
                    if not part:
                        continue
                    sub = re.split(r"\.\s+", part)
                    expanded.extend(s.strip() for s in sub if s.strip())
                parts = expanded
            else:
                parts = [str(item).strip()]
            for part in parts:
                if part:
                    words.append(part)
        seen_lower: set[str] = set()
        words_dedup: list[str] = []
        for word in words:
            lowered = _normalize_key(word)
            if lowered not in seen_lower:
                seen_lower.add(lowered)
                words_dedup.append(word)
        if words_dedup and not info["trained_words"]:
            info["trained_words"] = words_dedup
        if words_dedup and not info["activation_text"]:
            info["activation_text"] = ", ".join(words_dedup)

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

    # Stability Matrix cm-info sidecars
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

    # Recompute auto-derived "character only" + "clothing" views from `default`.
    # Skip auto-derivation for custom LoRAs.
    is_custom = "custom lora" in model_path.lower()
    default_preset = next((p for p in presets if p["name"].lower() == "default"), None)
    if default_preset is not None and not is_custom:
        words = [w.strip() for w in re.split(r"[,\n]+", default_preset["text"]) if w.strip()]
        identity, clothing = _split_clothing_words(words)
        # Ensure derived presets exist and are up-to-date; overwrite if present.
        def _upsert_derived(name: str, text: str) -> None:
            nonlocal presets
            lower = name.lower()
            for i, p in enumerate(presets):
                if p["name"].lower() == lower:
                    # Preserve user-made presets; skip overwrite
                    return
            presets.append({"name": name, "text": text})
        if clothing:
            _upsert_derived(CLOTHING_PRESET_NAME, ", ".join(clothing))
            _upsert_derived(CHARACTER_ONLY_PRESET_NAME, ", ".join(identity))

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
    # Merge with what is already on disk so a stale in-memory list can never
    # delete user-made trigger presets. Existing entries win when names collide.
    existing = _clean_presets(data.get("trigger presets"))
    merged = _clean_presets(presets)
    seen = {p["name"].lower() for p in merged}
    for preset in existing:
        if preset["name"].lower() not in seen:
            merged.append(preset)
            seen.add(preset["name"].lower())
    chosen = next((p for p in merged if p["name"] == active), merged[0])
    data["trigger presets"] = merged
    data["active trigger"] = chosen["name"]
    data["activation text"] = chosen["text"]
    _write_sidecar(path, data)
    return {
        "presets": merged,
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
    if active.lower() in (CHARACTER_ONLY_PRESET_NAME, CLOTHING_PRESET_NAME):
        raise ValueError("The character-only and clothing triggers are derived views; edit the default trigger or a custom trigger instead")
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

CLOTHING_PRESET_NAME = "clothing"
CHARACTER_ONLY_PRESET_NAME = "character only"

# Words that mark clothing/accessory details (apparel + wearables). Single words
# are matched whole-word; multi-word entries match as substrings. Matching is
# case-insensitive. Trained words that contain any of these are routed to the
# "clothing" trigger preset; everything else stays in "default"/"character only".
_CLOTHING_KEYWORDS = frozenset({
    # apparel
    "shirt", "shirts", "t-shirt", "tshirt", "tee", "blouse", "top", "tops",
    "sweater", "hoodie", "jacket", "coat", "blazer", "suit", "tuxedo",
    "uniform", "dress", "dresses", "gown", "skirt", "skirts", "miniskirt",
    "pantyhose", "pants", "panties", "shorts", "jeans", "trousers", "leggings",
    "underwear", "bra", "lingerie", "swimsuit", "bikini", "one-piece", "swimwear",
    "sneakers", "shoes", "shoe", "boots", "boot", "heels", "heel", "sandals",
    "sandal", "slippers", "slipper", "footwear", "loafers", "pumps", "stilettos",
    "stiletto", "hat", "cap", "beanie", "helmet", "headwear", "headband",
    "gloves", "glove", "mittens", "scarf", "scarves", "necktie", "tie", "bowtie",
    "bow", "ribbon", "socks", "sock", "stockings", "thighhighs", "kneehighs",
    "apron", "robe", "nightgown", "pajamas", "pyjamas", "sleepwear", "costume",
    "armor", "cloak", "cape", "jersey", "vest", "cardigan", "pullover", "hood",
    "collar", "cuff", "cuffs", "sleeve", "sleeves", "hem", "pleat", "pleated",
    "zettai", "ryouiki", "kimono", "yukata", "sarong", "leotard", "bustier",
    "corset", "belt", "necklace", "earrings", "earring", "bracelet",
    "wristband", "ring", "jewelry", "jewellery", "pendant", "crown", "tiara",
    "mask", "sunglasses", "glasses", "eyeglasses", "bag", "purse", "handbag",
    "backpack", "wings", "tail", "choker", "garter", "fishnet", "fishnets",
    "lace", "satin", "silk", "denim", "leather", "mesh", "sheer",
    "piercing", "piercings",
    "breast", "breasts",
    "clothes",
})
_CLOTHING_PHRASES = tuple(sorted((k for k in _CLOTHING_KEYWORDS if " " in k or "-" in k)))
_CLOTHING_WORD_RE = re.compile(r"[a-z0-9]+")

# Phrases that imply a particular outfit even without a garment keyword.
_CLOTHING_PHRASE_HINTS = (
    "clothed", "nude", "naked", "topless", "bottomless", "unclothed",
    "dressed", "undressed", "outfit", "attire", "apparel",
)


def _is_clothing_token(word: str) -> bool:
    low = word.lower().strip()
    if not low:
        return False
    # A belt-buckle is a suspender on a character, not clothing itself.
    if "belt buckle" in low or "belt-buckle" in low:
        return False
    # Normalize punctuation to spaces so phrase hints match across commas.
    low = re.sub(r"[.,;:!?\"'()\[\]]", " ", low)
    low = re.sub(r"\s+", " ", low).strip()
    # Check phrase hints first.
    for hint in _CLOTHING_PHRASE_HINTS:
        if hint in low:
            return True
    # Multi-word keyword match.
    for phrase in _CLOTHING_PHRASES:
        if phrase in low:
            return True
    # Whole-word match on tokenized words.
    tokens = _CLOTHING_WORD_RE.findall(low)
    for token in tokens:
        if token in _CLOTHING_KEYWORDS:
            return True
        # crude singular/plural handling
        if token.endswith("s") and token[:-1] in _CLOTHING_KEYWORDS:
            return True
        if token.endswith("es") and token[:-2] in _CLOTHING_KEYWORDS:
            return True
    return False


def _normalize_key(word: str) -> str:
    """Casefold + trim + strip trailing punctuation + collapse whitespace so
    'Eye Color ' and 'eye color' are treated as the same trained word."""
    return re.sub(r"\s+", " ", word.strip().strip(".,;").lower())


def _split_clothing_words(words: list[str]) -> tuple[list[str], list[str]]:
    """Partition trained words into (identity/look, clothing)."""
    identity: list[str] = []
    clothing: list[str] = []
    for word in words:
        if _is_clothing_token(word):
            clothing.append(word)
        else:
            identity.append(word)
    return identity, clothing

