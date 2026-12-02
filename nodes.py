from __future__ import annotations

import json

import folder_paths
import comfy.sd
import comfy.utils
import torch

from .metadata import build_info_text, find_preview_path, read_sidecar_info, resolve_model_path
from .prompts import SEPARATORS, join_neg_stack, join_prompt_stack


def _load_preview_image(path: str | None):
    """Return a Comfy IMAGE tensor or a 1x1 placeholder."""
    import numpy as np
    from PIL import Image

    if path and os_path_isfile(path):
        img = Image.open(path).convert("RGB")
        # Cap preview size for node UI / optional IMAGE out
        img.thumbnail((512, 512))
        arr = np.array(img).astype(np.float32) / 255.0
        return torch.from_numpy(arr)[None,]
    arr = np.zeros((64, 64, 3), dtype=np.float32)
    return torch.from_numpy(arr)[None,]


def os_path_isfile(p: str) -> bool:
    import os
    return os.path.isfile(p)


class IllustriousCheckpointLoader:
    """Load Checkpoint with sidecar preview + metadata text outputs."""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "ckpt_name": (folder_paths.get_filename_list("checkpoints"),),
            }
        }

    RETURN_TYPES = ("MODEL", "CLIP", "VAE", "IMAGE", "STRING")
    RETURN_NAMES = ("model", "clip", "vae", "preview", "info")
    FUNCTION = "load"
    CATEGORY = "illustrious"

    def load(self, ckpt_name):
        ckpt_path = folder_paths.get_full_path_or_raise("checkpoints", ckpt_name)
        out = comfy.sd.load_checkpoint_guess_config(
            ckpt_path,
            output_vae=True,
            output_clip=True,
            embedding_directory=folder_paths.get_folder_paths("embeddings"),
        )
        preview_path = find_preview_path(ckpt_path)
        info = build_info_text(read_sidecar_info(ckpt_path))
        preview = _load_preview_image(preview_path)
        return (out[0], out[1], out[2], preview, info)


class IllustriousLoraLoader:
    """Load LoRA with preview image + activation/prompt info from sidecars."""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "model": ("MODEL",),
                "clip": ("CLIP",),
                "lora_name": (folder_paths.get_filename_list("loras"),),
                "strength_model": (
                    "FLOAT",
                    {"default": 1.0, "min": -100.0, "max": 100.0, "step": 0.01},
                ),
                "strength_clip": (
                    "FLOAT",
                    {"default": 1.0, "min": -100.0, "max": 100.0, "step": 0.01},
                ),
                "trigger": (
                    "STRING",
                    {
                        "multiline": True,
                        "default": "",
                        "dynamicPrompts": False,
                        "tooltip": "Trigger words for this LoRA. Saved with the workflow. Use Save trigger on the node to write them next to the LoRA file.",
                    },
                ),
            }
        }

    RETURN_TYPES = ("MODEL", "CLIP", "IMAGE", "STRING", "STRING")
    RETURN_NAMES = ("model", "clip", "preview", "activation", "info")
    FUNCTION = "load"
    CATEGORY = "illustrious"

    def load(self, model, clip, lora_name, strength_model, strength_clip, trigger=""):
        lora_path = folder_paths.get_full_path_or_raise("loras", lora_name)
        lora = comfy.utils.load_torch_file(lora_path, safe_load=True)
        model_lora, clip_lora = comfy.sd.load_lora_for_models(
            model, clip, lora, strength_model, strength_clip
        )

        meta = read_sidecar_info(lora_path)
        sidecar = meta.get("activation_text") or ", ".join(meta.get("trained_words") or [])
        activation = (trigger or "").strip() or sidecar
        info = build_info_text(meta)
        if activation and activation != sidecar:
            info = f"Activation / trigger:\n{activation}\n\n" + info
        preview = _load_preview_image(find_preview_path(lora_path))
        return (model_lora, clip_lora, preview, activation, info)


def parse_lora_stack(raw) -> list[dict]:
    """Stack JSON saved by the gallery node."""
    if isinstance(raw, list):
        data = raw
    else:
        try:
            data = json.loads(raw or "[]")
        except json.JSONDecodeError as exc:
            raise ValueError(f"LoRA gallery stack is not valid JSON: {exc}") from exc
    if not isinstance(data, list):
        raise ValueError("LoRA gallery stack must be a list")
    return [item for item in data if isinstance(item, dict)]


class IllustriousLoraGallery:
    """Pick several LoRAs from a preview gallery and apply them in order."""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "model": ("MODEL",),
                "clip": ("CLIP",),
                "stack": (
                    "STRING",
                    {
                        "multiline": True,
                        "default": "[]",
                        "dynamicPrompts": False,
                        "tooltip": "Gallery selection. Filled by the card UI on this node.",
                    },
                ),
            }
        }

    RETURN_TYPES = ("MODEL", "CLIP", "STRING", "STRING")
    RETURN_NAMES = ("model", "clip", "activation", "info")
    FUNCTION = "load"
    CATEGORY = "illustrious"

    def load(self, model, clip, stack="[]"):
        items = parse_lora_stack(stack)
        activations = []
        lines = []
        applied = 0

        for item in items:
            if item.get("on") is False:
                continue
            name = str(item.get("name") or "").strip()
            if not name:
                continue
            try:
                strength_model = float(item.get("strength_model", 1.0))
                strength_clip = float(item.get("strength_clip", strength_model))
            except (TypeError, ValueError) as exc:
                raise ValueError(f"Bad strength for LoRA {name}") from exc
            if strength_model == 0 and strength_clip == 0:
                continue

            lora_path = resolve_model_path("loras", name)
            if not lora_path:
                raise FileNotFoundError(f"LoRA not in the model folders: {name}")
            lora = comfy.utils.load_torch_file(lora_path, safe_load=True)
            model, clip = comfy.sd.load_lora_for_models(
                model, clip, lora, strength_model, strength_clip
            )
            applied += 1

            trigger = str(item.get("trigger") or "").strip()
            if not trigger and not item.get("trigger_loaded"):
                meta = read_sidecar_info(lora_path)
                trigger = meta.get("activation_text") or ", ".join(meta.get("trained_words") or [])
                trigger = trigger.strip()
            if trigger:
                activations.append(trigger)
            lines.append(f"{name}  model {strength_model:g}  clip {strength_clip:g}")

        info = "\n".join(lines) if lines else "(no LoRAs in the gallery stack)"
        if applied:
            info = f"Applied {applied} LoRA{'s' if applied != 1 else ''}\n" + info
        return (model, clip, ", ".join(activations), info)


class IllustriousCombinedStacker:
    """One node for the live LoRA gallery stack and saved prompt stack."""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "model": ("MODEL",),
                "clip": ("CLIP",),
                "lora_stack": (
                    "STRING",
                    {
                        "multiline": True,
                        "default": "[]",
                        "dynamicPrompts": False,
                        "tooltip": "LoRAs selected in the combined gallery.",
                    },
                ),
                "prompt_separator": (["comma", "newline", "space"],),
                "prompt_stack": (
                    "STRING",
                    {
                        "multiline": True,
                        "default": "[]",
                        "dynamicPrompts": False,
                        "tooltip": "Saved prompts selected in the combined gallery.",
                    },
                ),
                "merge_activation": (
                    "BOOLEAN",
                    {
                        "default": False,
                        "tooltip": "Prepend LoRA trigger words into the prompt output so no Concat node is needed.",
                    },
                ),
            }
        }

    RETURN_TYPES = ("MODEL", "CLIP", "STRING", "STRING", "STRING", "STRING")
    RETURN_NAMES = ("model", "clip", "activation", "info", "prompt", "neg_prompt")
    FUNCTION = "apply"
    CATEGORY = "illustrious"

    def apply(self, model, clip, lora_stack="[]", prompt_separator="comma", prompt_stack="[]", merge_activation=False):
        model, clip, activation, info = IllustriousLoraGallery().load(model, clip, lora_stack)
        prompt = join_prompt_stack(prompt_stack, prompt_separator)
        if merge_activation and activation:
            sep = SEPARATORS.get(prompt_separator, ", ")
            prompt = activation + (sep + prompt if prompt else "")
        neg_prompt = join_neg_stack(prompt_stack, prompt_separator)
        return (model, clip, activation, info, prompt, neg_prompt)


class IllustriousFullStacker:
    """Checkpoint + live LoRA stack + saved prompt stack in one node."""

    @classmethod
    def INPUT_TYPES(cls):
        try:
            checkpoints = sorted(folder_paths.get_filename_list("checkpoints"))
        except Exception:
            checkpoints = []
        if not checkpoints:
            # ComfyUI combos cannot be empty; the loader raises a clear error.
            checkpoints = [""]
        return {
            "required": {
                "ckpt_name": (checkpoints,),
                "lora_stack": (
                    "STRING",
                    {
                        "multiline": True,
                        "default": "[]",
                        "dynamicPrompts": False,
                        "tooltip": "LoRAs selected in the gallery.",
                    },
                ),
                "prompt_separator": (["comma", "newline", "space"],),
                "prompt_stack": (
                    "STRING",
                    {
                        "multiline": True,
                        "default": "[]",
                        "dynamicPrompts": False,
                        "tooltip": "Saved prompts selected in the gallery.",
                    },
                ),
                "merge_activation": (
                    "BOOLEAN",
                    {
                        "default": False,
                        "tooltip": "Prepend LoRA trigger words into the prompt output so no Concat node is needed.",
                    },
                ),
            }
        }

    RETURN_TYPES = ("MODEL", "CLIP", "VAE", "STRING", "STRING", "STRING", "STRING")
    RETURN_NAMES = ("model", "clip", "vae", "activation", "info", "prompt", "neg_prompt")
    FUNCTION = "apply"
    CATEGORY = "illustrious"

    def apply(self, ckpt_name, lora_stack="[]", prompt_separator="comma", prompt_stack="[]", merge_activation=False):
        ckpt_path = folder_paths.get_full_path_or_raise("checkpoints", ckpt_name)
        out = comfy.sd.load_checkpoint_guess_config(
            ckpt_path,
            output_vae=True,
            output_clip=True,
            embedding_directory=folder_paths.get_folder_paths("embeddings"),
        )
        model, clip, vae = out[0], out[1], out[2]
        model, clip, activation, info = IllustriousLoraGallery().load(model, clip, lora_stack)
        prompt = join_prompt_stack(prompt_stack, prompt_separator)
        if merge_activation and activation:
            sep = SEPARATORS.get(prompt_separator, ", ")
            prompt = activation + (sep + prompt if prompt else "")
        neg_prompt = join_neg_stack(prompt_stack, prompt_separator)
        return (model, clip, vae, activation, info, prompt, neg_prompt)


class IllustriousPromptStacker:
    """Stack saved text prompts from a group tree into one prompt string."""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "separator": (["comma", "newline", "space"],),
                "stack": (
                    "STRING",
                    {
                        "multiline": True,
                        "default": "[]",
                        "dynamicPrompts": False,
                        "tooltip": "Prompt stack. Filled by the library on this node.",
                    },
                ),
            }
        }

    RETURN_TYPES = ("STRING", "STRING")
    RETURN_NAMES = ("prompt", "neg_prompt")
    FUNCTION = "join"
    CATEGORY = "illustrious"

    def join(self, separator, stack="[]"):
        return (join_prompt_stack(stack, separator), join_neg_stack(stack, separator))


class IllustriousModelInfo:
    """Read preview + metadata for a checkpoint or LoRA without loading weights."""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "kind": (["loras", "checkpoints"],),
                "name": ("STRING", {"default": "", "multiline": False}),
            }
        }

    RETURN_TYPES = ("IMAGE", "STRING", "STRING")
    RETURN_NAMES = ("preview", "activation", "info")
    FUNCTION = "read"
    CATEGORY = "illustrious"

    def read(self, kind, name):
        path = resolve_model_path(kind, name)
        if not path:
            preview = _load_preview_image(None)
            return (preview, "", f"(file not found: {kind}/{name})")
        meta = read_sidecar_info(path)
        activation = meta.get("activation_text") or ", ".join(meta.get("trained_words") or [])
        return (
            _load_preview_image(find_preview_path(path)),
            activation,
            build_info_text(meta),
        )


NODE_CLASS_MAPPINGS = {
    "IllustriousCheckpointLoader": IllustriousCheckpointLoader,
    "IllustriousLoraLoader": IllustriousLoraLoader,
    "IllustriousLoraGallery": IllustriousLoraGallery,
    "IllustriousCombinedStacker": IllustriousCombinedStacker,
    "IllustriousFullStacker": IllustriousFullStacker,
    "IllustriousPromptStacker": IllustriousPromptStacker,
    "IllustriousModelInfo": IllustriousModelInfo,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "IllustriousCheckpointLoader": "Civitai ModelVault: Checkpoint Loader with Preview",
    "IllustriousLoraLoader": "Civitai ModelVault: LoRA Loader with Preview + Triggers",
    "IllustriousLoraGallery": "Civitai ModelVault: LoRA Gallery Browser",
    "IllustriousCombinedStacker": "Civitai ModelVault: Combined Stack (LoRA + Prompt Builder)",
    "IllustriousFullStacker": "Civitai ModelVault: Full Stack (Checkpoint + LoRA + Prompt)",
    "IllustriousPromptStacker": "Civitai ModelVault: Prompt Stacker",
    "IllustriousModelInfo": "Civitai ModelVault: Model Info Reader",
}
