"""Independent Civitai search, local-library, settings, and download APIs."""
from __future__ import annotations

import asyncio
import hashlib
import io
import json
import os
import queue
import random
import re
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from typing import Any

import folder_paths
from aiohttp import web

from .metadata import find_preview_path, read_sidecar_info, resolve_model_path

try:
    from server import PromptServer
except Exception:  # pragma: no cover
    PromptServer = None

API_ROOT = "https://civitai.com/api/v1"  # read API stays civitai.com
# User preference: file downloads use the civitai.red mirror.
CIVITAI_RED_ROOT = "https://civitai.red"
CIVITAI_COM_ROOT = "https://civitai.com"
DOWNLOAD_ROOT = "https://civitai.red/api/download/models"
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


def _civitai_red(url: str) -> str:
    """User preference: direct opening + downloading on the civitai.red mirror."""
    text = str(url or "").strip()
    if not text:
        return text
    return re.sub(r"(?i)https?://(?:www\.)?civitai\.com", CIVITAI_RED_ROOT, text)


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


def _collect_preview_urls(model: dict[str, Any], version: dict[str, Any]) -> list[str]:
    """Ordered candidate preview image URLs (version images first, then model)."""
    urls: list[str] = []
    def add(image: Any) -> None:
        if not isinstance(image, dict):
            return
        if str(image.get("type") or "").lower() == "video":
            return
        for key in ("url", "thumbnail", "nsfwUrl", "cover"):
            value = image.get(key)
            if isinstance(value, dict):
                value = value.get("url")
            value = str(value or "").strip()
            if value.startswith("http") and value not in urls:
                urls.append(value)
                break
    for image in (version.get("images") if isinstance(version.get("images"), list) else []):
        add(image)
    for image in (model.get("images") if isinstance(model.get("images"), list) else []):
        add(image)
    for image in (model.get("modelVersions") if isinstance(model.get("modelVersions"), list) else []):
        if isinstance(image, dict):
            for sub in (image.get("images") if isinstance(image.get("images"), list) else []):
                add(sub)
    return urls[:8]


def _download_preview(target: str, urls: list[str], config: dict[str, Any]) -> str:
    """Pull a preview/thumbnail image next to the model (fork parity).

    Saves as <base>.preview.<ext> (found by find_preview_path). Returns the
    saved path or ''. Skips videos / tiny payloads; ignores failures.
    """
    key = str(config.get("civitai_api_key") or "").strip()
    base = os.path.splitext(target)[0]
    seen = set()
    for raw in urls or []:
        url = str(raw or "").strip()
        if not url.startswith("http") or url in seen:
            continue
        seen.add(url)
        # never fetch video as a still preview
        low = url.lower().split("?")[0]
        if low.endswith((".mp4", ".webm", ".mov", ".gif")):
            continue
        ext = os.path.splitext(urllib.parse.urlparse(url).path)[1].lower()
        if ext not in (".jpg", ".jpeg", ".png", ".webp"):
            ext = ".jpg"
        headers = {"User-Agent": "ComfyUI-Node-Gallery/1"}
        if key:
            headers["Authorization"] = f"Bearer {key}"
        try:
            request = urllib.request.Request(url, headers=headers)
            with _safe_opener.open(request, timeout=30) as response:
                data = response.read()
            if not data or len(data) < 256:
                continue
            # don't save a payload that isn't an image
            if data[:2] != b"\xff\xd8" and data[:4] != b"\x89PNG" and data[:4] != b"RIFF" and data[:4] not in (b"GIF8", b"GIF9"):
                # still try; many Civitai images are fine but header check is best-effort
                pass
            out_path = base + ".preview" + ext
            with open(out_path, "wb") as handle:
                handle.write(data)
            return out_path
        except Exception:
            continue
    return ""


def _write_civitai_sidecar(target: str, job: dict[str, Any]) -> None:
    meta = job.get("sidecar") if isinstance(job.get("sidecar"), dict) else {}
    if not meta or not (meta.get("modelId") or meta.get("modelVersionId")):
        return
    path = os.path.splitext(target)[0] + ".civitai.info"
    if os.path.exists(path):
        return
    version_id = str(meta.get("modelVersionId") or "")
    creator = str(meta.get("creator") or "")
    payload = {
        "modelId": meta.get("modelId") or "",
        "modelVersionId": version_id,
        "id": version_id or meta.get("modelId") or "",
        "name": meta.get("modelName") or "",
        "type": meta.get("modelType") or "",
        "creator": {"username": creator} if creator else {},
        "modelVersions": [
            {
                "id": version_id,
                "name": meta.get("versionName") or "",
                "baseModel": meta.get("baseModel") or "",
                "trainedWords": meta.get("trainedWords") or [],
            }
        ],
        "downloadedBy": "ComfyUI-Node-Gallery",
        "downloadedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as handle:
        json.dump(payload, handle, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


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
            url = _civitai_red(str(job.get("download_url") or "").strip()) or f"{DOWNLOAD_ROOT}/{urllib.parse.quote(str(job['version_id']))}"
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
                # Pull preview/thumbnail image(s) next to the model (fork parity).
                try:
                    saved_preview = _download_preview(target, job.get("preview_urls") or [], config)
                    if saved_preview:
                        job["preview_path"] = saved_preview
                except Exception as exc:
                    print(f"[Node Gallery] Could not download preview for {target}: {exc}")
                try:
                    _write_civitai_sidecar(target, job)
                except OSError as exc:
                    print(f"[Node Gallery] Could not write Civitai sidecar for {target}: {exc}")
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
                    job["error_kind"] = _classify_download_error(exc)
                    job["failed_at"] = time.time()
        finally:
            _write_history()
            _queue.task_done()


def _classify_download_error(exc: Exception) -> str:
    """Classify a download failure for actionable UI messaging (clean-room)."""
    text = str(exc).lower()
    code = getattr(exc, "code", None)
    if isinstance(exc, InterruptedError) or "cancel" in text:
        return "cancelled"
    if isinstance(exc, OSError) and not isinstance(exc, urllib.error.URLError):
        if getattr(exc, "errno", None) in (28,) or "no space" in text or "disk full" in text or "not enough space" in text:
            return "disk"
        return "disk"
    if code in (401, 403):
        if "early access" in text or "early_access" in text or "buzz" in text or "insufficient" in text:
            return "early_access"
        return "auth"
    if code == 404 or "not found" in text or "no such file" in text:
        return "not_found"
    if code == 429 or "too many requests" in text or "rate limit" in text or "rate_limit" in text:
        return "rate_limited"
    if isinstance(code, int) and code >= 500:
        return "civitai"
    if "early access" in text or "early_access" in text or "buzz" in text or "insufficient buzz" in text:
        return "early_access"
    if "401" in text or "403" in text or "unauthorized" in text or "forbidden" in text or "api key" in text or "api_key" in text or "invalid token" in text:
        return "auth"
    if "civitai" in text and ("5" in text or "server" in text or "unavailable" in text):
        return "civitai"
    if isinstance(exc, urllib.error.URLError) or "timed out" in text or "timeout" in text or "connection" in text or "network" in text or "name resolution" in text or "temporary failure" in text:
        return "network"
    return "unknown"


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


async def model_version_api(request: web.Request) -> web.Response:
    """Civitai model-version detail (feed resource links into Discover)."""
    version_id = str(request.query.get("id") or request.query.get("modelVersionId") or "").strip()
    if not version_id or not version_id.isdigit():
        return web.json_response({"success": False, "error": "Missing numeric model version id"}, status=400)
    try:
        config = _load_config()
        data = await asyncio.to_thread(_fetch_json, f"{API_ROOT}/model-versions/{urllib.parse.quote(version_id)}", config)
        model_id = str(data.get("modelId") or "")
        model = None
        if model_id.isdigit():
            try:
                model = await asyncio.to_thread(_fetch_json, f"{API_ROOT}/models/{urllib.parse.quote(model_id)}", config)
            except Exception:
                model = None
        return web.json_response({"success": True, "version": data, "modelId": model_id, "model": model})
    except urllib.error.HTTPError as exc:
        message = exc.read().decode("utf-8", "replace")[:600]
        return web.json_response({"success": False, "error": message or str(exc)}, status=exc.code)
    except Exception as exc:
        return web.json_response({"success": False, "error": str(exc)}, status=502)


async def photo_resource_api(request: web.Request) -> web.Response:
    """Resolve one Civitai model-version id for the Photos resource list.

    Clean-room parity: returns a slim resource {version_id, model_id,
    model_name, model_type, version_name, base_model, files} so photo
    resources show real names instead of raw numbers.
    """
    version_id = str(request.query.get("id") or request.query.get("version_id") or "").strip()
    if not version_id.isdigit():
        return web.json_response({"success": False, "error": "A numeric model-version id is required"}, status=400)
    try:
        config = _load_config()
        data = await asyncio.to_thread(_fetch_json, f"{API_ROOT}/model-versions/{urllib.parse.quote(version_id)}", config)
        if not data or data.get("error"):
            return web.json_response({"success": False, "error": str((data or {}).get("error") or "Model version not found")}, status=404)
        model = data.get("model") if isinstance(data.get("model"), dict) else {}
        preview_url = ""
        for image in (data.get("images") if isinstance(data.get("images"), list) else []):
            if not isinstance(image, dict) or str(image.get("type") or "").lower() == "video":
                continue
            preview_url = str(image.get("url") or image.get("thumbnail") or "").strip()
            if preview_url:
                break
        return web.json_response({
            "success": True,
            "resource": {
                "version_id": str(data.get("id") or version_id),
                "model_id": str(data.get("modelId") or model.get("id") or ""),
                "model_name": str(model.get("name") or ""),
                "model_type": str(model.get("type") or ""),
                "version_name": str(data.get("name") or ""),
                "base_model": str(data.get("baseModel") or ""),
                "preview_url": preview_url,
                "files": data.get("files") if isinstance(data.get("files"), list) else [],
            },
        })
    except urllib.error.HTTPError as exc:
        message = exc.read().decode("utf-8", "replace")[:600]
        return web.json_response({"success": False, "error": message or str(exc)}, status=exc.code)
    except Exception as exc:
        return web.json_response({"success": False, "error": str(exc)}, status=502)


async def post_resources_api(request: web.Request) -> web.Response:
    """Resolve resource version IDs from a Civitai post when photo metadata omits them."""
    post_id = str(request.query.get("post_id") or "").strip()
    if not post_id.isdigit():
        return web.json_response({"success": False, "error": "A numeric post id is required", "resources": []}, status=400)
    try:
        config = _load_config()
        data = await asyncio.to_thread(_fetch_json, f"{API_ROOT}/posts/{urllib.parse.quote(post_id)}", config)
        if not data or data.get("error"):
            return web.json_response({"success": False, "error": str((data or {}).get("error") or "Post not found"), "resources": []}, status=404)
        resources: list[dict[str, Any]] = []
        seen: set[str] = set()

        def add_version(version_id: Any, resource_type: Any = "", weight: Any = None) -> None:
            key = str(version_id or "").strip()
            if not key.isdigit() or key in seen:
                return
            seen.add(key)
            resources.append({"type": str(resource_type or ""), "modelVersionId": int(key), "weight": weight})

        add_version(data.get("modelVersionId"))
        images = data.get("images") if isinstance(data.get("images"), list) else []
        for image in images:
            if not isinstance(image, dict):
                continue
            for version_id in image.get("modelVersionIds") or []:
                add_version(version_id)
            meta = image.get("meta") if isinstance(image.get("meta"), dict) else {}
            nested = meta.get("meta") if isinstance(meta.get("meta"), dict) else {}
            for scope in (meta, nested):
                linked = scope.get("civitaiResources")
                if isinstance(linked, dict):
                    linked = [linked]
                if isinstance(linked, list):
                    for resource in linked:
                        if isinstance(resource, dict):
                            add_version(resource.get("modelVersionId"), resource.get("type"), resource.get("weight"))
        return web.json_response({"success": True, "resources": resources})
    except urllib.error.HTTPError as exc:
        message = exc.read().decode("utf-8", "replace")[:600]
        return web.json_response({"success": False, "error": message or str(exc), "resources": []}, status=exc.code)
    except Exception as exc:
        return web.json_response({"success": False, "error": str(exc), "resources": []}, status=502)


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
    for suffix in (".civitai.info", ".api_info.json", ".cm-info.json", ".json"):
        data = _read_json_file(base + suffix)
        if not data:
            continue
        model_id = str(data.get("modelId") or data.get("ModelId") or data.get("model_id") or "")
        version_id = str(
            data.get("modelVersionId")
            or data.get("ModelVersionId")
            or data.get("VersionId")
            or data.get("versionId")
            or data.get("version_id")
            or ""
        )
        versions = data.get("modelVersions") if isinstance(data.get("modelVersions"), list) else []
        if versions and isinstance(versions[0], dict):
            first = versions[0]
            version_id = version_id or str(first.get("id") or "")
            if not model_id and first.get("modelId"):
                model_id = str(first.get("modelId"))
        if suffix != ".json":
            if not model_id and not version_id and data.get("id"):
                model_id = str(data.get("id"))
            if not version_id and data.get("id") and str(data.get("id")) != model_id:
                version_id = str(data.get("id"))
        identity["model_id"] = model_id or identity["model_id"]
        identity["version_id"] = version_id or identity["version_id"]
        creator = data.get("creator")
        if isinstance(creator, dict):
            identity["creator"] = str(creator.get("username") or identity["creator"] or "")
        elif creator:
            identity["creator"] = str(creator)
        else:
            identity["creator"] = str(data.get("AuthorUsername") or identity["creator"] or "")
        if identity["model_id"] and identity["version_id"]:
            break
    return identity


async def local_api(request: web.Request) -> web.Response:
    kind = _folder_kind(request.query.get("kind") or "loras")
    try:
        names = folder_paths.get_filename_list(kind)
        # Dedupe: the gallery download dir may also be reachable through another
        # registered root (e.g. a junction folder), so the same physical file can
        # appear twice under two names. Prefer the entry that does NOT live inside
        # the gallery download dir (that name is what workflows/stacks reference).
        gallery_dirs = []
        try:
            for v in (_load_config().get("download_dirs") or {}).values():
                v = str(v or "").strip()
                if v:
                    gallery_dirs.append(os.path.normcase(os.path.abspath(os.path.expanduser(v))))
        except Exception:
            gallery_dirs = []

        def _in_gallery_dir(p: str) -> bool:
            if not p or not gallery_dirs:
                return False
            np = os.path.normcase(os.path.abspath(p))
            return any(np == g or np.startswith(g + os.sep) for g in gallery_dirs)

        merged: dict[str, tuple[int, dict[str, Any]]] = {}
        for name in names:
            path = resolve_model_path(kind, name)
            info = read_sidecar_info(path) if path else {}
            identity = _local_identity(path) if path else {"model_id": "", "version_id": "", "creator": ""}
            preview = find_preview_path(path) if path else None
            norm = str(name).replace("\\", "/")
            item = {
                "name": norm,
                "label": os.path.splitext(os.path.basename(norm))[0],
                "folder": os.path.dirname(norm),
                "kind": kind,
                "abs_path": os.path.abspath(path) if path else "",
                "size": os.path.getsize(path) if path and os.path.isfile(path) else 0,
                "base_model": info.get("base_model") or "",
                "tags": info.get("tags") or [],
                "trained_words": info.get("trained_words") or [],
                "activation_text": info.get("activation_text") or "",
                "model_name": info.get("model_name") or os.path.splitext(os.path.basename(norm))[0],
                "description": info.get("description") or "",
                "preview_url": f"/illustrious/preview?kind={kind}&name={urllib.parse.quote(norm)}" if preview else "",
                **identity,
            }
            abs_path = item.get("abs_path") or ""
            try:
                key = os.path.normcase(os.path.realpath(os.path.abspath(abs_path))) if abs_path else norm
            except Exception:
                key = norm
            rank = 1 if _in_gallery_dir(abs_path) else 0
            existing = merged.get(key)
            if existing is None or rank < existing[0]:
                merged[key] = (rank, item)
        return web.json_response({"success": True, "items": [entry for _, entry in merged.values()]})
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
        for key, param in (("username", "username"), ("modelId", "modelId"), ("postId", "postId"), ("cursor", "cursor"), ("page", "page"), ("types", "types")):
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
    kind_value = str(item.get("asset_kind") or "").lower()
    if kind_value == "asset":
        asset_kind = "asset"  # output-asset favorites (images/videos/3D)
    elif kind_value in {"checkpoint", "checkpoints", "unet"}:
        asset_kind = "checkpoint"
    else:
        asset_kind = "lora"
    source = "local" if str(item.get("source") or "").lower() == "local" else "remote"
    slim = _slim_favorite_model(item.get("model") if isinstance(item.get("model"), dict) else {})
    # Don't persist an empty skeleton ({id: None, modelVersions: []}) for
    # items that never had a model (e.g. local favorites): a truthy-but-empty
    # model shadows the real preview_url in card rendering.
    model = slim if (slim.get("id") or slim.get("modelVersions")) else {}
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
        if action == "cancel_all":
            cancelled = 0
            with _jobs_lock:
                for job in _jobs.values():
                    if job.get("status") in {"queued", "downloading"}:
                        job["cancel_requested"] = True
                        cancelled += 1
            _write_history()
            return web.json_response({"success": True, "cancelling": cancelled})
        if action == "retry":
            job_id = str(body.get("id") or "")
            with _jobs_lock:
                job = _jobs.get(job_id)
                if not job or job.get("status") not in {"failed", "cancelled", "interrupted"}:
                    raise ValueError("Only failed, cancelled, or interrupted downloads can be retried")
                target = str(job.get("target_path") or "")
                if not job.get("download_url") and not job.get("version_id"):
                    raise ValueError("Cannot retry without a download URL or version ID")
                job["status"] = "queued"
                job["cancel_requested"] = False
                job["error"] = ""
                job["error_kind"] = ""
                job["progress"] = 0
                job["total"] = 0
                job.pop("failed_at", None)
                job.pop("cancelled_at", None)
                job["retried_at"] = time.time()
                _queue.put(job_id)
            _write_history()
            return web.json_response({"success": True, "id": job_id})
        if action == "reveal":
            job_id = str(body.get("id") or "")
            with _jobs_lock:
                job = _jobs.get(job_id)
            if not job:
                raise ValueError("Unknown download")
            folder = os.path.dirname(str(job.get("target_path") or "")) or "."
            try:
                if sys.platform == "win32":
                    os.startfile(folder)  # type: ignore[attr-defined]
                elif sys.platform == "darwin":
                    subprocess.Popen(["open", folder])
                else:
                    subprocess.Popen(["xdg-open", folder])
            except Exception as exc:
                return web.json_response({"success": False, "error": str(exc)}, status=500)
            return web.json_response({"success": True, "folder": folder})
        kind = str(body.get("kind") or "lora").lower()
        folder_kind = _folder_kind(kind)
        model = body.get("model") if isinstance(body.get("model"), dict) else {}
        version = body.get("version") if isinstance(body.get("version"), dict) else {}
        file_info = body.get("file") if isinstance(body.get("file"), dict) else {}
        version_id = str(version.get("id") or "")
        if not version_id:
            raise ValueError("Missing Civitai model version ID")
        root = _folder_for(folder_kind)
        # Optional explicit download location (root folder); must be an existing
        # directory. Subfolder is still confined inside the chosen root.
        requested_root = str(body.get("target_root") or body.get("root") or "").strip()
        if requested_root:
            candidate = os.path.abspath(os.path.expanduser(requested_root))
            if os.path.isdir(candidate):
                root = candidate
                # register chosen root so downloaded models appear in Local and
                # can be deleted (delete checks registered model roots)
                try:
                    add_path = getattr(folder_paths, "add_model_folder_path", None)
                    if callable(add_path):
                        add_path(folder_kind, candidate, is_default=False)
                except Exception:
                    pass
        subfolder = _safe_subfolder(body.get("subfolder"))
        name = _safe_name(file_info.get("name") or f"{model.get('name') or 'civitai'}-{version_id}")
        directory = os.path.abspath(os.path.join(root, subfolder))
        if os.path.commonpath([os.path.abspath(root), directory]) != os.path.abspath(root):
            raise ValueError("Download folder must remain inside the selected model root")
        target = os.path.join(directory, name)
        job_id = uuid.uuid4().hex
        job_previews = _collect_preview_urls(model, version)
        job = {
            "id": job_id,
            "model_id": str(model.get("id") or ""),
            "model_name": str(model.get("name") or ""),
            "version_id": version_id,
            "version_name": str(version.get("name") or ""),
            "kind": folder_kind,
            "filename": name,
            "target_path": target,
            "download_url": _civitai_red(str(file_info.get("downloadUrl") or "")),
            "relative_path": os.path.relpath(target, root).replace("\\", "/"),
            "sidecar": {
                "modelId": str(model.get("id") or ""),
                "modelVersionId": version_id,
                "modelName": str(model.get("name") or ""),
                "modelType": str(model.get("type") or ""),
                "versionName": str(version.get("name") or ""),
                "baseModel": str(version.get("baseModel") or ""),
                "trainedWords": [str(word) for word in (version.get("trainedWords") or []) if str(word or "").strip()][:60],
                "creator": str((model.get("creator") or {}).get("username") or "") if isinstance(model.get("creator"), dict) else str(model.get("creator") or ""),
            },
            "preview_urls": job_previews,
            "preview_url": (job_previews or [""])[0],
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


async def mkdir_api(request: web.Request) -> web.Response:
    """Create a subfolder under a model root (safe; confined inside root)."""
    try:
        body = await request.json()
    except Exception:
        body = {}
    kind = _folder_kind(str(body.get("kind") or "loras"))
    root = _folder_for(kind)
    requested_root = str(body.get("target_root") or body.get("root") or "").strip()
    if requested_root:
        candidate = os.path.abspath(os.path.expanduser(requested_root))
        if os.path.isdir(candidate):
            root = candidate
    subfolder = _safe_subfolder(body.get("subfolder"))
    if not subfolder:
        return web.json_response({"success": False, "error": "Missing folder name"}, status=400)
    directory = os.path.abspath(os.path.join(root, subfolder))
    if os.path.commonpath([os.path.abspath(root), directory]) != os.path.abspath(root):
        return web.json_response({"success": False, "error": "Folder must remain inside the model root"}, status=400)
    try:
        os.makedirs(directory, exist_ok=True)
    except OSError as exc:
        return web.json_response({"success": False, "error": str(exc)}, status=500)
    try:
        folder_paths.get_filename_list(kind)
    except Exception:
        pass
    rel = os.path.relpath(directory, os.path.abspath(root)).replace("\\", "/")
    return web.json_response({"success": True, "path": directory, "relative_path": rel, "kind": kind, "root": os.path.abspath(root)})


# ---- Assets tab: browse past outputs (all media incl. GLB 3D) ---------------
ASSET_IMAGE_EXTS = (".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".avif", ".tif", ".tiff")
ASSET_VIDEO_EXTS = (".mp4", ".webm", ".mov", ".mkv", ".avi", ".m4v", ".mpg", ".mpeg", ".gif")
ASSET_3D_EXTS = (".glb", ".gltf", ".obj", ".fbx", ".stl", ".ply", ".usdz", ".usd", ".3mf", ".dae")
ASSET_ALL_EXTS = ASSET_IMAGE_EXTS + ASSET_VIDEO_EXTS + ASSET_3D_EXTS


def _asset_kind(path: str) -> str:
    ext = os.path.splitext(path)[1].lower()
    if ext in ASSET_3D_EXTS:
        return "3d"
    if ext in ASSET_VIDEO_EXTS:
        return "video"
    return "image"


def _assets_root() -> str:
    try:
        return os.path.abspath(folder_paths.get_output_directory())
    except Exception:
        return os.path.abspath(os.path.join(folder_paths.models_dir, "..", "output"))


def _asset_embedded_texts(path: str, _cache: dict[str, Any] | None = None) -> tuple[str, str]:
    """Best-effort (positive, negative) prompts from embedded ComfyUI metadata.

    The ComfyUI API-format `prompt` maps node ids to nodes; the sampler's
    `positive`/`negative` inputs point at the CLIPTextEncode nodes, so resolve
    those links instead of grabbing the first text field (which is often the
    negative prompt).

    `_cache` is a per-file scratch dict so prompt/negative/resources share a
    single sidecar read + PNG open instead of three.
    """
    cache = _cache if isinstance(_cache, dict) else {}
    # sidecar first (activation text is always a positive-style prompt)
    if "sidecar" not in cache:
        try:
            cache["sidecar"] = read_sidecar_info(path)
        except Exception:
            cache["sidecar"] = {}
    try:
        text = str((cache.get("sidecar") or {}).get("activation_text") or "").strip()
        if text:
            return text[:2000], ""
    except Exception:
        pass
    # embedded ComfyUI PNG prompt -> follow sampler positive/negative links
    if "raw_prompt" not in cache:
        try:
            from PIL import Image  # type: ignore
            with Image.open(path) as im:
                cache["raw_prompt"] = str((getattr(im, "info", {}) or {}).get("prompt") or "")
        except Exception:
            cache["raw_prompt"] = ""
    try:
        raw = str(cache.get("raw_prompt") or "")
        if raw:
            data = json.loads(raw)
            nodes = data if isinstance(data, dict) else {}

            # Links can chain (CLIPTextEncode -> PreviewAny -> StringConcatenate
            # -> Prompt Stacker outputs), so resolve recursively with a cap.
            def link_target(value: Any) -> str:
                if isinstance(value, (list, tuple)) and value and str(value[0]).strip():
                    return str(value[0])
                return ""

            def resolve_value(value: Any, seen: frozenset, depth: int) -> str:
                if isinstance(value, str):
                    return value.strip()[:4000]
                target = link_target(value)
                if target:
                    idx = value[1] if isinstance(value, (list, tuple)) and len(value) > 1 else 0
                    return resolve_node(target, idx, seen, depth + 1)
                return ""

            def stack_texts(stack_raw: Any, separator: str) -> str:
                try:
                    entries = json.loads(stack_raw) if isinstance(stack_raw, str) else stack_raw
                except (ValueError, TypeError):
                    return ""
                if not isinstance(entries, list):
                    return ""
                sep = "\n" if separator == "newline" else " " if separator == "space" else ", "
                return sep.join(str(e.get("text") or "").strip() for e in entries if isinstance(e, dict) and e.get("on", True) and not e.get("neg") and str(e.get("text") or "").strip())[:4000]

            def stack_neg_texts(stack_raw: Any, separator: str) -> str:
                try:
                    entries = json.loads(stack_raw) if isinstance(stack_raw, str) else stack_raw
                except (ValueError, TypeError):
                    return ""
                if not isinstance(entries, list):
                    return ""
                sep = "\n" if separator == "newline" else " " if separator == "space" else ", "
                return sep.join(str(e.get("text") or "").strip() for e in entries if isinstance(e, dict) and e.get("on", True) and e.get("neg") is True and str(e.get("text") or "").strip())[:4000]

            def resolve_node(node_id: Any, out_idx: Any, seen: frozenset, depth: int) -> str:
                if depth > 8 or (str(node_id), str(out_idx)) in seen:
                    return ""
                node = nodes.get(str(node_id)) if isinstance(nodes, dict) else None
                if not isinstance(node, dict):
                    return ""
                seen = seen | {(str(node_id), str(out_idx))}
                ct = str(node.get("class_type") or "").lower().replace("_", "")
                inputs = node.get("inputs") if isinstance(node.get("inputs"), dict) else {}
                if "cliptextencode" in ct:
                    for key in ("text", "prompt", "value", "string", "positive"):
                        if key in inputs:
                            return resolve_value(inputs.get(key), seen, depth)
                    return ""
                if "previewany" in ct:
                    return resolve_value(inputs.get("source"), seen, depth)
                if "stringconcatenate" in ct:
                    delim = str(inputs.get("delimiter") or "")
                    parts = [resolve_value(inputs.get("string_a"), seen, depth), resolve_value(inputs.get("string_b"), seen, depth)]
                    return delim.join([p for p in parts if p])[:4000]
                if "illustriouspromptstacker" in ct:
                    return stack_texts(inputs.get("stack"), str(inputs.get("separator") or "comma"))
                if "illustriouscombinedstacker" in ct:
                    try:
                        idx = int(out_idx)
                    except (ValueError, TypeError):
                        idx = -1
                    sep = str(inputs.get("prompt_separator") or "comma")
                    if idx == 4:
                        return stack_texts(inputs.get("prompt_stack"), sep)
                    if idx == 5:
                        return stack_neg_texts(inputs.get("prompt_stack"), sep)
                    return ""
                if "illustriousfullstacker" in ct:
                    try:
                        idx = int(out_idx)
                    except (ValueError, TypeError):
                        idx = -1
                    sep = str(inputs.get("prompt_separator") or "comma")
                    if idx == 5:
                        return stack_texts(inputs.get("prompt_stack"), sep)
                    if idx == 6:
                        return stack_neg_texts(inputs.get("prompt_stack"), sep)
                    return ""
                return ""

            for node in (nodes.values() if isinstance(nodes, dict) else []):
                if not isinstance(node, dict):
                    continue
                if "ksampler" not in str(node.get("class_type") or "").lower().replace("_", ""):
                    continue
                inputs = node.get("inputs") if isinstance(node.get("inputs"), dict) else {}
                positive = resolve_value(inputs.get("positive"), frozenset(), 0)
                negative = resolve_value(inputs.get("negative"), frozenset(), 0)
                if positive or negative:
                    return positive[:2000], negative[:2000]
            # fallback: first CLIPTextEncode-ish text field (old behavior)
            texts: list[str] = []
            _PROMPT_KEYS = ("text", "prompt", "value", "string", "positive")
            def _walk(o: Any) -> None:
                if isinstance(o, dict):
                    ct = str(o.get("class_type") or "").lower()
                    inputs = o.get("inputs") if isinstance(o.get("inputs"), dict) else {}
                    if "cliptextencode" in ct.replace("_", "") or "prompt" in ct:
                        for k in _PROMPT_KEYS:
                            v = inputs.get(k)
                            if isinstance(v, str) and v.strip():
                                texts.append(v.strip())
                    for v in o.values():
                        _walk(v)
                elif isinstance(o, list):
                    for v in o:
                        _walk(v)
            _walk(data)
            if texts:
                return texts[0][:2000], ""
    except Exception:
        pass
    return "", ""


def _asset_prompt(path: str, _cache: dict[str, Any] | None = None) -> str:
    """Best-effort embedded generation prompt for reuse + display."""
    return _asset_embedded_texts(path, _cache)[0]


def _asset_negative(path: str, _cache: dict[str, Any] | None = None) -> str:
    """Best-effort embedded negative prompt for display."""
    return _asset_embedded_texts(path, _cache)[1]


def _asset_resources(path: str, _cache: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    """Resources used for a generation (models/LoRAs/CLIP/VAE/etc.) from
    embedded ComfyUI PNG `prompt` / `workflow`, like the Discover tab shows."""
    resources: list[dict[str, Any]] = []
    ext = os.path.splitext(path)[1].lower()
    if ext not in ASSET_IMAGE_EXTS:
        return resources
    cache = _cache if isinstance(_cache, dict) else {}
    if "raw_prompt" not in cache or "raw_workflow" not in cache:
        try:
            from PIL import Image  # type: ignore
            with Image.open(path) as im:
                info = getattr(im, "info", {}) or {}
                cache.setdefault("raw_prompt", str(info.get("prompt") or ""))
                cache.setdefault("raw_workflow", str(info.get("workflow") or ""))
        except Exception:
            cache.setdefault("raw_prompt", "")
            cache.setdefault("raw_workflow", "")
    raw_prompt = str(cache.get("raw_prompt") or "")
    raw_workflow = str(cache.get("raw_workflow") or "")
    # also check sidecar / .txt
    if not raw_prompt:
        base = os.path.splitext(path)[0]
        for cand in (base + ".json", base + ".txt"):
            data = _read_json_file(cand) if cand.endswith(".json") else None
            if data:
                raw_prompt = json.dumps(data)
                break
    seq = [0]

    def _collect(nodes: Any) -> None:
        if not isinstance(nodes, dict):
            return
        for node in nodes.values():
            if not isinstance(node, dict):
                continue
            class_type = str(node.get("class_type") or node.get("type") or "")
            inputs = node.get("inputs") if isinstance(node.get("inputs"), dict) else {}
            ct = class_type.lower()
            # Illustrious stacker nodes keep LoRAs/prompts in JSON-string inputs.
            # (Full Stacker shares the Combined Stacker's input names.)
            if "combinedstacker" in ct.replace("_", "") or "promptstacker" in ct.replace("_", "") or "fullstacker" in ct.replace("_", ""):
                try:
                    loras = json.loads(inputs.get("lora_stack")) if isinstance(inputs.get("lora_stack"), str) else inputs.get("lora_stack") or []
                except (ValueError, TypeError):
                    loras = []
                for pos, entry in enumerate(loras if isinstance(loras, list) else []):
                    if not isinstance(entry, dict) or not entry.get("name"):
                        continue
                    lora = {"type": "lora", "name": str(entry["name"]), "modelVersionId": "", "modelId": "", "_stack_pos": pos}
                    try:
                        lora["weight"] = float(entry.get("strength_model", 1))
                    except (ValueError, TypeError):
                        pass
                    if str(entry.get("trigger") or "").strip():
                        lora["trigger"] = str(entry["trigger"])
                    if not any(r.get("name") == lora["name"] and r.get("type") == "lora" for r in resources):
                        resources.append(lora)
                def _parse_stack(value: Any) -> list:
                    if isinstance(value, str):
                        try:
                            value = json.loads(value)
                        except (ValueError, TypeError):
                            return []
                    return value if isinstance(value, list) else []
                try:
                    prompts = _parse_stack(inputs.get("prompt_stack", inputs.get("stack")))
                except (ValueError, TypeError):
                    prompts = []
                for pos, entry in enumerate(prompts if isinstance(prompts, list) else []):
                    if not isinstance(entry, dict) or not (entry.get("name") or entry.get("text")):
                        continue
                    prompt_entry = {"type": "prompt", "name": str(entry.get("name") or "prompt"), "text": str(entry.get("text") or ""), "modelVersionId": "", "modelId": "", "_stack_pos": pos}
                    if not any(r.get("name") == prompt_entry["name"] and r.get("type") == "prompt" and r.get("text") == prompt_entry["text"] for r in resources):
                        resources.append(prompt_entry)
                if "fullstacker" in ct.replace("_", ""):
                    ckpt = str(inputs.get("ckpt_name") or "").strip()
                    if ckpt and not any(r.get("type") == "checkpoint" and r.get("name") == ckpt for r in resources):
                        resources.append({"type": "checkpoint", "name": ckpt, "modelVersionId": "", "modelId": "", "_order": -1})
                continue
            kind = None
            name = None
            if "lora" in ct or "lycoris" in ct or "locon" in ct:
                kind = "lora"
                name = inputs.get("lora_name") or inputs.get("lora") or inputs.get("name")
            elif "checkpoint" in ct or "ckpt" in ct:
                kind = "checkpoint"
                name = inputs.get("ckpt_name") or inputs.get("checkpoint") or inputs.get("model_name")
            elif "unet" in ct or "diffusion" in ct:
                kind = "unet"
                name = inputs.get("unet_name") or inputs.get("model_name") or inputs.get("name")
            elif "cliploader" in ct.replace("_", "") or ct == "cliploader":
                kind = "clip"
                name = inputs.get("clip_name") or inputs.get("name")
            elif "vae" in ct:
                kind = "vae"
                name = inputs.get("vae_name") or inputs.get("name")
            if name:
                entry = {"type": kind or class_type or "model", "name": str(name), "modelVersionId": "", "modelId": "", "_order": seq[0]}
                seq[0] += 1
                for key, val in inputs.items():
                    if "strength" in key and isinstance(val, (int, float)):
                        entry["weight"] = val
                if not any(r.get("name") == entry["name"] and r.get("type") == entry["type"] for r in resources):
                    resources.append(entry)
    for raw in (raw_prompt, raw_workflow):
        if not raw:
            continue
        try:
            data = json.loads(raw)
        except (ValueError, TypeError):
            continue
        if isinstance(data, dict) and isinstance(data.get("nodes"), list):
            # UI workflow format
            mapped = {}
            for n in data["nodes"]:
                if isinstance(n, dict) and n.get("type"):
                    mapped[str(n.get("id") or len(mapped))] = {"class_type": n.get("type"), "inputs": {}}
            _collect(mapped)
        _collect(data)
    # Generation order: checkpoint/unet first, then LoRAs in stack order,
    # then clip/vae, then prompts in stack order, then anything else.
    def _type_rank(item: dict[str, Any]) -> int:
        t = str(item.get("type") or "").lower()
        if t in {"checkpoint", "unet"}:
            return 0
        if t == "lora":
            return 1
        if t in {"clip", "vae"}:
            return 2
        if t == "prompt":
            return 3
        return 4
    resources.sort(key=lambda item: (_type_rank(item), item.get("_stack_pos", item.get("_order", 0))))
    for item in resources:
        item.pop("_stack_pos", None)
        item.pop("_order", None)
    return resources[:24]


_THUMB_CACHE: dict[tuple[str, int, int, int], bytes] = {}
_THUMB_CACHE_LOCK = threading.Lock()
_THUMB_CACHE_MAX = 256


def _asset_thumb_bytes(path: str, width: int) -> bytes | None:
    """Small JPEG thumbnail for grid cards. Full-size outputs (often 10MB+)
    freeze the browser tab when dozens decode at once; the detail view keeps
    serving the original file."""
    try:
        stat = os.stat(path)
    except OSError:
        return None
    key = (os.path.abspath(path), int(stat.st_mtime), int(stat.st_size), int(width))
    with _THUMB_CACHE_LOCK:
        hit = _THUMB_CACHE.get(key)
        if hit is not None:
            return hit
    try:
        from PIL import Image  # type: ignore
        with Image.open(path) as im:
            frame = im.convert("RGB")
            frame.thumbnail((int(width), int(width)), Image.LANCZOS)
            buf = io.BytesIO()
            frame.save(buf, "JPEG", quality=80)
            data = buf.getvalue()
    except Exception:
        return None
    with _THUMB_CACHE_LOCK:
        while len(_THUMB_CACHE) >= _THUMB_CACHE_MAX:
            _THUMB_CACHE.pop(next(iter(_THUMB_CACHE)))
        _THUMB_CACHE[key] = data
    return data


def _slim_asset(root: str, path: str) -> dict[str, Any]:
    rel = os.path.relpath(path, root).replace("\\", "/")
    try:
        size = os.path.getsize(path)
    except OSError:
        size = 0
    try:
        mtime = os.path.getmtime(path)
    except OSError:
        mtime = 0
    return _slim_asset_enriched(root, rel, size, mtime, _asset_kind(path))


def _slim_asset_enriched(root: str, rel: str, size: int, mtime: float, kind: str) -> dict[str, Any]:
    """Light card payload. One shared per-file scratch dict means a single
    sidecar read + PNG open instead of three (prompt, negative, resources
    each did their own before)."""
    path = os.path.join(root, rel)
    cache: dict[str, Any] = {}
    return {
        "name": os.path.basename(rel.replace("\\", "/")),
        "relative_path": rel,
        "folder": os.path.dirname(rel).replace("\\", "/") if os.path.dirname(rel) else "",
        "kind": kind,
        "type": kind,
        "ext": os.path.splitext(rel)[1].lower(),
        "size": size,
        "mtime": mtime,
        "url": f"/illustrious/gallery/assets/file?path={urllib.parse.quote(rel)}",
        "download_url": f"/illustrious/gallery/assets/file?path={urllib.parse.quote(rel)}&download=1",
        "prompt": _asset_prompt(path, cache) if kind == "image" else "",
        "negative": _asset_negative(path, cache) if kind == "image" else "",
        "resources": _asset_resources(path, cache) if kind == "image" else [],
    }


_ASSETS_CACHE: dict[str, Any] = {"at": 0.0, "key": None, "data": None}
_ASSETS_CACHE_LOCK = threading.Lock()
_ASSETS_CACHE_TTL = 20.0


def _assets_cache_invalidate() -> None:
    with _ASSETS_CACHE_LOCK:
        _ASSETS_CACHE["at"] = 0.0
        _ASSETS_CACHE["key"] = None
        _ASSETS_CACHE["data"] = None


async def assets_api(request: web.Request) -> web.Response:
    root = _assets_root()
    kind = str(request.query.get("kind") or "").strip().lower()  # ""|image|video|3d
    folder = _safe_subfolder(request.query.get("folder") or "")
    query = str(request.query.get("query") or "").strip().lower()
    try:
        limit = max(1, min(int(request.query.get("limit", "500")), 2000))
    except ValueError:
        limit = 500
    base = os.path.abspath(os.path.join(root, folder))
    if not _path_inside(root, base) or not os.path.isdir(base):
        base = root
    now = time.time()
    bypass = bool(str(request.query.get("_") or "").strip())
    cache_key = (root, kind, folder, query, limit)
    if not bypass:
        with _ASSETS_CACHE_LOCK:
            cached = _ASSETS_CACHE["data"] if (_ASSETS_CACHE["key"] == cache_key and now - float(_ASSETS_CACHE.get("at") or 0) < _ASSETS_CACHE_TTL) else None
        if cached is not None:
            return web.json_response(cached)
    # Single walk (no PIL/sidecars here): collect light entries, filter, sort,
    # then enrich ONLY the returned page. Enriching all 4000+ files per
    # request is what made this endpoint time out.
    found: list[tuple[str, int, float, str]] = []
    folders = set()
    for dirpath, dirnames, filenames in os.walk(base):
        pruned = []
        for d in dirnames:
            if d.startswith(".") or d in {"node_modules", "__pycache__"}:
                continue
            # Don't treat source checkouts as outputs: skip folders that are
            # themselves the root of a git repo (e.g. a dev clone living
            # inside the output directory whose screenshots would otherwise
            # show up as assets).
            if os.path.isdir(os.path.join(dirpath, d, ".git")):
                continue
            pruned.append(d)
        dirnames[:] = pruned
        rel_dir = os.path.relpath(dirpath, root).replace("\\", "/")
        if rel_dir != ".":
            folders.add(rel_dir)
        for fname in filenames:
            if fname.startswith("."):
                continue
            ext = os.path.splitext(fname)[1].lower()
            if ext not in ASSET_ALL_EXTS:
                continue
            full = os.path.join(dirpath, fname)
            rel = os.path.relpath(full, root).replace("\\", "/")
            k = _asset_kind(full)
            if kind and kind != k:
                continue
            if query and query not in fname.lower() and query not in rel.lower():
                continue
            try:
                stat = os.stat(full)
                found.append((rel, int(stat.st_size), float(stat.st_mtime), k))
            except OSError:
                continue
    found.sort(key=lambda entry: entry[2], reverse=True)
    kinds = {"image": 0, "video": 0, "3d": 0}
    for _, _, _, k in found:
        if k in kinds:
            kinds[k] += 1
    items = [_slim_asset_enriched(root, rel, size, mtime, k) for rel, size, mtime, k in found[:limit]]
    payload = {
        "success": True,
        "root": root,
        "folder": folder,
        "items": items,
        "total": len(found),
        "folders": sorted(folders),
        "kinds": kinds,
    }
    with _ASSETS_CACHE_LOCK:
        _ASSETS_CACHE["at"] = now
        _ASSETS_CACHE["key"] = cache_key
        _ASSETS_CACHE["data"] = payload
    return web.json_response(payload)


async def asset_thumb_api(request: web.Request) -> web.Response:
    root = _assets_root()
    rel = str(request.query.get("path") or "").replace("\\", "/").lstrip("/")
    try:
        width = max(64, min(int(request.query.get("w") or "512"), 1024))
    except ValueError:
        width = 512
    target = os.path.abspath(os.path.join(root, rel))
    if not _path_inside(root, target) or not os.path.isfile(target):
        raise web.HTTPNotFound(text="Asset not found")
    data = await asyncio.to_thread(_asset_thumb_bytes, target, width)
    if not data:
        raise web.HTTPNotFound(text="No thumbnail available")
    return web.Response(body=data, content_type="image/jpeg", headers={"Cache-Control": "public, max-age=86400"})


async def assets_file_api(request: web.Request) -> web.Response:
    root = _assets_root()
    rel = str(request.query.get("path") or "").replace("\\", "/").lstrip("/")
    target = os.path.abspath(os.path.join(root, rel))
    if not _path_inside(root, target) or not os.path.isfile(target):
        raise web.HTTPNotFound(text="Asset not found")
    headers = {}
    if str(request.query.get("download") or "").lower() in {"1", "true"}:
        headers["Content-Disposition"] = f'attachment; filename="{os.path.basename(target)}"'
    ext = os.path.splitext(target)[1].lower()
    content_type = None
    if ext == ".glb":
        content_type = "model/gltf-binary"
    elif ext == ".gltf":
        content_type = "model/gltf+json"
    elif ext == ".usdz":
        content_type = "model/vnd.usdz+zip"
    elif ext in (".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".avif"):
        content_type = {"png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "webp": "image/webp", "gif": "image/gif", "bmp": "image/bmp", "avif": "image/avif"}.get(ext.lstrip("."), "application/octet-stream")
    return web.FileResponse(target, headers=headers)


async def assets_move_api(request: web.Request) -> web.Response:
    try:
        body = await request.json()
    except Exception:
        body = {}
    ok, error, data = _move_asset(
        str(body.get("name") or body.get("relative_path") or ""),
        str(body.get("dest_folder") or body.get("folder") or ""),
    )
    if not ok:
        return web.json_response({"success": False, "error": error}, status=400)
    _assets_cache_invalidate()
    return web.json_response({"success": True, **data})


async def assets_delete_api(request: web.Request) -> web.Response:
    try:
        body = await request.json()
    except Exception:
        body = {}
    ok, error, name = _delete_asset(str(body.get("name") or body.get("relative_path") or ""))
    if not ok:
        return web.json_response({"success": False, "error": error}, status=400)
    _assets_cache_invalidate()
    return web.json_response({"success": True, "removed": name})


async def assets_bulk_delete_api(request: web.Request) -> web.Response:
    try:
        body = await request.json()
    except Exception:
        body = {}
    names = body.get("names") if isinstance(body.get("names"), list) else []
    names = [str(n).replace("\\", "/").lstrip("/") for n in names if str(n or "").strip()]
    if not names:
        return web.json_response({"success": False, "error": "No asset names given"}, status=400)
    removed, failed = [], []
    for rel in names[:1000]:
        ok, error, name = _delete_asset(rel)
        if ok:
            removed.append(name or rel)
        else:
            failed.append({"name": rel, "error": error})
    if removed:
        _assets_cache_invalidate()
    return web.json_response({"success": True, "removed": removed, "failed": failed})


async def assets_bulk_move_api(request: web.Request) -> web.Response:
    try:
        body = await request.json()
    except Exception:
        body = {}
    names = body.get("names") if isinstance(body.get("names"), list) else []
    names = [str(n).replace("\\", "/").lstrip("/") for n in names if str(n or "").strip()]
    if not names:
        return web.json_response({"success": False, "error": "No asset names given"}, status=400)
    moved, failed = [], []
    for rel in names[:1000]:
        ok, error, data = _move_asset(rel, str(body.get("dest_folder") or body.get("folder") or ""))
        if ok:
            moved.append(data.get("relative_path") or rel)
        else:
            failed.append({"name": rel, "error": error})
    if moved:
        _assets_cache_invalidate()
    return web.json_response({"success": True, "moved": moved, "failed": failed})


def _path_inside(root: str, target: str) -> bool:
    try:
        root_norm = os.path.normcase(os.path.realpath(os.path.abspath(root)))
        target_norm = os.path.normcase(os.path.realpath(os.path.abspath(target)))
        return os.path.commonpath([root_norm, target_norm]) == root_norm
    except (ValueError, OSError):
        return False


_SIDECAR_SUFFIXES = (".civitai.info", ".api_info.json", ".cm-info.json", ".json", ".txt",
                     ".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp",
                     ".preview.jpg", ".preview.jpeg", ".preview.png", ".preview.webp",
                     ".preview.gif", ".preview.bmp")


def _delete_local_file(kind: str, name: str) -> tuple[bool, str, list[str]]:
    """Delete a model file + sidecars. Returns (ok, message, removed)."""
    try:
        path = resolve_model_path(kind, name)
    except Exception as exc:
        return False, str(exc), []
    if not path or not os.path.isfile(path):
        return False, "Model file not found", []
    try:
        roots = [os.path.normcase(os.path.realpath(os.path.abspath(p))) for p in folder_paths.get_folder_paths(kind)]
    except Exception:
        roots = []
    abspath = os.path.abspath(path)
    norm_target = os.path.normcase(os.path.realpath(abspath))
    inside = any(_path_inside(root, norm_target) for root in roots if os.path.exists(root))
    if roots and not inside:
        return False, "Refusing to delete outside a model folder", []
    base = os.path.splitext(abspath)[0]
    removed = []
    try:
        os.remove(abspath)
        removed.append(os.path.basename(abspath))
    except OSError as exc:
        return False, str(exc), removed
    for suffix in _SIDECAR_SUFFIXES:
        candidate = base + suffix
        try:
            if os.path.isfile(candidate):
                os.remove(candidate)
                removed.append(os.path.basename(candidate))
        except OSError:
            pass
    try:
        folder_paths.get_filename_list(kind)
    except Exception:
        pass
    return True, "", removed


def _move_local_file(kind: str, name: str, dest_folder: str = "", dest_root_req: str = "",
                     dest_kind: str = "", new_name: str = "") -> tuple[bool, str, dict[str, Any]]:
    """Move (+ optionally rename) a model file + sidecars. Returns (ok, error, data)."""
    try:
        src = resolve_model_path(kind, name)
    except Exception as exc:
        return False, str(exc), {}
    if not src or not os.path.isfile(src):
        return False, "Model file not found", {}
    src = os.path.abspath(src)
    try:
        known_roots = [os.path.normcase(os.path.realpath(os.path.abspath(p))) for p in folder_paths.get_folder_paths(kind)]
    except Exception:
        known_roots = []
    src_norm = os.path.normcase(os.path.realpath(src))
    src_root = next((r for r in known_roots if _path_inside(r, src_norm)), os.path.dirname(src))
    dest_kind = _folder_kind(dest_kind) if dest_kind else kind
    try:
        dest_known = [os.path.normcase(os.path.realpath(os.path.abspath(p))) for p in folder_paths.get_folder_paths(dest_kind)]
    except Exception:
        dest_known = []
    if dest_root_req:
        candidate = os.path.abspath(os.path.expanduser(dest_root_req.strip()))
        if not os.path.isdir(candidate):
            return False, "Destination root is not a directory", {}
        dest_root = candidate
    else:
        # Default: stay where the file already is (same kind), or the dest
        # kind's default root when moving across kinds.
        dest_root = _folder_for(dest_kind) if dest_kind != kind else src_root
    dest_root_norm = os.path.normcase(os.path.realpath(os.path.abspath(dest_root)))
    dest_folder = _safe_subfolder(dest_folder)
    dest_dir = os.path.abspath(os.path.join(dest_root, dest_folder))
    if not _path_inside(os.path.abspath(dest_root), dest_dir):
        return False, "Destination must remain inside the model root", {}
    if dest_known and not any(_path_inside(r, os.path.normcase(os.path.realpath(dest_dir))) for r in dest_known + [dest_root_norm]):
        return False, "Destination is outside registered model folders", {}
    try:
        os.makedirs(dest_dir, exist_ok=True)
    except OSError as exc:
        return False, str(exc), {}
    filename = os.path.basename(src)
    if new_name:
        cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", str(new_name).strip()).strip(" .")
        if not cleaned:
            return False, "Invalid file name", {}
        src_ext = os.path.splitext(filename)[1].lower()
        root_part, ext = os.path.splitext(cleaned)
        if ext.lower() != src_ext:
            cleaned = (root_part or os.path.splitext(filename)[0]) + src_ext
        filename = cleaned[:180]
    dst = os.path.join(dest_dir, filename)
    if os.path.normcase(os.path.realpath(dst)) == src_norm and not new_name:
        return True, "Already in that folder", {"moved": [], "kind": dest_kind, "name": name, "relative_path": name}
    if os.path.exists(dst):
        return False, "A file with that name already exists in the destination", {}
    base = os.path.splitext(src)[0]
    moved = []
    import shutil
    try:
        shutil.move(src, dst)
        moved.append(os.path.basename(src))
    except OSError as exc:
        return False, str(exc), {}
    dst_base = os.path.splitext(dst)[0]
    for suffix in _SIDECAR_SUFFIXES:
        candidate = base + suffix
        if not os.path.isfile(candidate):
            continue
        try:
            shutil.move(candidate, dst_base + suffix)
            moved.append(os.path.basename(candidate))
        except OSError:
            pass
    stem = os.path.splitext(os.path.basename(src))[0]
    parent = os.path.dirname(base)
    for i in range(0, 8):
        for ext in (".jpg", ".jpeg", ".png", ".webp"):
            candidate = os.path.join(parent, f"{stem}_{i}{ext}")
            if os.path.isfile(candidate):
                try:
                    shutil.move(candidate, os.path.join(dest_dir, os.path.basename(candidate)))
                    moved.append(os.path.basename(candidate))
                except OSError:
                    pass
    try:
        add_path = getattr(folder_paths, "add_model_folder_path", None)
        if callable(add_path) and dest_root_norm not in (known_roots + dest_known):
            add_path(dest_kind, os.path.abspath(dest_root), is_default=False)
    except Exception:
        pass
    for refresh_kind in {kind, dest_kind}:
        try:
            folder_paths.get_filename_list(refresh_kind)
        except Exception:
            pass
    try:
        new_name_rel = os.path.relpath(dst, os.path.abspath(dest_root)).replace("\\", "/")
    except Exception:
        new_name_rel = os.path.basename(dst)
    return True, "", {"moved": moved, "kind": dest_kind, "name": new_name_rel,
                      "dest_dir": dest_dir, "dest_folder": dest_folder, "relative_path": new_name_rel}


def _delete_asset(rel: str) -> tuple[bool, str, str]:
    root = _assets_root()
    rel = str(rel or "").replace("\\", "/").lstrip("/")
    target = os.path.abspath(os.path.join(root, rel))
    if not _path_inside(root, target) or not os.path.isfile(target):
        return False, "Asset not found", ""
    try:
        os.remove(target)
    except OSError as exc:
        return False, str(exc), ""
    return True, "", os.path.basename(target)


def _move_asset(rel: str, dest_folder: str) -> tuple[bool, str, dict[str, str]]:
    import shutil
    root = _assets_root()
    rel = str(rel or "").replace("\\", "/").lstrip("/")
    src = os.path.abspath(os.path.join(root, rel))
    if not _path_inside(root, src) or not os.path.isfile(src):
        return False, "Asset not found", {}
    dest_folder = _safe_subfolder(dest_folder)
    dest_dir = os.path.abspath(os.path.join(root, dest_folder))
    if not _path_inside(root, dest_dir):
        return False, "Destination outside output folder", {}
    try:
        os.makedirs(dest_dir, exist_ok=True)
    except OSError as exc:
        return False, str(exc), {}
    dst = os.path.join(dest_dir, os.path.basename(src))
    if os.path.abspath(dst) == src:
        return True, "Already in that folder", {"relative_path": rel}
    if os.path.exists(dst):
        return False, "A file with that name already exists in the destination", {}
    try:
        shutil.move(src, dst)
    except OSError as exc:
        return False, str(exc), {}
    return True, "", {"relative_path": os.path.relpath(dst, root).replace("\\", "/"), "dest_folder": dest_folder}


async def local_move_api(request: web.Request) -> web.Response:
    """Move (+ optionally rename) a local model file (+ sidecars/previews)."""
    try:
        body = await request.json()
    except Exception:
        body = {}
    kind = _folder_kind(str(body.get("kind") or request.query.get("kind") or "loras"))
    name = str(body.get("name") or request.query.get("name") or "")
    if not name:
        return web.json_response({"success": False, "error": "Missing model name"}, status=400)
    ok, error, data = _move_local_file(
        kind, name,
        dest_folder=str(body.get("dest_folder") or body.get("subfolder") or body.get("folder") or ""),
        dest_root_req=str(body.get("dest_root") or body.get("target_root") or body.get("root") or ""),
        dest_kind=str(body.get("dest_kind") or body.get("dest_type") or ""),
        new_name=str(body.get("new_name") or body.get("filename") or ""),
    )
    if not ok:
        return web.json_response({"success": False, "error": error}, status=400)
    return web.json_response({"success": True, **data})


async def local_bulk_delete_api(request: web.Request) -> web.Response:
    """Delete many local model files (+ sidecars) in one call."""
    try:
        body = await request.json()
    except Exception:
        body = {}
    kind = _folder_kind(str(body.get("kind") or "loras"))
    names = body.get("names") if isinstance(body.get("names"), list) else []
    names = [str(n) for n in names if str(n or "").strip()]
    if not names:
        return web.json_response({"success": False, "error": "No model names given"}, status=400)
    removed, failed = [], []
    for name in names[:500]:
        ok, error, files = _delete_local_file(kind, name)
        if ok:
            removed.extend(files or [name])
        else:
            failed.append({"name": name, "error": error})
    return web.json_response({"success": True, "removed": removed, "failed": failed, "kind": kind})


async def local_bulk_move_api(request: web.Request) -> web.Response:
    """Move many local model files (+ sidecars) in one call."""
    try:
        body = await request.json()
    except Exception:
        body = {}
    kind = _folder_kind(str(body.get("kind") or "loras"))
    names = body.get("names") if isinstance(body.get("names"), list) else []
    names = [str(n) for n in names if str(n or "").strip()]
    if not names:
        return web.json_response({"success": False, "error": "No model names given"}, status=400)
    moved, failed = [], []
    for name in names[:500]:
        ok, error, data = _move_local_file(
            kind, name,
            dest_folder=str(body.get("dest_folder") or body.get("subfolder") or body.get("folder") or ""),
            dest_root_req=str(body.get("dest_root") or body.get("target_root") or body.get("root") or ""),
            dest_kind=str(body.get("dest_kind") or body.get("dest_type") or ""),
            new_name="" if len(names) > 1 else str(body.get("new_name") or body.get("filename") or ""),
        )
        if ok:
            moved.append(data.get("relative_path") or name)
        else:
            failed.append({"name": name, "error": error})
    return web.json_response({"success": True, "moved": moved, "failed": failed, "kind": kind})


async def local_delete_api(request: web.Request) -> web.Response:
    """Delete a local model file (and its sidecars) after safety checks."""
    try:
        body = await request.json()
    except Exception:
        body = {}
    kind = _folder_kind(str(body.get("kind") or request.query.get("kind") or "loras"))
    name = str(body.get("name") or request.query.get("name") or "")
    if not name:
        return web.json_response({"success": False, "error": "Missing model name"}, status=400)
    ok, error, removed = _delete_local_file(kind, name)
    if not ok:
        return web.json_response({"success": False, "error": error}, status=400)
    return web.json_response({"success": True, "removed": removed, "kind": kind, "name": name})


def _sha256_file(path: str) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(8 * 1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest().upper()


async def local_match_api(request: web.Request) -> web.Response:
    """Identify a local model on Civitai by hashing the file (fork parity).

    Uses Civitai's model-versions/by-hash endpoint. Returns slim model +
    version info without writing anything.
    """
    try:
        body = await request.json()
    except Exception:
        body = {}
    kind = _folder_kind(str(body.get("kind") or request.query.get("kind") or "loras"))
    name = str(body.get("name") or request.query.get("name") or "")
    if not name:
        return web.json_response({"success": False, "error": "Missing model name"}, status=400)
    try:
        path = resolve_model_path(kind, name)
    except Exception as exc:
        return web.json_response({"success": False, "error": str(exc)}, status=400)
    if not path or not os.path.isfile(path):
        return web.json_response({"success": False, "error": "Model file not found"}, status=404)
    try:
        config = _load_config()
        file_hash = await asyncio.to_thread(_sha256_file, path)
        data = await asyncio.to_thread(_fetch_json, f"{API_ROOT}/model-versions/by-hash/{file_hash}", config)
        if not data or data.get("error") or not data.get("id"):
            return web.json_response({"success": False, "error": str((data or {}).get("error") or "No Civitai match for this file hash")}, status=404)
        model = data.get("model") if isinstance(data.get("model"), dict) else {}
        creator = model.get("creator") if isinstance(model.get("creator"), dict) else {}
        return web.json_response({
            "success": True,
            "hash": file_hash,
            "model": {
                "id": str(data.get("modelId") or model.get("id") or ""),
                "name": str(model.get("name") or ""),
                "type": str(model.get("type") or ""),
                "creator": str(creator.get("username") or ""),
            },
            "version": {
                "id": str(data.get("id") or ""),
                "name": str(data.get("name") or ""),
                "baseModel": str(data.get("baseModel") or ""),
                "trainedWords": [str(w) for w in (data.get("trainedWords") or []) if str(w or "").strip()][:60],
            },
        })
    except urllib.error.HTTPError as exc:
        try:
            message = exc.read().decode("utf-8", "replace")[:600]
        except Exception:
            message = str(exc)
        return web.json_response({"success": False, "error": message or str(exc)}, status=exc.code if isinstance(exc.code, int) else 502)
    except Exception as exc:
        return web.json_response({"success": False, "error": str(exc)}, status=500)


async def local_match_save_api(request: web.Request) -> web.Response:
    """Write a .civitai.info sidecar from a hash-match result (fork parity)."""
    try:
        body = await request.json()
    except Exception:
        body = {}
    kind = _folder_kind(str(body.get("kind") or "loras"))
    name = str(body.get("name") or "")
    model = body.get("model") if isinstance(body.get("model"), dict) else {}
    version = body.get("version") if isinstance(body.get("version"), dict) else {}
    if not name:
        return web.json_response({"success": False, "error": "Missing model name"}, status=400)
    if not str(model.get("id") or "") or not str(version.get("id") or ""):
        return web.json_response({"success": False, "error": "Missing matched model/version ids"}, status=400)
    try:
        path = resolve_model_path(kind, name)
    except Exception as exc:
        return web.json_response({"success": False, "error": str(exc)}, status=400)
    if not path or not os.path.isfile(path):
        return web.json_response({"success": False, "error": "Model file not found"}, status=404)
    payload = {
        "modelId": str(model.get("id") or ""),
        "modelVersionId": str(version.get("id") or ""),
        "id": str(version.get("id") or ""),
        "name": str(model.get("name") or os.path.basename(name)),
        "type": str(model.get("type") or ""),
        "creator": {"username": str(model.get("creator") or "")} if model.get("creator") else {},
        "modelVersions": [{
            "id": str(version.get("id") or ""),
            "name": str(version.get("name") or ""),
            "baseModel": str(version.get("baseModel") or ""),
            "trainedWords": [str(w) for w in (version.get("trainedWords") or []) if str(w or "").strip()][:60],
        }],
        "downloadedBy": "ComfyUI-Node-Gallery",
        "matchedBy": "hash",
        "matchedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }
    sidecar = os.path.splitext(path)[0] + ".civitai.info"
    try:
        tmp = sidecar + ".tmp"
        with open(tmp, "w", encoding="utf-8") as handle:
            json.dump(payload, handle, ensure_ascii=False, indent=2)
        os.replace(tmp, sidecar)
    except OSError as exc:
        return web.json_response({"success": False, "error": str(exc)}, status=500)
    return web.json_response({"success": True, "sidecar": os.path.basename(sidecar), "kind": kind, "name": name,
                              "model_id": payload["modelId"], "version_id": payload["modelVersionId"]})


_preview_lock = threading.Lock()
_preview_running = False


def _preview_sampler_names() -> list[str]:
    try:
        import comfy.samplers  # type: ignore
        names = list(getattr(comfy.samplers, "SAMPLER_NAMES", []) or [])
        if names:
            return [str(n) for n in names]
    except Exception:
        pass
    return ["euler", "euler_ancestral", "heun", "dpm_2", "dpm_2_ancestral", "lms", "dpm_fast",
            "dpm_adaptive", "dpmpp_2s_ancestral", "dpmpp_2m", "dpmpp_2m_sde", "dpmpp_3m_sde",
            "ddpm", "lcm", "ddim", "uni_pc", "uni_pc_bh2"]


def _preview_scheduler_names() -> list[str]:
    try:
        import comfy.samplers  # type: ignore
        names = list(getattr(comfy.samplers, "SCHEDULER_NAMES", []) or [])
        if names:
            return [str(n) for n in names]
    except Exception:
        pass
    return ["normal", "karras", "exponential", "sgm_uniform", "simple", "ddim_uniform"]


async def preview_generate_api(request: web.Request) -> web.Response:
    """Render a preview image for a local model with ComfyUI itself (fork parity).

    Builds a minimal txt2img graph (checkpoint [+ LoRA], prompt, sampler) and
    runs it through the local queue, then saves the first output next to the
    model as <name>.preview.png so the library picks it up.
    """
    global _preview_running
    try:
        body = await request.json()
    except Exception:
        body = {}
    kind = _folder_kind(str(body.get("kind") or "loras"))
    name = str(body.get("name") or "")
    if kind not in ("loras", "checkpoints"):
        return web.json_response({"success": False, "error": "Preview generation supports LoRA and checkpoint files"}, status=400)
    try:
        path = resolve_model_path(kind, name)
    except Exception as exc:
        return web.json_response({"success": False, "error": str(exc)}, status=400)
    if not path or not os.path.isfile(path):
        return web.json_response({"success": False, "error": "Model file not found"}, status=404)
    with _preview_lock:
        if _preview_running:
            return web.json_response({"success": False, "error": "A preview render is already running"}, status=409)
        _preview_running = True
    try:
        checkpoint = str(body.get("checkpoint") or "").strip()
        if not checkpoint:
            return web.json_response({"success": False, "error": "Pick a checkpoint to render with"}, status=400)
        try:
            ckpt_names = folder_paths.get_filename_list("checkpoints")
        except Exception:
            ckpt_names = []
        if checkpoint not in (ckpt_names or []):
            return web.json_response({"success": False, "error": "Checkpoint not found in the local library"}, status=400)
        strength_model = max(-10.0, min(10.0, float(body.get("strength_model", 1))))
        strength_clip = max(-10.0, min(10.0, float(body.get("strength_clip", 1))))
        info = read_sidecar_info(path)
        default_prompt = str(info.get("activation_text") or ", ".join(info.get("trained_words") or []) or "").strip()
        if not default_prompt:
            default_prompt = "masterpiece, best quality, 1girl"
        prompt_text = str(body.get("prompt") or default_prompt).strip() or default_prompt
        neg_text = str(body.get("negative") or "lowres, bad anatomy, bad hands, text, error, missing fingers, extra digit, fewer digits, cropped, worst quality, low quality").strip()
        def clamp_int(value: Any, low: int, high: int, fallback: int) -> int:
            try:
                number = int(float(value))
            except (TypeError, ValueError):
                return fallback
            return max(low, min(high, number))
        width = clamp_int(body.get("width"), 64, 2048, 832)
        height = clamp_int(body.get("height"), 64, 2048, 1216)
        width -= width % 8
        height -= height % 8
        steps = clamp_int(body.get("steps"), 1, 150, 24)
        try:
            cfg = max(0.0, min(50.0, float(body.get("cfg", 5.0))))
        except (TypeError, ValueError):
            cfg = 5.0
        seed_raw = body.get("seed", "random")
        if isinstance(seed_raw, str) and seed_raw.strip().lower() in {"", "random", "auto", "-1"}:
            seed = random.randint(0, 2 ** 32 - 1)
        else:
            try:
                seed = max(0, min(2 ** 32 - 1, int(seed_raw)))
            except (TypeError, ValueError):
                seed = random.randint(0, 2 ** 32 - 1)
        sampler = str(body.get("sampler") or "euler_ancestral")
        scheduler = str(body.get("scheduler") or "normal")
        if sampler not in _preview_sampler_names():
            return web.json_response({"success": False, "error": f"Unknown sampler: {sampler}"}, status=400)
        if scheduler not in _preview_scheduler_names():
            return web.json_response({"success": False, "error": f"Unknown scheduler: {scheduler}"}, status=400)
        prompt_id = uuid.uuid4().hex
        if kind == "loras":
            prompt = {
                "1": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": checkpoint}},
                "2": {"class_type": "LoraLoader", "inputs": {"model": ["1", 0], "clip": ["1", 1], "lora_name": os.path.basename(path), "strength_model": strength_model, "strength_clip": strength_clip}},
                "3": {"class_type": "CLIPTextEncode", "inputs": {"text": prompt_text, "clip": ["2", 1]}},
                "4": {"class_type": "CLIPTextEncode", "inputs": {"text": neg_text, "clip": ["2", 1]}},
                "5": {"class_type": "EmptyLatentImage", "inputs": {"width": width, "height": height, "batch_size": 1}},
                "6": {"class_type": "KSampler", "inputs": {"model": ["2", 0], "positive": ["3", 0], "negative": ["4", 0], "latent_image": ["5", 0], "seed": seed, "steps": steps, "cfg": cfg, "sampler_name": sampler, "scheduler": scheduler, "denoise": 1.0}},
                "7": {"class_type": "VAEDecode", "inputs": {"samples": ["6", 0], "vae": ["1", 2]}},
                "8": {"class_type": "SaveImage", "inputs": {"images": ["7", 0], "filename_prefix": f"ng_preview_{prompt_id[:8]}"}},
            }
        else:
            prompt = {
                "1": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": os.path.basename(path)}},
                "3": {"class_type": "CLIPTextEncode", "inputs": {"text": prompt_text, "clip": ["1", 1]}},
                "4": {"class_type": "CLIPTextEncode", "inputs": {"text": neg_text, "clip": ["1", 1]}},
                "5": {"class_type": "EmptyLatentImage", "inputs": {"width": width, "height": height, "batch_size": 1}},
                "6": {"class_type": "KSampler", "inputs": {"model": ["1", 0], "positive": ["3", 0], "negative": ["4", 0], "latent_image": ["5", 0], "seed": seed, "steps": steps, "cfg": cfg, "sampler_name": sampler, "scheduler": scheduler, "denoise": 1.0}},
                "7": {"class_type": "VAEDecode", "inputs": {"samples": ["6", 0], "vae": ["1", 2]}},
                "8": {"class_type": "SaveImage", "inputs": {"images": ["7", 0], "filename_prefix": f"ng_preview_{prompt_id[:8]}"}},
            }
        import execution  # type: ignore
        from server import PromptServer  # type: ignore
        valid = await asyncio.to_thread(execution.validate_prompt, prompt_id, prompt, None)
        if not valid[0]:
            return web.json_response({"success": False, "error": valid[1], "node_errors": valid[3] if len(valid) > 3 else {}}, status=400)
        outputs_to_execute = valid[2] if len(valid) > 2 else None
        server = PromptServer.instance
        number = getattr(server, "number", 0) + (int(time.time() * 1000) % 100000)
        extra = {"client_id": f"node-gallery-preview-{prompt_id[:8]}", "create_time": int(time.time() * 1000)}
        server.prompt_queue.put((number, prompt_id, prompt, extra, outputs_to_execute, {}))
        deadline = time.time() + 600
        images: list[dict[str, Any]] = []
        while time.time() < deadline:
            await asyncio.sleep(3)
            try:
                history = server.prompt_queue.get_history(prompt_id=prompt_id) or {}
            except Exception:
                history = {}
            entry = history.get(prompt_id) if isinstance(history, dict) else None
            outputs = (entry or {}).get("outputs") if isinstance(entry, dict) else None
            if isinstance(outputs, dict):
                for node_out in outputs.values():
                    if isinstance(node_out, dict) and isinstance(node_out.get("images"), list) and node_out["images"]:
                        images = [i for i in node_out["images"] if isinstance(i, dict)]
                        break
            if images:
                break
        if not images:
            return web.json_response({"success": False, "error": "Render timed out after 10 minutes (the job may still be queued)"}, status=504)
        first = images[0]
        src_file = None
        for base_dir in (folder_paths.get_output_directory(), folder_paths.get_temp_directory()):
            try:
                candidate = os.path.join(base_dir, str(first.get("subfolder") or ""), str(first.get("filename") or ""))
                if os.path.isfile(candidate):
                    src_file = candidate
                    break
            except Exception:
                continue
        if not src_file:
            return web.json_response({"success": False, "error": "Render finished but the output file was not found"}, status=500)
        preview_path = os.path.splitext(path)[0] + ".preview.png"
        try:
            import shutil as _shutil
            _shutil.copyfile(src_file, preview_path)
        except OSError as exc:
            return web.json_response({"success": False, "error": str(exc)}, status=500)
        try:
            folder_paths.get_filename_list(kind)
        except Exception:
            pass
        return web.json_response({"success": True, "preview": os.path.basename(preview_path),
                                  "preview_url": f"/illustrious/preview?kind={urllib.parse.quote(kind)}&name={urllib.parse.quote(name)}"})
    except Exception as exc:
        return web.json_response({"success": False, "error": str(exc)}, status=500)
    finally:
        with _preview_lock:
            _preview_running = False


def register_gallery_routes() -> None:
    if PromptServer is None or getattr(PromptServer, "instance", None) is None:
        return
    routes = PromptServer.instance.routes
    routes.get("/illustrious/gallery/settings")(settings_api)
    routes.post("/illustrious/gallery/settings")(settings_api)
    routes.get("/illustrious/gallery/search")(search_api)
    routes.get("/illustrious/gallery/model-version")(model_version_api)
    routes.get("/illustrious/gallery/photo-resource")(photo_resource_api)
    routes.get("/illustrious/gallery/post-resources")(post_resources_api)
    routes.get("/illustrious/gallery/images")(images_api)
    routes.get("/illustrious/gallery/local")(local_api)
    routes.post("/illustrious/gallery/local/delete")(local_delete_api)
    routes.post("/illustrious/gallery/local/move")(local_move_api)
    routes.post("/illustrious/gallery/local/bulk-delete")(local_bulk_delete_api)
    routes.post("/illustrious/gallery/local/bulk-move")(local_bulk_move_api)
    routes.post("/illustrious/gallery/local/match")(local_match_api)
    routes.post("/illustrious/gallery/local/match-save")(local_match_save_api)
    routes.post("/illustrious/gallery/preview-generate")(preview_generate_api)
    routes.post("/illustrious/gallery/mkdir")(mkdir_api)
    routes.get("/illustrious/gallery/favorites")(favorites_api)
    routes.post("/illustrious/gallery/favorites")(favorites_api)
    routes.get("/illustrious/gallery/assets")(assets_api)
    routes.get("/illustrious/gallery/assets/file")(assets_file_api)
    routes.get("/illustrious/gallery/asset-thumb")(asset_thumb_api)
    routes.post("/illustrious/gallery/assets/move")(assets_move_api)
    routes.post("/illustrious/gallery/assets/delete")(assets_delete_api)
    routes.post("/illustrious/gallery/assets/bulk-delete")(assets_bulk_delete_api)
    routes.post("/illustrious/gallery/assets/bulk-move")(assets_bulk_move_api)
    routes.get("/illustrious/gallery/downloads")(downloads_api)
    routes.post("/illustrious/gallery/downloads")(downloads_api)
    _sync_download_roots()
