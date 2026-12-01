"""HTTP helpers so the node UI can show preview + prompt info without queuing."""
from __future__ import annotations

import hashlib
import mimetypes
import os
from urllib.parse import quote

from aiohttp import web

from .prompts import apply_library_action, load_library
from .metadata import (
    add_trigger_preset,
    build_info_text,
    find_preview_path,
    load_trigger_presets,
    read_sidecar_info,
    resolve_model_path,
    select_trigger_preset,
    update_trigger_preset,
)

try:
    from server import PromptServer
except Exception:  # pragma: no cover
    PromptServer = None

_lora_catalog_cache = {"key": None, "items": None}


def _ok_json(data):
    return web.json_response(data)


def _register():
    if PromptServer is None or getattr(PromptServer, "instance", None) is None:
        return
    routes = PromptServer.instance.routes

    @routes.get("/illustrious/info")
    async def illustrious_info(request):
        kind = request.rel_url.query.get("kind", "loras")
        name = request.rel_url.query.get("name", "")
        if kind not in ("loras", "checkpoints", "unet"):
            return _ok_json({"error": "kind must be loras, checkpoints, or unet"})
        path = resolve_model_path(kind, name)
        if not path:
            return _ok_json({"error": "not found", "name": name, "kind": kind})
        meta = read_sidecar_info(path)
        preview = find_preview_path(path)
        triggers = []
        active_trigger = ""
        activation = meta.get("activation_text") or ", ".join(meta.get("trained_words") or [])
        if kind == "loras":
            state = load_trigger_presets(path)
            triggers = state["presets"]
            active_trigger = state["active"]
            activation = state["activation_text"]
        return _ok_json(
            {
                "name": name,
                "kind": kind,
                "path": path,
                "has_preview": bool(preview),
                "preview_url": f"/illustrious/preview?kind={kind}&name={quote(name)}" if preview else None,
                "model_name": meta.get("model_name"),
                "activation_text": activation,
                "tags": meta.get("tags") if isinstance(meta.get("tags"), list) else [],
                "triggers": triggers,
                "active_trigger": active_trigger,
                "base_model": meta.get("base_model"),
                "description": meta.get("description"),
                "info_text": build_info_text(meta),
            }
        )

    @routes.post("/illustrious/trigger")
    async def illustrious_save_trigger(request):
        try:
            data = await request.json()
        except Exception:
            return _ok_json({"error": "expected JSON body"})
        kind = data.get("kind", "loras")
        name = data.get("name", "")
        text = data.get("activation_text", "")
        action = data.get("action") or "add"
        preset = data.get("preset") or ""
        if kind != "loras":
            return _ok_json({"error": "triggers are saved for LoRAs only"})
        if not isinstance(text, str):
            return _ok_json({"error": "activation_text must be a string"})
        path = resolve_model_path(kind, name)
        if not path:
            return _ok_json({"error": "not found", "name": name, "kind": kind})
        try:
            if action == "add":
                result = add_trigger_preset(path, preset, text.strip())
            elif action == "update":
                result = update_trigger_preset(path, preset, text.strip())
            elif action == "select":
                result = select_trigger_preset(path, preset)
            else:
                return _ok_json({"error": "action must be add, update, or select"})
        except ValueError as exc:
            return _ok_json({"error": str(exc)})
        return _ok_json({"ok": True, **result})

    @routes.get("/illustrious/lora-catalog")
    async def illustrious_lora_catalog(request):
        import folder_paths

        names = folder_paths.get_filename_list("loras")
        digest = hashlib.sha1("\n".join(names).encode("utf-8", "replace")).hexdigest()
        if _lora_catalog_cache["key"] != digest:
            items = []
            for name in names:
                norm = name.replace("\\", "/")
                items.append(
                    {
                        "name": norm,
                        "folder": os.path.dirname(norm),
                        "label": os.path.splitext(os.path.basename(norm))[0],
                    }
                )
            _lora_catalog_cache["key"] = digest
            _lora_catalog_cache["items"] = items
        items = _lora_catalog_cache["items"] or []
        return _ok_json({"count": len(items), "items": items})

    @routes.get("/illustrious/prompts")
    async def illustrious_prompts(_request):
        lib = load_library()
        return _ok_json(lib)

    @routes.post("/illustrious/prompts")
    async def illustrious_prompts_save(request):
        try:
            data = await request.json()
        except Exception:
            return _ok_json({"error": "expected JSON body"})
        if not isinstance(data, dict):
            return _ok_json({"error": "expected JSON body"})
        try:
            lib = apply_library_action(str(data.get("action") or ""), data)
        except ValueError as exc:
            return _ok_json({"error": str(exc)})
        return _ok_json({"ok": True, **lib})

    @routes.get("/illustrious/preview")
    async def illustrious_preview(request):
        kind = request.rel_url.query.get("kind", "loras")
        name = request.rel_url.query.get("name", "")
        path = resolve_model_path(kind, name)
        if not path:
            return web.Response(status=404, text="model not found")
        preview = find_preview_path(path)
        if not preview or not os.path.isfile(preview):
            return web.Response(status=404, text="preview not found")
        ctype = mimetypes.guess_type(preview)[0] or "application/octet-stream"
        return web.FileResponse(preview, headers={"Content-Type": ctype, "Cache-Control": "max-age=3600"})


try:
    _register()
except Exception as e:  # pragma: no cover
    print(f"[IllustriousLoaders] API routes not registered yet: {e}")
