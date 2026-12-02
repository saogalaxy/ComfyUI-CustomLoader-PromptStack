"""Saved text prompts, grouped in a tree and labeled with tags."""
from __future__ import annotations

import json
import os
import threading
import uuid
from typing import Any

SEPARATORS = {
    "comma": ", ",
    "newline": "\n",
    "space": " ",
}

_lock = threading.Lock()


def library_file(path: str | None = None) -> str:
    if path:
        return path
    import folder_paths

    directory = os.path.join(folder_paths.get_user_directory(), "illustrious")
    os.makedirs(directory, exist_ok=True)
    return os.path.join(directory, "prompt_library.json")


def _new_id() -> str:
    return uuid.uuid4().hex[:12]


def _clean_tags(raw: Any) -> list[str]:
    if isinstance(raw, str):
        parts = raw.split(",")
    elif isinstance(raw, list):
        parts = [str(item) for item in raw]
    else:
        parts = []
    tags: list[str] = []
    seen: set[str] = set()
    for part in parts:
        tag = " ".join(str(part).split())
        if not tag or tag.lower() in seen:
            continue
        seen.add(tag.lower())
        tags.append(tag)
    return tags


def empty_library() -> dict[str, list]:
    return {"groups": [], "prompts": []}


def _normalize(data: Any) -> dict[str, list]:
    lib = empty_library()
    if not isinstance(data, dict):
        return lib
    groups: list[dict[str, str]] = []
    seen: set[str] = set()
    for item in data.get("groups") or []:
        if not isinstance(item, dict):
            continue
        gid = str(item.get("id") or "").strip()
        name = " ".join(str(item.get("name") or "").split())
        parent = str(item.get("parent") or "").strip()
        if not gid or not name or gid in seen:
            continue
        seen.add(gid)
        groups.append({"id": gid, "name": name, "parent": parent})
    known = {group["id"] for group in groups}
    for group in groups:
        if group["parent"] not in known:
            group["parent"] = ""
    prompts: list[dict[str, Any]] = []
    seen_prompts: set[str] = set()
    for item in data.get("prompts") or []:
        if not isinstance(item, dict):
            continue
        pid = str(item.get("id") or "").strip()
        name = " ".join(str(item.get("name") or "").split())
        text = str(item.get("text") or "").strip()
        group = str(item.get("group") or "").strip()
        if not pid or not name or not text or pid in seen_prompts:
            continue
        if group not in known:
            group = ""
        seen_prompts.add(pid)
        prompts.append({"id": pid, "name": name, "text": text, "group": group, "tags": _clean_tags(item.get("tags"))})
    lib["groups"] = groups
    lib["prompts"] = prompts
    return lib


def load_library(path: str | None = None) -> dict[str, list]:
    file_path = library_file(path)
    if not os.path.isfile(file_path):
        return empty_library()
    try:
        with open(file_path, "r", encoding="utf-8") as handle:
            return _normalize(json.load(handle))
    except Exception:
        return empty_library()


def save_library(lib: dict[str, list], path: str | None = None) -> str:
    file_path = library_file(path)
    os.makedirs(os.path.dirname(file_path), exist_ok=True)
    payload = _normalize(lib)
    temporary = file_path + ".tmp"
    with open(temporary, "w", encoding="utf-8", newline="\n") as handle:
        json.dump(payload, handle, ensure_ascii=False, indent=2)
        handle.write("\n")
    os.replace(temporary, file_path)
    return file_path


def _group(lib: dict[str, list], gid: str) -> dict[str, str] | None:
    return next((group for group in lib["groups"] if group["id"] == gid), None)


def _require_group(lib: dict[str, list], gid: str) -> dict[str, str]:
    group = _group(lib, gid)
    if group is None:
        raise ValueError("That group is not in the library")
    return group


def _parent_ok(lib: dict[str, list], parent: str) -> str:
    parent = (parent or "").strip()
    if parent and _group(lib, parent) is None:
        raise ValueError("Pick a group that exists")
    return parent


def add_group(lib: dict[str, list], name: str, parent: str = "") -> dict[str, str]:
    clean = " ".join(str(name or "").split())
    if not clean:
        raise ValueError("Give the group a name")
    parent = _parent_ok(lib, parent)
    if any(group["name"].lower() == clean.lower() and group["parent"] == parent for group in lib["groups"]):
        raise ValueError(f"A group named {clean} is already here")
    group = {"id": _new_id(), "name": clean, "parent": parent}
    lib["groups"].append(group)
    return group


def rename_group(lib: dict[str, list], gid: str, name: str) -> dict[str, str]:
    group = _require_group(lib, gid)
    clean = " ".join(str(name or "").split())
    if not clean:
        raise ValueError("Give the group a name")
    if any(
        other["id"] != gid and other["name"].lower() == clean.lower() and other["parent"] == group["parent"]
        for other in lib["groups"]
    ):
        raise ValueError(f"A group named {clean} is already here")
    group["name"] = clean
    return group


def delete_group(lib: dict[str, list], gid: str) -> None:
    group = _require_group(lib, gid)
    parent = group["parent"]
    for child in lib["groups"]:
        if child["parent"] == gid:
            child["parent"] = parent
    for prompt in lib["prompts"]:
        if prompt["group"] == gid:
            prompt["group"] = parent
    lib["groups"] = [item for item in lib["groups"] if item["id"] != gid]


def add_prompt(lib: dict[str, list], name: str, text: str, group: str = "", tags: Any = None) -> dict[str, Any]:
    clean = " ".join(str(name or "").split())
    body = str(text or "").strip()
    if not clean:
        raise ValueError("Give the prompt a name")
    if not body:
        raise ValueError("Write the prompt text")
    group = _parent_ok(lib, group)
    prompt = {"id": _new_id(), "name": clean, "text": body, "group": group, "tags": _clean_tags(tags)}
    lib["prompts"].append(prompt)
    return prompt


def update_prompt(
    lib: dict[str, list],
    pid: str,
    name: str,
    text: str,
    group: str = "",
    tags: Any = None,
) -> dict[str, Any]:
    prompt = next((item for item in lib["prompts"] if item["id"] == pid), None)
    if prompt is None:
        raise ValueError("That prompt is not in the library")
    clean = " ".join(str(name or "").split())
    body = str(text or "").strip()
    if not clean:
        raise ValueError("Give the prompt a name")
    if not body:
        raise ValueError("Write the prompt text")
    prompt["name"] = clean
    prompt["text"] = body
    prompt["group"] = _parent_ok(lib, group)
    prompt["tags"] = _clean_tags(tags)
    return prompt


def delete_prompt(lib: dict[str, list], pid: str) -> None:
    before = len(lib["prompts"])
    lib["prompts"] = [item for item in lib["prompts"] if item["id"] != pid]
    if len(lib["prompts"]) == before:
        raise ValueError("That prompt is not in the library")


def apply_library_action(action: str, data: dict[str, Any], path: str | None = None) -> dict[str, list]:
    with _lock:
        lib = load_library(path)
        if action == "add_group":
            add_group(lib, data.get("name", ""), data.get("parent") or "")
        elif action == "rename_group":
            rename_group(lib, str(data.get("id") or ""), data.get("name", ""))
        elif action == "delete_group":
            delete_group(lib, str(data.get("id") or ""))
        elif action == "add_prompt":
            add_prompt(lib, data.get("name", ""), data.get("text", ""), data.get("group") or "", data.get("tags"))
        elif action == "update_prompt":
            update_prompt(
                lib,
                str(data.get("id") or ""),
                data.get("name", ""),
                data.get("text", ""),
                data.get("group") or "",
                data.get("tags"),
            )
        elif action == "delete_prompt":
            delete_prompt(lib, str(data.get("id") or ""))
        else:
            raise ValueError("Unknown prompt library action")
        save_library(lib, path)
        return _normalize(lib)


def parse_prompt_stack(raw: Any) -> list[dict[str, Any]]:
    if isinstance(raw, list):
        data = raw
    else:
        try:
            data = json.loads(raw or "[]")
        except json.JSONDecodeError as exc:
            raise ValueError(f"Prompt stack is not valid JSON: {exc}") from exc
    if not isinstance(data, list):
        raise ValueError("Prompt stack must be a list")
    items = []
    for item in data:
        if not isinstance(item, dict):
            continue
        items.append(
            {
                "id": str(item.get("id") or ""),
                "name": str(item.get("name") or ""),
                "text": str(item.get("text") or ""),
                "on": item.get("on") is not False,
                "neg": item.get("neg") is True,
            }
        )
    return items


def join_prompt_stack(raw: Any, separator: str = "comma") -> str:
    sep = SEPARATORS.get(separator, ", ")
    parts = []
    for item in parse_prompt_stack(raw):
        if not item["on"] or item["neg"]:
            continue
        text = item["text"].strip()
        if text:
            parts.append(text)
    return sep.join(parts)


def join_neg_stack(raw: Any, separator: str = "comma") -> str:
    sep = SEPARATORS.get(separator, ", ")
    parts = []
    for item in parse_prompt_stack(raw):
        if not item["on"] or not item["neg"]:
            continue
        text = item["text"].strip()
        if text:
            parts.append(text)
    return sep.join(parts)
