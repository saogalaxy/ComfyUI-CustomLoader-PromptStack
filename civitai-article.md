# ModelVault: browse Civitai, manage your model library, and stack prompts — without leaving ComfyUI

If your workflow is "find a LoRA on Civitai, download it, hunt through folders, copy trigger words from a text file, paste them into a prompt and hope you got them right" — this is for you. **ModelVault** puts the whole loop inside ComfyUI: discover models on Civitai, download them into the right folders, see what's installed, stack LoRAs with their trigger words intact, and combine everything with a saved-prompt library in a single node.

GitHub + installs: `https://github.com/saogalaxy/ComfyUI-CustomLoader-PromptStack`
(ComfyUI Manager → search `ModelVault`, or copy the folder into `ComfyUI/custom_nodes` and restart.)

## 1. A real model library, not a folder maze

The Node Gallery overlay is the heart of the pack. Six tabs, one place:

- **Discover** — search Civitai with kind tabs (Checkpoint / UNet / LoRA), base-model, tag and folder filters, multi-image cards with a lightbox. Early-access and Buzz-gated items are handled inline.
- **Photos** — browse community images; one click resolves the exact model + version a photo used (never a dead text search) and shows its install state.
- **Local** — everything you have installed, with previews, trigger words, activation text, match-by-hash, and a preview generator.
- **Favorites & Assets** — favorite Civitai entries into folders; reusable prompt/text assets with their own mini-library.
- **Downloads** — queue files from any Civitai page straight into the correct model folder and subfolder tree (no more `1xl/1xl` duplicates, no absolute-path guessing). Civitai exposes no personal download history, so the queue is tracked locally by the pack.
- **Settings** — API key, folders, sidebar/button visibility.

![Node Gallery overlay: Discover Civitai models with installed badges](https://raw.githubusercontent.com/saogalaxy/ComfyUI-CustomLoader-PromptStack/main/img/gallery-overlay-discover.png)

Every card shows **installed badges**, so you instantly know what you already own. Favorite Civitai entries into folders, and open any installed model for the full detail view — preview, activation text, the exact Civitai model + version match, and one-click **Add to stack**:

![Local library detail: preview, Civitai match, trigger words, add to stack](https://raw.githubusercontent.com/saogalaxy/ComfyUI-CustomLoader-PromptStack/main/img/gallery-overlay-detail.png)

Bulk select/move/delete keeps big libraries tidy. It reads the sidecars you already have (`model.json`, `.api_info.json`, `.cm-info.json`) — nothing to re-tag.

## 2. LoRAs that remember their own trigger words

Each stacked LoRA keeps its own **model/clip strengths, trigger preset, and activation text** on the node itself, with per-row enable toggles and reorder arrows. The `activation` output joins the whole stack, so the sampler always gets the words the LoRA was trained on — no more lost trigger words.

## 3. A saved-prompt library with pos/neg routing

The Prompt Stacker is a grouped, tagged, searchable library that lives in your ComfyUI user folder. Stack entries on any node, edit them inline, save edits back. Each entry routes **pos or neg** with one click, feeding the `prompt` and `neg_prompt` outputs. Turn on `merge_activation` and the LoRA triggers are prepended into the prompt automatically — no Concat nodes.

## 4. One node to run it all: the Full Stack

The **Full Stack Builder (Checkpoint + LoRA + Prompt)** replaces the classic three-node chain (checkpoint + LoRA + prompt). It loads the checkpoint (with a compact preview card + expandable info on top), applies the live LoRA stack, and joins the saved prompt stack — outputting model, clip, vae, activation, info, prompt **and** neg_prompt. Seven copy-paste example workflows ship in `example_workflows/`, from single nodes up to the full stack, each opening in **App Mode** with controls ordered checkpoint → LoRA → prompt → save location.

## 5. Built around Illustrious, open to everything

Trigger-word handling follows the **Illustrious** sidecar conventions (`activation text`, `trained words`), and the example stack in the screenshots uses Illustrious-family checkpoints — but any model ComfyUI loads works, sidecars or not. Models without metadata simply load normally.

---

**Screenshots referenced in the body (all in the repo under `img/`, embedded via raw URLs):**

1. `img/example-06-full-stacker.png` — hero shot + article cover: the Full Stack node wired end to end
2. `img/example-06-full-stacker-app.png` — the same workflow in App Mode
3. `img/gallery-overlay-discover.png` — Node Gallery overlay: Discover with installed badges
4. `img/gallery-overlay-detail.png` — Local library detail pane
5. `img/example-03-lora-gallery.png` — LoRA Gallery stack on the canvas
6. `img/example-04-prompt-stack.png` — prompt stack with pos/neg
7. `img/example-01-checkpoint-loader.png` — checkpoint preview + info panel

**Posting:** civitai.com → Create (＋) → Article → paste title + body, tag it `comfyui`, `workflow`, `tutorial`, `lora`, `illustrious`. Publish. (Or update the existing draft #40389 via the API.)
