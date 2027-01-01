---
name: plenary
description: >-
  Design, edit, inspect, comment on, and export live UI mockups (UIArtboards),
  design systems (tokens, DESIGN.md, reusable components/variants), clickable
  prototypes, and vector diagrams on a Plenary board via the 43-tool MCP v4
  server or Agent CLI. Use when asked to create or update UI designs, app
  screens, Figma-like mockups, component libraries, interactive flows, spatial
  review comments, or diagrams in Plenary (p5y.omni.ooo or self-hosted). Not
  for editing Plenary's own server/client source code or static one-off HTML
  pages outside Plenary.
when_to_use: >-
  create a Plenary board, design app screens in Plenary, build UIArtboards,
  recreate an app in Plenary/Figma, update design tokens or DESIGN.md, create
  Plenary components/variants, comment on a Plenary design node, render a
  Plenary frame preview, export React/HTML from Plenary, draw diagrams or
  Mermaid flows on a Plenary board.
---

# Plenary Design & Collaboration

Use Plenary's **MCP v4 server** (`scripts/plenary-mcp.js`) or **Agent CLI** (`scripts/plenary-cli.js`) to build production-fidelity UI mockups (`ui-ast-v1` live HTML/CSS **UIArtboards**), shared design tokens, `DESIGN.md` guidelines, reusable components with variants, `#frame=` interactive prototypes, spatial sub-node comments, and vector diagrams.

For exact `ui-ast-v1` node/style/icon schemas, read [references/ui-ast-schema.md](references/ui-ast-schema.md). For all 43 MCP tools and 46 CLI commands, read [references/tool-catalog.md](references/tool-catalog.md).

## 1. Connect & Authenticate

- **MCP stdio server:** Run `bun /Users/r/repos/plenary/scripts/plenary-mcp.js` (reads `~/.config/plenary/credentials.json`, or `PLENARY_URL` + `PLENARY_TOKEN` / unified `pl_...` API token).
- **Agent CLI:** Run `bun /Users/r/repos/plenary/scripts/plenary-cli.js <command> [flags]`. All commands output JSON to stdout and accept both kebab-case and snake_case names.
- **Verify auth first:** `whoami` or `list-boards`. Never print or log contents of `~/.config/plenary/credentials.json` or `pl_...` token values.
- **Rasterizer requirement:** `upsert_artboard`, `patch_artboard_nodes`, `manage_components`, and `render_frame_preview` launch local Chrome/Chromium air-gapped (no network) to generate 2x HiDPI posters. Override binary path with `PLENARY_CHROMIUM_BIN` if needed; concurrency defaults to `PLENARY_RASTER_CONCURRENCY=2`.

## 2. Standard UI Design Workflow

Follow this sequence whenever creating or updating UI designs on a board:

1. **Read context first.** Call `get_design_context` (`design-context --board <id>`) on any existing board before writing. It returns `DESIGN.md`, board design tokens, every artboard outline, and named frames.
2. **Establish tokens & `DESIGN.md`.** Call `manage_tokens` (`manage-tokens --board <id> --action set --tokens '<json>' --design-md-file <path>`) so every artboard can reference shared `var(--token-name)` values and humans see them in the Left Dock's **Tokens** and **DESIGN.md** tabs.
3. **Author `ui-ast-v1` artboards.** Call `upsert_artboard` (`upsert-artboard --board <id> --file ast.json --x <n> --y <n> --width <n> --height <n> --title "<Title>"`).
   - Lay out multi-screen flows horizontally on a clean grid (for 390×844 mobile screens, space `x` by `450` px; leave `60` px gutters; align rows cleanly).
   - Reference board tokens via `var(--bg-canvas)`, `var(--accent)`, etc., and also include local `tokens` fallback entries in the AST if the artboard should preview identically standalone.
   - Use `layout.width: "fill"` / `"hug"` and flexbox/grid instead of fragile absolute positioning whenever possible.
   - Use built-in Lucide icon names (`type: "icon", props: { name: "search", size: 16 }`) from [references/ui-ast-schema.md](references/ui-ast-schema.md) instead of raw emoji placeholders.
4. **Extract reusable components & variants.** Define shared UI primitives (nav rails, cards, status pills, buttons, chat bubbles) in the AST's `components` map or promote them with `manage_components` (`component --action create_from_node | instantiate | upsert_variant | delete_variant`).
5. **Wire interactive prototype flows.** Set `link: "#frame=<targetArtboardId>"` (or `#view=<id>`, `#back`) on buttons, tabs, nav items, or cards so clicking in Present or Preview mode navigates smoothly across screens.
6. **Run the Visual QA & 1:1 Diff Loop (mandatory before finishing).**
   - Run `lint_design` (`lint-design --board <id> --mode ui-mock`) to catch overlapping frames, clipped bounds, or collisions.
   - Run `render_frame_preview` (`render-frame-preview --board <id> --artboard-id <id> --output preview.png`) and **visually inspect the PNG** with your image reader.
   - When recreating a real screenshot or app 1:1, run `compare_artboard_to_reference` (`diff-artboard --board <id> --artboard-id <id> --reference-element-id <imgId> --output diff.png` or `--reference-file <path>`). Inspect the returned `matchScore`, `quadrants` error hotspots, `palette` color delta, and the 3-panel diff heatmap PNG; iterate until matched.
   - Check for truncated text, cramped padding, low-contrast text, unintended scroll clipping, or misaligned icons. Fix via `patch_artboard_nodes` or `upsert_artboard` and re-render until clean.
7. **Export production code (when requested).** Call `export_artboard_code` (`export-artboard-code --board <id> --artboard-id <id> --format react-tailwind|html-css`).

## 3. Collaboration, Safety & Human-Edit Rules

- **Never overwrite human edits or locked nodes.** `patch_artboard_nodes` automatically preserves properties listed in `provenance.humanEditedProps` and refuses to mutate `provenance.lockedByUser` subtrees. Prefer `patch_artboard_nodes` over full `upsert_artboard` replacement on human-edited artboards.
- **Handle `version-conflict` cleanly.** If a concurrent write lands first, the call rejects with `version-conflict` and mutates nothing. Call `read_artboard` (`artboard read <board> <artboardId>`), reconcile, and retry with the fresh `version`/`rev`.
- **Use AI-run changelog replies.** Artboard, component, and transaction writes record revertible AI runs by default (`recordAiRun: true`). When responding to a human comment thread, pass `--reply-to-thread-id <threadId> --summary "<what changed and why>"` so Plenary posts a changelog reply with a one-click **Revert** button.
- **Pin spatial comments to exact sub-nodes.** Use `add_comment` (`add-comment --board <id> --element <artboardId> --node-id <astNodeId> --text "..."`) to attach review notes directly to a button, card, or header inside an artboard.

## 4. Choosing UIArtboards vs Native Canvas Elements

- **Use `UIArtboard`s (`upsert_artboard`)** for app screens, web pages, dashboards, design systems, component sheets, and any pixel-accurate UI mockup.
- **Use native elements (`add_elements`, `add_mermaid`, `add_note`, `add_link_card`)** for architecture diagrams, flowcharts, sticky-note brainstorms, section headers above artboard rows, and arrows connecting user flows between artboards.
  - Native draw/diagram text and shape/arrow labels support full formatting via `customData.textStyle`: `textAlign` (`left|center|right`), `verticalAlign` (`top|middle|bottom`), `weight` (`400|700`), `italic`, `underline`, `strikethrough`, `lineHeight`, `letterSpacing`, and `textColor`.

## 5. High-Frequency Gotchas

- **`add_comment` target parameter:** In MCP the param is `element` (CLI `--element`), not `elementId` or `onElement`.
- **`upsert_artboard` return field:** Returns `id` (the created/updated artboard element ID), not `artboardId`.
- **Safe CSS & wallpaper images in `ui-ast-v1`:** Strict CSS sanitization allows hex, `rgb()`/`rgba()`, `hsl()`/`hsla()`, allowlisted color names, `var(--token)`, `linear-gradient(...)`, `radial-gradient(...)`, `conic-gradient(...)`, `backdropBlur`, `filter`, `transform`, and `style.backgroundImage` (strictly `data:image/...` or authorized `blob:` — external `https://` URLs remain blocked for air-gap safety).
- **Use native control nodes for 1:1 UI:** Use `progress`, `slider`, `switch`, and `select` nodes instead of hand-stacking nested boxes.
- **Token names vs API tokens:** `manage_tokens` manages board **design tokens** (`--accent`, `--bg-canvas`, etc.) and `DESIGN.md`. `manage_api_tokens` (`api-token`) manages `pl_...` **authentication tokens**.
- **Container vs leaf nodes:** Only `artboard`, `box`, `grid`, `button`, `badge`, and `table` may have children (`parentId` pointing to them). `text`, `input`, `image`, `avatar`, `icon`, `divider`, `progress`, `slider`, `switch`, `select`, and `instance` are leaves.
- **Order keys:** Siblings sort lexicographically by `orderKey` (fractional index such as `"a0"`, `"a1"`, `"a2"`, `"a0V"`). Always provide unique, valid `orderKey` strings on non-root nodes so visual order is deterministic.
