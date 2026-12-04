# ModelVault — Civitai Model Library, Gallery, Downloader & Prompt Stack

![ModelVault](banner.png)

Make ComfyUI easier to use: **get models from Civitai and manage your library of models** without leaving the canvas. Browse Civitai (Discover, Photos), queue downloads straight into the right model folders, see what's installed, and stack LoRAs + saved prompts right on the node. Built around Illustrious-style sidecars, but loads **any model** ComfyUI supports.

The Gallery browser is an independent implementation using Civitai's public API and ComfyUI's model folders. Civitai does not expose a personal download-history endpoint, so the **Downloads** view tracks jobs queued by this package locally.

## Nodes (`illustrious` category)

- **Checkpoint Loader with Preview** — loads a checkpoint, with `preview` (IMAGE) and `info` (STRING) outputs from the sidecar files.
- **LoRA Loader with Preview + Triggers** — one LoRA with model/clip strengths, on-node preview and trigger presets. Outputs `activation` STRING you can concat into prompts.
- **LoRA Gallery Browser** — the compact node shows the live LoRA stack and a collapsible saved-prompt tree; the **Prompt Builder** tree adds a selected prompt to the Prompt Stacker node on the canvas. Its launcher opens the full **Node Gallery** overlay: Discover, Photos, Local, Favorites, Downloads, and Settings, with a detail pane, kind tabs (Checkpoint/UNet/LoRA), base-model/tag/folder filters, and installed badges. Browse Civitai models or photos, queue downloads into the right model folder, favorite models into folders, and send a photo's prompt or its LoRA resources straight to the canvas stack. Each stacked LoRA keeps its own model/clip strength, trigger preset, and activation text; `activation` joins the stack.
- **Combined Stack (LoRA + Prompt Builder)** — one node with both the LoRA stack and saved prompt stack in its compact view. Its Local/Civitai overlay manages LoRAs; the inline prompt tree adds saved prompts to the same node. Outputs model, clip, activation, info, and the combined prompt string. Existing Gallery and Prompt Stacker nodes remain available separately.
- **Full Stack (Checkpoint + LoRA + Prompt)** — everything in one node: checkpoint loader with a compact preview card + collapsible info on top, the live LoRA stack, and the saved prompt stack. Adds a `merge_activation` toggle (prepends LoRA triggers into `prompt` so no Concat node is needed) and a `neg_prompt` output — tick any stacked prompt to **neg** to route it there instead of `prompt`.
- **Prompt Stacker** — its own node. Browse saved text prompts in a group tree, filter them by tags, click to stack them, refresh the library from disk, and save edited live stack entries back into their saved prompt (or add new entries to the open group). Entries route **pos**/**neg** per row; the node outputs both `prompt` and `neg_prompt` joined with your chosen separator. The library is saved in ComfyUI's user folder.
- **Model Info Reader** — read a checkpoint/LoRA preview + activation + info text without loading weights.

## Sidecars (read from next to each model file)

- `model.preview.png` / `.preview.jpeg` — card and node previews
- `model.json` with `activation text` — trigger words (also reads `trained_words`)
- `model.api_info.json` / `model.cm-info.json` — Civitai metadata fallback

Any model works; models with sidecars show previews and trigger info, models without just load normally.

The LoRA Gallery reads Civitai tags and trained words from model `.json` sidecars, Civitai `.api_info.json`, and Stability Matrix `.cm-info.json` files. Trained words populate the default activation text; tags appear on the active LoRA row, and **Add tags to trigger** appends them to its live activation text. Discover, Photos, Local, Favorites, Downloads, and Settings all run on this package's own backend with no extra dependencies.

## Example workflows

> **New here? Start with `00_illustrious_app_mode.json`.** It is the full image-generation workflow: Full Stacker (pick any SDXL-family checkpoint, e.g. Illustrious/Pony/NoobAI) → sampler → FaceDetailer → 4x upscale → save. Load it from the Workflows tab, choose your checkpoint on the node, type a prompt, and queue — no wiring needed. Everything else below builds up to it piece by piece.

### First-run checklist for `00` (FaceDetailer + upscaler)

The starter workflow needs two extra pieces beyond this pack. Install once, then it just runs.

| What | Get it | Put it in (inside your ComfyUI install) |
|---|---|---|
| **ComfyUI Impact Pack** (provides the FaceDetailer nodes) | ComfyUI Manager → Custom Nodes → install `ComfyUI-Impact-Pack`, then restart | `custom_nodes/` (via Manager, nothing manual) |
| **Face detector** `face_yolov8m.pt` | [Bingsu/adetailer `face_yolov8m.pt`](https://huggingface.co/Bingsu/adetailer/resolve/main/face_yolov8m.pt) | `models/ultralytics/bbox/face_yolov8m.pt` |
| **Upscaler** `4x-UltraSharp.pth` | [Kim2091/UltraSharp `4x-UltraSharp.pth`](https://huggingface.co/Kim2091/UltraSharp/resolve/main/4x-UltraSharp.pth) | `models/upscale_models/4x-UltraSharp.pth` |

Notes:
- The Impact Pack downloads a missing face detector automatically on first run if you have internet — the manual link above is the fallback (or for offline machines).
- The workflow was built with an Illustrious (SDXL-family) checkpoint, but any SD1.5/SDXL/Pony/Illustrious checkpoint loads in the Full Stacker's checkpoint picker.
- If a node shows red after loading, you are almost certainly missing the Impact Pack — install it, restart ComfyUI, reload the workflow.

`example_workflows/` walks from single nodes up to the all-in-one stacker. Every file is validated against a live backend and carries its **App Mode control order** (checkpoint → LoRA → prompt → save location): open one and hit *Enter app mode* — the controls come ticked and ordered, ready to run.

![Full stacker in App Mode](img/example-06-full-stacker-app.png)

| File | What it shows |
|---|---|
| `00_illustrious_app_mode.json` | **Start here.** Complete SDXL image gen: Full Stacker → sampler → FaceDetailer → 4x upscale → save. |
| `01_checkpoint_loader_basic.json` | Checkpoint loader with preview + info panel, straight into sampler → decode → save. |
| `02_lora_loader_basic.json` | One LoRA with strengths + trigger text; `activation` concatenated into the positive. |
| `03_lora_gallery_basic.json` | LoRA Gallery stack node feeding model/clip/activation. |
| `04_prompt_stacker_basic.json` | Saved prompt library stacked into `prompt`, wired straight to the positive text. |
| `05_combined_stacker_basic.json` | Checkpoint + Combined Stacker (LoRA + prompt stacks, merge off, concat kept). |
| `06_full_stacker_basic.json` | The Full Stacker alone: merge ON (no concat), `prompt` → positive, `neg_prompt` (neg-ticked entry) → negative. |
| `07_model_info_basic.json` | Model Info reads preview without loading weights. |
| `08_full_stacker_advanced.json` | The full production setup: Full Stacker + FaceDetailer + 4x upscale + advanced save. |
| `09_full_stack_app_mode.json` | The full app-mode workflow: complete stack, controls ordered checkpoint → LoRA → prompt → save location. |

![Checkpoint loader example](img/example-01-checkpoint-loader.png)
![LoRA loader example](img/example-02-lora-loader.png)
![LoRA gallery example](img/example-03-lora-gallery.png)
![Prompt stacker example](img/example-04-prompt-stacker.png)
![Combined stacker example](img/example-05-combined-stacker.png)
![Full stacker example](img/example-06-full-stacker.png)
![Model info example](img/example-07-model-info.png)

## Screenshots

### Node Gallery overlay (the built-in Civitai browser + library manager)

![Discover Civitai models with installed badges](img/gallery-overlay-discover.png)
![Local library with installed model detail, Civitai match and trigger words](img/gallery-overlay-detail.png)

### Nodes and example workflows

![App Mode checkpoint panel with preview](img/app-mode-checkpoint.png)
![App Mode LoRA gallery with stacked LoRAs](img/app-mode-lora-gallery.png)
![LoRA gallery grid on the canvas](img/lora-gallery-grid.png)
![Single LoRA loader node with preview and trigger](img/lora-loader-node.png)
![Prompt stacker node](img/prompt-stacker-node.png)

## Install

- **ComfyUI Manager / registry**: search `ModelVault` (once the 1.4.1 update below is published).
- **Manual**: copy this folder into `ComfyUI/custom_nodes/`, restart ComfyUI.

## Restart

Restart ComfyUI after install so the custom nodes and web panels load.
