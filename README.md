# ComfyUI Illustrious Loaders

Custom loaders that show **preview image + activation/prompt info** on the node.

## Nodes
- **Illustrious Checkpoint Loader (preview + info)**
- **Illustrious LoRA Loader (preview + activation)** — one LoRA, with the preview and trigger presets on the node. Outputs `activation` STRING you can concat into prompts.
- **Illustrious LoRA Gallery** — card grid of the same LoRA folders. Click a preview to stack that LoRA, click again to remove it. Each stacked LoRA has its own model strength, clip strength, and trigger. `activation` joins the stacked triggers.
- **Illustrious Prompt Stacker** — its own node. Browse text prompts in a group tree, filter them by tags, and click to stack them. The `prompt` output joins the stack. The library is saved in ComfyUI's user folder.

## Sidecars (already on your F: models)
- `model.preview.png` / `.preview.jpeg`
- `model.json` with `activation text`
- `model.api_info.json` / `model.cm-info.json`

## Restart
Restart Comfy Desktop after install so the custom node + web panel load.
