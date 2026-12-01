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
        "download_dirs": {"loras": "", "checkpoints": ""},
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
    for kind, folder_name in (("loras", "loras"), ("checkpoints", "checkpoints")):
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
    override = str((config.get("download_dirs") or {}).get(kind) or "").strip()
    if override:
        return os.path.abspath(os.path.expanduser(override))
    category = "loras" if kind == "loras" else "checkpoints"
    try:
        roots = folder_paths.get_folder_paths(category)
        if roots:
            return os.path.abspath(roots[0])
    except Exception:
        pass
    return os.path.abspath(os.path.join(folder_paths.models_dir, category))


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
            url = f"{DOWNLOAD_ROOT}/{urllib.parse.quote(str(job['version_id']))}"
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
    for kind in ("loras", "checkpoints"):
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
            for kind in ("loras", "checkpoints"):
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
        civitai_type = "Checkpoint" if kind in {"checkpoint", "checkpoints"} else "LORA"
        params = {
            "types": civitai_type,
            "limit": str(max(1, min(int(request.query.get("limit", "40")), 100))),
            "sort": str(request.query.get("sort") or "Highest Rated"),
            "period": str(request.query.get("period") or "AllTime"),
            "nsfw": "true" if config.get("allow_nsfw") else "false",
            "primaryFileOnly": "true",
        }
        for key in ("query", "cursor", "baseModels", "tag", "category"):
            value = str(request.query.get(key) or "").strip()
            if value:
                params[key] = value
        url = f"{API_ROOT}/models?{urllib.parse.urlencode(params)}"
        data = await asyncio.to_thread(_fetch_json, url, config)
        return web.json_response(data)
    except urllib.error.HTTPError as exc:
        message = exc.read().decode("utf-8", "replace")[:600]
        return web.json_response({"success": False, "error": message or str(exc)}, status=exc.code)
    except Exception as exc:
        return web.json_response({"success": False, "error": str(exc)}, status=502)


async def local_api(request: web.Request) -> web.Response:
    kind = str(request.query.get("kind") or "loras").lower()
    folder_kind = "checkpoints" if kind in {"checkpoint", "checkpoints"} else "loras"
    try:
        names = folder_paths.get_filename_list(folder_kind)
        items = []
        for name in names:
            path = resolve_model_path(folder_kind, name)
            info = read_sidecar_info(path) if path else {}
            items.append({
                "name": str(name).replace("\\", "/"),
                "label": os.path.splitext(os.path.basename(str(name)))[0],
                "folder": os.path.dirname(str(name).replace("\\", "/")),
                "base_model": info.get("base_model") or "",
                "tags": info.get("tags") or [],
                "trained_words": info.get("trained_words") or [],
                "activation_text": info.get("activation_text") or "",
                "preview_url": f"/illustrious/preview?kind={folder_kind}&name={urllib.parse.quote(str(name))}",
            })
        return web.json_response({"success": True, "items": items})
    except Exception as exc:
        return web.json_response({"success": False, "error": str(exc), "items": []}, status=500)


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
        folder_kind = "checkpoints" if kind in {"checkpoint", "checkpoints"} else "loras"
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
    routes.get("/illustrious/gallery/local")(local_api)
    routes.get("/illustrious/gallery/downloads")(downloads_api)
    routes.post("/illustrious/gallery/downloads")(downloads_api)
    _sync_download_roots()
