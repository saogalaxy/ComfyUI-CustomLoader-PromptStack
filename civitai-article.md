# ModelVault: Browse Civitai, Manage Your Model Library, and Stack Prompts — Without Leaving ComfyUI

Normally, adding a model in ComfyUI means bouncing between browser tabs and folders: searching Civitai in your browser, downloading the file into models/loras or models/checkpoints, refreshing ComfyUI, hunting down the filename in a text dropdown, and going back to the model page to check its trigger words. And once your local folder grows past a few dozen files, plain text dropdowns stop telling you what anything actually looks like.

ModelVault brings that entire workflow inside ComfyUI. Browse Civitai or your local library visually, download models straight into the right folders, click to load them into your graph with their trigger words intact, and combine them with a saved-prompt library on a single node.

* GitHub: https://github.com/saogalaxy/ComfyUI-CustomLoader-PromptStack

* Install: search ModelVault in ComfyUI Manager (or clone/copy the folder into `ComfyUI/custom_nodes` and restart ComfyUI). The full starter workflow ships in the repo — see section 5.

---

## 1. A Visual Model Library, Not Plain Text Dropdowns

The ModelVault overlay gives you six tabs in one place:

* **Discover** — Search Civitai by model type (Checkpoints, UNet, or LoRAs), with sort, period, base-model, category, and tag filters, plus content-level control (PG through XXX). Results keep loading as you scroll, cards show installed badges, and every card expands into a full detail view with trigger words.

* **Photos** — Browse community images; one click resolves the exact model + version a photo used and shows whether you already have it installed. Save a photo's prompt straight into your prompt library.

* **Local** — Everything you have installed, with previews, trigger words, activation text, Civitai match-by-hash, and a preview generator. Per-kind folders (Checkpoint / UNet / LoRA each remember their own), bulk select / move / delete, and paging that stays fast with hundreds of models.

* **Favorites** — Star anything from Discover or Local into folders; cards show the same previews as the library, and a star on every card removes it just as fast.

* **Assets** — Your output folder as a browsable grid with its own search, bulk move/delete, and favoriting — renders, comparisons, and keepers stop disappearing into `output/`.

* **Downloads** — Queue files straight into the correct model folder and subfolder tree (no duplicate nested folders or manual path guessing). Because Civitai exposes no personal download history, the queue is tracked locally by the pack.

Settings (gear icon) holds the API key, download folders, NSFW toggle, and UI visibility options.

![ModelVault overlay: Discover Civitai models with installed badges](img/gallery-overlay-discover.png)

Every card shows installed badges, so you immediately see what you already own. Open any model for its full detail view — preview, activation text, exact Civitai model + version match, and one click to send it to your active stack:

![Model detail: preview, Civitai match, trigger words](img/gallery-overlay-detail.png)

It reads the sidecars you already have (`model.json`, `.api_info.json`, `.cm-info.json`) — nothing to re-tag.

---

## 2. Outputs Ready to Post on Civitai

Everything you generate keeps ComfyUI's embedded generation data — upload the image and Civitai auto-fills the prompt, negative prompt, sampler, steps, seed, and guidance, and tags the ComfyUI tool for you. No retyping.

Resources (the checkpoint and LoRAs used) are a separate story: Civitai only auto-detects those when the file hashes match stock uploads, so merged or renamed local models always need the manual **+ Resource** button. That's where the library earns its keep — open any output in Assets and its **Generation resources** list already resolved each model against your library, with installed badges and a direct `civitai.com/models/…` link per row. Hit the **⧉ copy button on a row** to copy that one resource, or **Copy post kit** to grab the whole thing — prompt, negative prompt, and every resource link — formatted and ready to paste. Upload, paste the prompt, then **+ Resource** each link: seconds instead of filename archaeology. Trigger words travel with each LoRA through the `activation` output, so anyone remixing your workflow (or you, next month) reproduces the same look.

---

## 3. LoRAs That Keep Their Trigger Words Attached

Each stacked LoRA keeps its own model/clip strength, trigger preset, and activation text right on the node, with per-row enable toggles, reorder arrows, a clip-lock switch (strengths move together), and 0.1-step sliders with a live readout above each one. The `activation` output joins the active stack automatically, so your sampler always receives the words the LoRA was trained on.

---

## 4. A Saved-Prompt Library with Pos/Neg Routing

The Prompt Stacker is a grouped, tagged, searchable prompt library stored in your ComfyUI user folder. Stack entries on any node, edit them inline, and save edits back. Each entry routes **pos** or **neg** with one click, feeding the `prompt` and `neg_prompt` outputs. Enable merge to prepend your LoRA triggers into `prompt` automatically using your chosen separator (comma, newline, or space) — no Concat nodes required.

---

## 5. One Node to Run It All: The Full Stack

**Full Stack (Checkpoint + LoRA + Prompt)** replaces the classic three-node chain. It loads the checkpoint (with a compact preview card and expandable info on top), applies the live LoRA stack, and joins the saved prompt stack — outputting `model`, `clip`, `vae`, `activation`, `info`, `prompt`, and `neg_prompt`.

For modular graphs, the pack also includes dedicated nodes:

* Checkpoint Loader with Preview (`model`, `clip`, `vae`, `preview`, `info`)
* LoRA Loader with Preview + Triggers (`model`, `clip`, `preview`, `activation`, `info`)
* LoRA Gallery Browser (`model`, `clip`, `activation`, `info`)
* Combined Stack — LoRA + Prompt Builder (`model`, `clip`, `activation`, `info`, `prompt`, `neg_prompt`)
* Prompt Stacker (`prompt`, `neg_prompt`)
* Model Info Reader (`preview`, `activation`, `info` — without loading weights)

![Full stacker in App Mode](img/example-06-full-stacker-app.png)

---

## 6. Start Here: The 00 App-Mode Workflow (SDXL Image Generation)

`example_workflows/` ships nine copy-paste workflows, from single nodes up to the full stack — and they open in the Workflows tab under this pack's name, ready to load with one click. **Start with `00_illustrious_app_mode.json`**: the complete SDXL image pipeline (Full Stacker → sampler → FaceDetailer → 4x upscale → save). Pick any SDXL-family checkpoint on the node (Illustrious, Pony, NoobAI…), type a prompt, queue — no wiring needed.

Three one-time requirements for the starter workflow:

| What | Get it | Put it in (inside your ComfyUI install) |
|---|---|---|
| **ComfyUI Impact Pack** (provides the FaceDetailer nodes) | ComfyUI Manager → Custom Nodes → install `ComfyUI-Impact-Pack`, then restart | `custom_nodes/` (via Manager, nothing manual) |
| **Face detector** `face_yolov8m.pt` | [Bingsu/adetailer `face_yolov8m.pt`](https://huggingface.co/Bingsu/adetailer/resolve/main/face_yolov8m.pt) | `models/ultralytics/bbox/face_yolov8m.pt` |
| **Upscaler** `4x-UltraSharp.pth` | [Kim2091/UltraSharp `4x-UltraSharp.pth`](https://huggingface.co/Kim2091/UltraSharp/resolve/main/4x-UltraSharp.pth) | `models/upscale_models/4x-UltraSharp.pth` |

The Impact Pack downloads a missing face detector automatically on first run if you have internet — the links above are the fallback (or for offline machines). If a node shows red after loading, you are almost certainly missing the Impact Pack: install it, restart ComfyUI, reload the workflow.

---

## 7. Built Around Illustrious, Open to Everything

Trigger-word handling follows Illustrious sidecar conventions (`activation_text`, `trained_words`), and the example stack uses Illustrious-family checkpoints — but any model ComfyUI loads works, sidecars or not. Models without metadata simply load normally.
