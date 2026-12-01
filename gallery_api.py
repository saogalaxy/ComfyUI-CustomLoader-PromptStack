"""Independent Civitai search, local-library, settings, and download APIs."""
from __future__ import annotations

import asyncio
import json
import os
import queue
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from typing import Any

import folder_paths
from aiohttp import web

from .metadata import read_sidecar_info, resolve_model_path

try:
    from server import PromptServer
except Exception:  # pragma: no cover
    PromptServer = None

API_ROOT = "https://civitai.com/api/v1"
DOWNLOAD_ROOT = "https://civitai.com/api/download/models"
MAX_JOBS = 500
WORKERS = 3
_jobs: dict[str, dict[str, Any]] = {}
_jobs_lock = threading.RLock()
_queue: queue.Queue[str] = queue.Queue(maxsize=MAX_JOBS)
_workers_started = False


class _SafeRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        redirected = super().redirect_request(req, fp, code, msg, headers, newurl)
        if redirected:
            old_host = urllib.parse.urlparse(req.full_url).hostname
            new_host = urllib.parse.urlparse(newurl).hostname
            if old_host != new_host:
                redirected.remove_header("Authorization")
        return redirected


_safe_opener = urllib.request.build_opener(_SafeRedirectHandler())


def _data_dir() -> str:
    path = os.path.join(folder_paths.get_user_directory(), "illustrious")
    os.makedirs(path, exist_ok=True)
    return path


def _config_path() -> str:
    return os.path.join(_data_dir(), "gallery_config.json")


def _history_path() -> str:
    return os.path.join(_data_dir(), "gallery_downloads.json")


def _default_config() -> dict[str, Any]:
    return {
        "civitai_api_key": "",
        "allow_nsfw": False,
        "download_dirs": {"loras": "", "checkpoints": "", "unet": ""},
    }


def _load_config() -> dict[str, Any]:
    config = _default_config()
    try:
        with open(_config_path(), "r", encoding="utf-8") as handle:
            saved = json.load(handle)
        if isinstance(saved, dict):
            config.update(saved)
    except (OSError, ValueError):
        pass
    dirs = config.get("download_dirs")
    if not isinstance(dirs, dict):
        dirs = {}
    config["download_dirs"] = {
        "loras": str(dirs.get("loras") or ""),
        "checkpoints": str(dirs.get("checkpoints") or ""),
        "unet": str(dirs.get("unet") or ""),
    }
    return config


def _save_config(config: dict[str, Any]) -> None:
    tmp = _config_path() + ".tmp"
    with open(tmp, "w", encoding="utf-8") as handle:
        json.dump(config, handle, ensure_ascii=False, indent=2)
    os.replace(tmp, _config_path())
    _sync_download_roots(config)


def _sync_download_roots(config: dict[str, Any] | None = None) -> None:
    config = config or _load_config()
    add_path = getattr(folder_paths, "add_model_folder_path", None)
    if not callable(add_path):
        return
    dirs = config.get("download_dirs") if isinstance(config.get("download_dirs"), dict) else {}
    for kind, folder_name in (("loras", "loras"), ("checkpoints", "checkpoints"), ("unet", "unet")):
        path = str(dirs.get(kind) or "").strip()
        if not path:
            continue
        try:
            add_path(folder_name, os.path.abspath(os.path.expanduser(path)), is_default=False)
        except Exception as exc:
            print(f"[Node Gallery] Could not register {folder_name} folder {path}: {exc}")


def _json_headers(config: dict[str, Any]) -> dict[str, str]:
    headers = {"Accept": "application/json", "User-Agent": "ComfyUI-Node-Gallery/1"}
    key = str(config.get("civitai_api_key") or "").strip()
    if key:
        headers["Authorization"] = f"Bearer {key}"
    return headers


def _fetch_json(url: str, config: dict[str, Any]) -> dict[str, Any]:
    request = urllib.request.Request(url, headers=_json_headers(config))
    with _safe_opener.open(request, timeout=30) as response:
        data = response.read()
    parsed = json.loads(data.decode("utf-8", "replace"))
    return parsed if isinstance(parsed, dict) else {}


def _folder_for(kind: str) -> str:
    config = _load_config()
    kind = _folder_kind(kind)
    override = str((config.get("download_dirs") or {}).get(kind) or "").strip()
    if override:
        return os.path.abspath(os.path.expanduser(override))
    try:
        roots = folder_paths.get_folder_paths(kind)
        if roots:
            return os.path.abspath(roots[0])
    except Exception:
        pass
    default_folder = "unet" if kind == "unet" else kind
    return os.path.abspath(os.path.join(folder_paths.models_dir, default_folder))


def _folder_kind(kind: str) -> str:
    value = str(kind or "").strip().lower()
    if value in {"checkpoint", "checkpoints"}:
        return "checkpoints"
    if value in {"unet", "unets", "diffusion_models"}:
        return "unet"
    return "loras"


def _safe_name(value: Any, fallback: str = "civitai_model") -> str:
    name = str(value or "").strip()
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", name)
    name = re.sub(r"\s+", " ", name).strip(" .")
    if not name:
        name = fallback
    if not os.path.splitext(name)[1]:
        name += ".safetensors"
    return name[:180]


def _safe_subfolder(value: Any) -> str:
    parts = []
    for raw in str(value or "").replace("\\", "/").split("/"):
        part = re.sub(r'[<>:"|?*\x00-\x1f]+', "_", raw).strip(" .")
        if part and part not in {".", ".."}:
            parts.append(part[:80])
    return os.path.join(*parts) if parts else ""


def _write_history() -> None:
    with _jobs_lock:
        data = list(_jobs.values())[-500:]
    tmp = _history_path() + ".tmp"
    try:
        with open(tmp, "w", encoding="utf-8") as handle:
            json.dump(data, handle, ensure_ascii=False, indent=2)
        os.replace(tmp, _history_path())
    except OSError:
        pass


def _load_history() -> None:
    if _jobs:
        return
    try:
        with open(_history_path(), "r", encoding="utf-8") as handle:
            data = json.load(handle)
        if isinstance(data, list):
            for item in data[-500:]:
                if isinstance(item, dict) and item.get("id"):
                    item["status"] = "interrupted" if item.get("status") in {"queued", "downloading"} else item.get("status")
                    _jobs[str(item["id"])] = item
    except (OSError, ValueError):
        pass


def _download_worker() -> None:
    while True:
        job_id = _queue.get()
        try:
            with _jobs_lock:
                job = _jobs.get(job_id)
                if not job:
                    continue
                if job.get("cancel_requested"):
                    job["status"] = "cancelled"
                    job["cancelled_at"] = time.time()
                    _write_history()
                    continue
                job["status"] = "downloading"
                job["started_at"] = time.time()
                _write_history()
            config = _load_config()
            key = str(config.get("civitai_api_key") or "").strip()
            headers = {"User-Agent": "ComfyUI-Node-Gallery/1"}
            if key:
                headers["Authorization"] = f"Bearer {key}"
            url = str(job.get("download_url") or "").strip() or f"{DOWNLOAD_ROOT}/{urllib.parse.quote(str(job['version_id']))}"
            request = urllib.request.Request(url, headers=headers)
            target = str(job["target_path"])
            os.makedirs(os.path.dirname(target), exist_ok=True)
            temp = target + f".{job_id}.part"
            try:
                with _safe_opener.open(request, timeout=60) as response, open(temp, "wb") as out:
                    total = int(response.headers.get("Content-Length") or 0)
                    job["total"] = total
                    while True:
                        chunk = response.read(1024 * 1024)
                        if not chunk:
                            break
                        with _jobs_lock:
                            if job.get("cancel_requested"):
                                raise InterruptedError("Cancelled")
                        out.write(chunk)
                        job["progress"] = out.tell()
                        if out.tell() % (8 * 1024 * 1024) < 1024 * 1024:
                            _write_history()
                os.replace(temp, target)
                with _jobs_lock:
                    job["status"] = "completed"
                    job["completed_at"] = time.time()
                    job["progress"] = os.path.getsize(target)
            except InterruptedError:
                try:
                    os.remove(temp)
                except OSError:
                    pass
                with _jobs_lock:
                    job["status"] = "cancelled"
                    job["cancelled_at"] = time.time()
            except Exception as exc:
                try:
                    os.remove(temp)
                except OSError:
                    pass
                with _jobs_lock:
                    job["status"] = "failed"
                    job["error"] = str(exc)
                    job["failed_at"] = time.time()
        finally:
            _write_history()
            _queue.task_done()


def _ensure_workers() -> None:
    global _workers_started
    if _workers_started:
        return
    _load_history()
    for index in range(WORKERS):
        threading.Thread(target=_download_worker, name=f"node-gallery-download-{index + 1}", daemon=True).start()
    _workers_started = True


def _public_config(config: dict[str, Any]) -> dict[str, Any]:
    roots = {}
    for kind in ("loras", "checkpoints", "unet"):
        try:
            roots[kind] = _folder_for(kind)
        except Exception:
            roots[kind] = ""
    return {
        "api_key_set": bool(str(config.get("civitai_api_key") or "").strip()),
        "allow_nsfw": bool(config.get("allow_nsfw")),
        "download_dirs": config.get("download_dirs") or {},
        "roots": roots,
    }


async def settings_api(request: web.Request) -> web.Response:
    if request.method == "GET":
        return web.json_response(_public_config(_load_config()))
    try:
        body = await request.json()
        config = _load_config()
        if "civitai_api_key" in body and str(body.get("civitai_api_key") or "").strip():
            config["civitai_api_key"] = str(body["civitai_api_key"]).strip()
        if body.get("clear_api_key") is True:
            config["civitai_api_key"] = ""
        if "allow_nsfw" in body:
            config["allow_nsfw"] = bool(body["allow_nsfw"])
        dirs = body.get("download_dirs")
        if isinstance(dirs, dict):
            for kind in ("loras", "checkpoints", "unet"):
                value = str(dirs.get(kind) or "").strip()
                if value:
                    config["download_dirs"][kind] = os.path.abspath(os.path.expanduser(value))
                else:
                    config["download_dirs"][kind] = ""
        _save_config(config)
        return web.json_response({"success": True, **_public_config(config)})
    except Exception as exc:
        return web.json_response({"success": False, "error": str(exc)}, status=400)


async def search_api(request: web.Request) -> web.Response:
    try:
        config = _load_config()
        kind = str(request.query.get("kind") or "loras").lower()
        civitai_type = "Checkpoint" if kind in {"checkpoint", "checkpoints", "unet", "unets"} else "LORA"
        params = {
            "types": civitai_type,
            "limit": str(max(1, min(int(request.query.get("limit", "40")), 100))),
            "sort": str(request.query.get("sort") or "Highest Rated"),
            "period": str(request.query.get("period") or "AllTime"),
            "nsfw": "true" if config.get("allow_nsfw") else "false",
            "primaryFileOnly": "true",
        }
        for key in ("query", "cursor", "baseModels", "tag", "category", "username"):
            value = str(request.query.get(key) or "").strip()
            if value:
                params[key] = value
        if str(request.query.get("favorites") or "").lower() in {"1", "true"}:
            params["favorites"] = "true"
        url = f"{API_ROOT}/models?{urllib.parse.urlencode(params)}"
        data = await asyncio.to_thread(_fetch_json, url, config)
        return web.json_response(data)
    except urllib.error.HTTPError as exc:
        message = exc.read().decode("utf-8", "replace")[:600]
        return web.json_response({"success": False, "error": message or str(exc)}, status=exc.code)
    except Exception as exc:
        return web.json_response({"success": False, "error": str(exc)}, status=502)


def _read_json_file(path: str) -> dict[str, Any]:
    try:
        with open(path, "r", encoding="utf-8") as handle:
            data = json.load(handle)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _local_identity(model_path: str) -> dict[str, str]:
    base = os.path.splitext(model_path)[0]
    identity = {"model_id": "", "version_id": "", "creator": ""}
    for suffix in (".civitai.info", ".api_info.json"):
        data = _read_json_file(base + suffix)
        if not data:
            continue
        model_id = str(data.get("modelId") or data.get("model_id") or "")
        if not model_id and not data.get("modelVersionId") and data.get("id"):
            model_id = str(data.get("id"))
        identity["model_id"] = model_id or identity["model_id"]
        versions = data.get("modelVersions") if isinstance(data.get("modelVersions"), list) else []
        if versions and isinstance(versions[0], dict):
            identity["version_id"] = str(versions[0].get("id") or identity["version_id"] or "")
        identity["version_id"] = str(data.get("modelVersionId") or identity["version_id"] or "")
        if not identity["version_id"] and data.get("modelId") and data.get("id"):
            identity["version_id"] = str(data.get("id"))
        creator = data.get("creator")
        if isinstance(creator, dict):
            identity["creator"] = str(creator.get("username") or identity["creator"] or "")
        elif creator:
            identity["creator"] = str(creator)
        if identity["model_id"] and identity["version_id"]:
            break
    return identity


async def local_api(request: web.Request) -> web.Response:
    kind = _folder_kind(request.query.get("kind") or "loras")
    try:
        names = folder_paths.get_filename_list(kind)
        items = []
        for name in names:
            path = resolve_model_path(kind, name)
            info = read_sidecar_info(path) if path else {}
            identity = _local_identity(path) if path else {"model_id": "", "version_id": "", "creator": ""}
            norm = str(name).replace("\\", "/")
            items.append({
                "name": norm,
                "label": os.path.splitext(os.path.basename(norm))[0],
                "folder": os.path.dirname(norm),
                "kind": kind,
                "size": os.path.getsize(path) if path and os.path.isfile(path) else 0,
                "base_model": info.get("base_model") or "",
                "tags": info.get("tags") or [],
                "trained_words": info.get("trained_words") or [],
                "activation_text": info.get("activation_text") or "",
                "model_name": info.get("model_name") or os.path.splitext(os.path.basename(norm))[0],
                "description": info.get("description") or "",
                "preview_url": f"/illustrious/preview?kind={kind}&name={urllib.parse.quote(norm)}",
                **identity,
            })
        return web.json_response({"success": True, "items": items})
    except Exception as exc:
        return web.json_response({"success": False, "error": str(exc), "items": []}, status=500)


def _slim_image(item: dict[str, Any]) -> dict[str, Any]:
    raw_meta = item.get("meta") if isinstance(item.get("meta"), dict) else {}
    meta = dict(raw_meta)
    nested = raw_meta.get("meta")
    if isinstance(nested, dict):
        meta.update(nested)
    stats = item.get("stats") if isinstance(item.get("stats"), dict) else {}
    thumbnail = item.get("thumbnail") if isinstance(item.get("thumbnail"), dict) else {}

    resources: list[dict[str, Any]] = []
    raw_resources = meta.get("civitaiResources")
    if isinstance(raw_resources, dict):
        raw_resources = [raw_resources]
    if not isinstance(raw_resources, list):
        raw_resources = meta.get("resources")
        if isinstance(raw_resources, dict):
            raw_resources = [raw_resources]
    if isinstance(raw_resources, list):
        for resource in raw_resources:
            if not isinstance(resource, dict):
                continue
            resources.append({
                "type": str(resource.get("type") or ""),
                "modelId": resource.get("modelId"),
                "modelVersionId": resource.get("modelVersionId"),
                "name": str(resource.get("name") or ""),
                "weight": resource.get("weight"),
            })
    if not resources:
        for version_id in item.get("modelVersionIds") or []:
            if str(version_id or "").isdigit():
                resources.append({"type": "", "modelId": None, "modelVersionId": version_id, "name": "", "weight": None})

    return {
        "id": item.get("id"),
        "url": str(item.get("url") or ""),
        "type": str(item.get("type") or "image"),
        "thumbnail": {
            "url": str(thumbnail.get("url") or ""),
            "width": int(thumbnail.get("width") or 0),
            "height": int(thumbnail.get("height") or 0),
        },
        "width": int(item.get("width") or 0),
        "height": int(item.get("height") or 0),
        "nsfwLevel": item.get("nsfwLevel") or 0,
        "browsingLevel": int(item.get("browsingLevel") or item.get("nsfwLevel") or 0),
        "prompt": str(meta.get("prompt") or ""),
        "negative": str(meta.get("negativePrompt") or ""),
        "seed": meta.get("seed"),
        "steps": meta.get("steps"),
        "sampler": str(meta.get("sampler") or ""),
        "cfg": meta.get("cfgScale"),
        "size": str(meta.get("Size") or ""),
        "model": str(meta.get("Model") or ""),
        "baseModel": str(item.get("baseModel") or ""),
        "resources": resources,
        "likes": stats.get("likeCount") or stats.get("heartCount") or 0,
        "comments": stats.get("commentCount") or 0,
        "username": str(item.get("username") or ""),
        "postId": item.get("postId"),
        "pageUrl": f"https://civitai.com/images/{item.get('id')}" if item.get("id") else "",
    }


async def images_api(request: web.Request) -> web.Response:
    try:
        config = _load_config()
        allow_nsfw = bool(config.get("allow_nsfw"))
        nsfw_param = str(request.query.get("nsfw") or "").lower()
        if nsfw_param in {"true", "false"}:
            allow_nsfw = nsfw_param == "true"
        params = {
            "limit": str(max(1, min(int(request.query.get("limit", "40")), 100))),
            "sort": str(request.query.get("sort") or "Most Reactions"),
            "period": str(request.query.get("period") or "AllTime"),
            "nsfw": "true" if allow_nsfw else "false",
            "withMeta": "true",
        }
        for key, param in (("username", "username"), ("modelId", "modelId"), ("postId", "postId"), ("cursor", "cursor"), ("page", "page")):
            value = str(request.query.get(key) or "").strip()
            if value:
                params[param] = value
        raw_level = str(request.query.get("browsingLevel") or "").strip()
        if raw_level:
            try:
                mask = int(raw_level)
            except ValueError:
                mask = 0
            if not allow_nsfw:
                mask &= 0b00011
            if mask:
                params["browsingLevel"] = str(mask)
        url = f"{API_ROOT}/images?{urllib.parse.urlencode(params)}"
        data = await asyncio.to_thread(_fetch_json, url, config)
        items = data.get("items") if isinstance(data.get("items"), list) else []
        return web.json_response({
            "success": True,
            "items": [_slim_image(item) for item in items if isinstance(item, dict)],
            "metadata": data.get("metadata") if isinstance(data.get("metadata"), dict) else {},
        })
    except urllib.error.HTTPError as exc:
        message = exc.read().decode("utf-8", "replace")[:600]
        return web.json_response({"success": False, "error": message or str(exc)}, status=exc.code)
    except Exception as exc:
        return web.json_response({"success": False, "error": str(exc)}, status=502)


_FAVORITES_LOCK = threading.RLock()


def _favorites_path() -> str:
    return os.path.join(_data_dir(), "gallery_favorites.json")


def _empty_favorites() -> dict[str, Any]:
    return {"folders": [], "items": [], "updated_at": 0}


def _slim_favorite_model(model: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(model, dict):
        return {}
    creator = model.get("creator") if isinstance(model.get("creator"), dict) else {}
    versions = []
    for version in (model.get("modelVersions") or [])[:6]:
        if not isinstance(version, dict):
            continue
        versions.append({
            "id": version.get("id"),
            "name": str(version.get("name") or ""),
            "baseModel": str(version.get("baseModel") or ""),
            "trainedWords": [str(word) for word in (version.get("trainedWords") or [])[:40]],
            "files": [
                {
                    "id": file.get("id"),
                    "name": str(file.get("name") or ""),
                    "sizeKB": file.get("sizeKB"),
                    "primary": bool(file.get("primary")),
                    "downloadUrl": str(file.get("downloadUrl") or ""),
                    "type": str(file.get("type") or ""),
                    "format": str(file.get("format") or ""),
                }
                for file in (version.get("files") or [])[:12]
                if isinstance(file, dict)
            ],
            "images": [
                {"url": str(image.get("url") or ""), "nsfwLevel": image.get("nsfwLevel")}
                for image in (version.get("images") or [])[:4]
                if isinstance(image, dict)
            ],
        })
    return {
        "id": model.get("id"),
        "name": str(model.get("name") or ""),
        "type": str(model.get("type") or ""),
        "nsfw": bool(model.get("nsfw")),
        "tags": [str(tag) for tag in (model.get("tags") or [])[:40]],
        "creator": {"username": str(creator.get("username") or "")},
        "stats": model.get("stats") if isinstance(model.get("stats"), dict) else {},
        "modelVersions": versions,
    }


def _normalize_favorite_item(item: dict[str, Any], folders: list[dict[str, Any]]) -> dict[str, Any] | None:
    if not isinstance(item, dict):
        return None
    asset_kind = "checkpoint" if str(item.get("asset_kind") or "").lower() in {"checkpoint", "checkpoints", "unet"} else "lora"
    source = "local" if str(item.get("source") or "").lower() == "local" else "remote"
    model = _slim_favorite_model(item.get("model") if isinstance(item.get("model"), dict) else {})
    local = item.get("local") if isinstance(item.get("local"), dict) else {}
    model_id = str(item.get("model_id") or model.get("id") or "")
    local_path = str(local.get("relative_path") or local.get("filename") or "")
    identity = model_id or local_path or str(item.get("name") or "").strip()
    if not identity:
        return None
    now = int(time.time())
    folder_id = str(item.get("folder_id") or "")
    if folder_id and folder_id not in {folder.get("id") for folder in folders}:
        folder_id = ""
    return {
        "key": f"{asset_kind}:{source}:{identity}",
        "asset_kind": asset_kind,
        "source": source,
        "folder_id": folder_id,
        "model_id": model_id,
        "version_id": str(item.get("version_id") or ""),
        "name": str(item.get("name") or "Untitled")[:220],
        "creator": str(item.get("creator") or "")[:120],
        "base_model": str(item.get("base_model") or "")[:120],
        "type": str(item.get("type") or asset_kind)[:40],
        "preview_url": str(item.get("preview_url") or "")[:1000],
        "civitai_url": str(item.get("civitai_url") or "")[:1000],
        "model": model,
        "local": local,
        "created_at": int(item.get("created_at") or now),
        "updated_at": now,
    }


def _normalize_favorites(raw: Any) -> dict[str, Any]:
    if not isinstance(raw, dict):
        raw = {}
    folders = []
    seen_folders = set()
    for folder in raw.get("folders") or []:
        if not isinstance(folder, dict):
            continue
        name = str(folder.get("name") or "").strip()[:80]
        folder_id = str(folder.get("id") or "")
        if not name or not folder_id or folder_id in seen_folders:
            continue
        seen_folders.add(folder_id)
        folders.append({"id": folder_id, "name": name, "created_at": int(folder.get("created_at") or time.time())})
    items = {}
    for item in raw.get("items") or []:
        normalized = _normalize_favorite_item(item, folders)
        if normalized:
            existing = items.get(normalized["key"])
            if existing:
                normalized["created_at"] = min(existing["created_at"], normalized["created_at"])
            items[normalized["key"]] = normalized
    return {
        "folders": sorted(folders, key=lambda folder: folder["name"].lower()),
        "items": sorted(items.values(), key=lambda item: (-item["updated_at"], item["name"].lower())),
        "updated_at": int(raw.get("updated_at") or 0),
    }


def _load_favorites() -> dict[str, Any]:
    with _FAVORITES_LOCK:
        try:
            with open(_favorites_path(), "r", encoding="utf-8") as handle:
                return _normalize_favorites(json.load(handle))
        except (OSError, ValueError):
            return _empty_favorites()


def _save_favorites(store: dict[str, Any]) -> None:
    with _FAVORITES_LOCK:
        store["updated_at"] = int(time.time())
        tmp = _favorites_path() + ".tmp"
        with open(tmp, "w", encoding="utf-8") as handle:
            json.dump(store, handle, ensure_ascii=False, indent=2)
        os.replace(tmp, _favorites_path())


async def favorites_api(request: web.Request) -> web.Response:
    if request.method == "GET":
        return web.json_response({"success": True, **_load_favorites()})
    try:
        body = await request.json()
        action = str(body.get("action") or "add")
        with _FAVORITES_LOCK:
            store = _load_favorites()
            if action == "add":
                normalized = _normalize_favorite_item(body.get("item") or {}, store["folders"])
                if not normalized:
                    raise ValueError("Favorite item is missing an identity")
                existing = {item["key"]: item for item in store["items"]}
                previous = existing.get(normalized["key"])
                if previous:
                    normalized["created_at"] = previous["created_at"]
                existing[normalized["key"]] = normalized
                store["items"] = list(existing.values())
            elif action == "remove":
                key = str(body.get("key") or "")
                store["items"] = [item for item in store["items"] if item["key"] != key]
            elif action == "move":
                key = str(body.get("key") or "")
                folder_id = str(body.get("folder_id") or "")
                if folder_id and folder_id not in {folder["id"] for folder in store["folders"]}:
                    raise ValueError("Favorite folder not found")
                for item in store["items"]:
                    if item["key"] == key:
                        item["folder_id"] = folder_id
                        item["updated_at"] = int(time.time())
                        break
            elif action == "folder_create":
                name = str(body.get("name") or "").strip()[:80]
                if not name:
                    raise ValueError("Folder name is required")
                if not any(folder["name"].lower() == name.lower() for folder in store["folders"]):
                    store["folders"].append({"id": uuid.uuid4().hex, "name": name, "created_at": int(time.time())})
            elif action == "folder_rename":
                folder_id = str(body.get("id") or "")
                name = str(body.get("name") or "").strip()[:80]
                if not name:
                    raise ValueError("Folder name is required")
                for folder in store["folders"]:
                    if folder["id"] == folder_id:
                        folder["name"] = name
                        break
            elif action == "folder_delete":
                folder_id = str(body.get("id") or "")
                store["folders"] = [folder for folder in store["folders"] if folder["id"] != folder_id]
                for item in store["items"]:
                    if item["folder_id"] == folder_id:
                        item["folder_id"] = ""
            else:
                raise ValueError(f"Unknown favorites action: {action}")
            store = _normalize_favorites(store)
            _save_favorites(store)
        return web.json_response({"success": True, **store})
    except Exception as exc:
        return web.json_response({"success": False, "error": str(exc)}, status=400)


async def downloads_api(request: web.Request) -> web.Response:
    _load_history()
    if request.method == "GET":
        with _jobs_lock:
            return web.json_response({"success": True, "items": list(_jobs.values())})
    try:
        body = await request.json()
        action = str(body.get("action") or "queue")
        if action == "cancel":
            job_id = str(body.get("id") or "")
            with _jobs_lock:
                job = _jobs.get(job_id)
                if not job or job.get("status") not in {"queued", "downloading"}:
                    raise ValueError("That download is not active")
                job["cancel_requested"] = True
            _write_history()
            return web.json_response({"success": True, "id": job_id})
        if action == "clear_finished":
            with _jobs_lock:
                finished = {"completed", "failed", "cancelled", "interrupted"}
                remove = [key for key, job in _jobs.items() if job.get("status") in finished]
                for key in remove:
                    _jobs.pop(key, None)
            _write_history()
            return web.json_response({"success": True, "removed": len(remove)})
        kind = str(body.get("kind") or "lora").lower()
        folder_kind = _folder_kind(kind)
        model = body.get("model") if isinstance(body.get("model"), dict) else {}
        version = body.get("version") if isinstance(body.get("version"), dict) else {}
        file_info = body.get("file") if isinstance(body.get("file"), dict) else {}
        version_id = str(version.get("id") or "")
        if not version_id:
            raise ValueError("Missing Civitai model version ID")
        root = _folder_for(folder_kind)
        subfolder = _safe_subfolder(body.get("subfolder"))
        name = _safe_name(file_info.get("name") or f"{model.get('name') or 'civitai'}-{version_id}")
        directory = os.path.abspath(os.path.join(root, subfolder))
        if os.path.commonpath([os.path.abspath(root), directory]) != os.path.abspath(root):
            raise ValueError("Download folder must remain inside the selected model root")
        target = os.path.join(directory, name)
        job_id = uuid.uuid4().hex
        job = {
            "id": job_id,
            "model_id": str(model.get("id") or ""),
            "model_name": str(model.get("name") or ""),
            "version_id": version_id,
            "version_name": str(version.get("name") or ""),
            "kind": folder_kind,
            "filename": name,
            "target_path": target,
            "download_url": str(file_info.get("downloadUrl") or ""),
            "relative_path": os.path.relpath(target, root).replace("\\", "/"),
            "status": "queued",
            "progress": 0,
            "total": int(float(file_info.get("sizeKB") or 0) * 1024),
            "created_at": time.time(),
            "cancel_requested": False,
        }
        with _jobs_lock:
            active = sum(1 for entry in _jobs.values() if entry.get("status") in {"queued", "downloading"})
            if active >= MAX_JOBS:
                raise ValueError(f"Download queue is full ({MAX_JOBS} active jobs)")
            _jobs[job_id] = job
            if len(_jobs) > 1000:
                finished = {"completed", "failed", "cancelled", "interrupted"}
                stale = [key for key, entry in _jobs.items() if entry.get("status") in finished]
                for key in stale[: len(_jobs) - 1000]:
                    _jobs.pop(key, None)
        _ensure_workers()
        _queue.put_nowait(job_id)
        _write_history()
        return web.json_response({
            "success": True,
            "id": job_id,
            "target_path": target,
            "relative_path": job["relative_path"],
        })
    except queue.Full:
        return web.json_response({"success": False, "error": "Download queue is full"}, status=429)
    except Exception as exc:
        return web.json_response({"success": False, "error": str(exc)}, status=400)


def register_gallery_routes() -> None:
    if PromptServer is None or getattr(PromptServer, "instance", None) is None:
        return
    routes = PromptServer.instance.routes
    routes.get("/illustrious/gallery/settings")(settings_api)
    routes.post("/illustrious/gallery/settings")(settings_api)
    routes.get("/illustrious/gallery/search")(search_api)
    routes.get("/illustrious/gallery/images")(images_api)
    routes.get("/illustrious/gallery/local")(local_api)
    routes.get("/illustrious/gallery/favorites")(favorites_api)
    routes.post("/illustrious/gallery/favorites")(favorites_api)
    routes.get("/illustrious/gallery/downloads")(downloads_api)
    routes.post("/illustrious/gallery/downloads")(downloads_api)
    _sync_download_roots()
