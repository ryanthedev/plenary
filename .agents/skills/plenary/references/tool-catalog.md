# Plenary MCP v4 & CLI Tool Catalog

Every MCP tool in `scripts/plenary-mcp.js` (43 tools) has a matching command in `scripts/plenary-cli.js` (46 commands, including `login`, `logout`, `whoami`). Both kebab-case and snake_case work on the CLI.

## Discovery, Boards & Context

| MCP Tool | CLI Command | Purpose |
| --- | --- | --- |
| `list_boards` | `list-boards` | List boards visible to the authenticated user |
| `create_board` | `create-board` | Create a new board (`--title`, `--space`, `--member-role`) |
| `get_design_context` | `design-context` | Read `DESIGN.md`, design tokens, artboard outlines, and frames |
| `read_board` | `read-board` | Full snapshot of board elements, layers, settings, and comments |
| `read_diff` | `read-diff` | Incremental element/comment changes since `--since-seq` |
| `watch_events` | `watch-events` | Long-poll live board events (`comments`, `elements`, `settings`) |
| `list_frames` | `list-frames` | List all frames and artboards on a board |

## Live UIArtboards, Tokens & Components

| MCP Tool | CLI Command | Purpose |
| --- | --- | --- |
| `manage_tokens` | `manage-tokens` | Read or set board design tokens (`--tokens`) and `DESIGN.md` |
| `upsert_artboard` | `upsert-artboard` | Create or replace a live `ui-ast-v1` artboard + 2x HiDPI poster |
| `patch_artboard_nodes` | `patch-artboard-nodes` | Patch nodes/components/tokens without clobbering human edits |
| `read_artboard` | `artboard read` | Read one artboard's full AST, components, and `humanEditedProps` |
| `duplicate_artboard` | `artboard duplicate` | Clone an artboard beside the original (`--x`, `--y`, `--title`) |
| `manage_components` | `component` | `list`, `create_from_node`, `instantiate`, `upsert_variant`, `delete_variant` |
| `render_frame_preview` | `render-frame-preview` | Rasterize a frame or artboard to PNG (`--scale`, `--theme`, `--output`) |
| `compare_artboard_to_reference` | `diff-artboard` | Pixel-diff an artboard vs a reference screenshot (`matchScore`, quadrant hotspots, palette delta, 3-panel heatmap PNG) |
| `lint_design` | `lint-design` | Detect overlaps and layout defects (`--mode ui-mock\|diagram\|auto`) |
| `export_artboard_code` | `export-artboard-code` | Export `react-tailwind` or `html-css` from an artboard AST |

## Comments, AI Runs & Collaboration

| MCP Tool | CLI Command | Purpose |
| --- | --- | --- |
| `add_comment` | `add-comment` | Pin a thread or reply (`--element`, `--node-id`, `--thread`, `--text`) |
| `manage_comments` | `manage-comments` | `list`, `resolve`, `reopen`, `react`, `edit`, `delete`, `move` |
| `list_ai_runs` | `ai-runs` | List recorded AI runs for a board |
| `rollback_ai_run` | `rollback-ai-run` | 3-way merge revert of a recorded AI run |
| `manage_versions` | `manage-versions` | `list`, `create`, `get`, `delete`, `restore` board snapshots |
| `set_moderation` | `set-moderation` | Lock board or mute users |
| `create_share_link` | `create-share-link` | Mint a viewer/annotator/editor share link (optional passcode/expiry) |

## Native Vector Canvas, Diagrams & Media

| MCP Tool | CLI Command | Purpose |
| --- | --- | --- |
| `add_elements` | `add-elements` | Add shapes, arrows, frames, styled text (`customData.textStyle`) |
| `update_elements` | `update-elements` | Update existing native elements |
| `delete_elements` | `delete-elements` | Delete elements with optional base-version guards |
| `apply_board_transaction` | `apply-board-transaction` | Atomic multi-op add/update/delete + optional comment reply + AI run |
| `add_mermaid` | `add-mermaid` | Parse Mermaid flowchart into native shapes & connectors |
| `add_note` | `add-note` | Add a sticky note on the `notes` stream |
| `add_link_card` | `add-link-card` | Add a rich GitHub / Linear / Jira / Azure DevOps card |
| `upload_blob` | `upload-blob` | Upload PNG/JPEG/GIF/WebP/video/AST blob for board elements |
| `set_animation` | `set-animation` | Assign timeline presets (`fade`, `pop`, `slide-up`, `draw`, etc.) |
| `manage_layers` | `manage-layers` | `list`, `create`, `rename`, `toggle_visible`, `toggle_locked`, `reorder` |
| `manage_views` | `manage-views` | `list`, `create`, `delete` saved camera/layer views (`#view=`) |
| `check_layout` | `check-layout` | Geometry overlap check on native diagram elements |

## Workspace, Public API Tokens, Webhooks & Compliance

| MCP Tool | CLI Command | Purpose |
| --- | --- | --- |
| `manage_api_tokens` | `api-token` | `list`, `create`, `revoke` unified `pl_...` API tokens |
| `manage_webhooks` | `webhook` | `list`, `create`, `update`, `delete`, `test`, `deliveries` (tenant admin) |
| `manage_spaces` | `manage-spaces` | `list_home`, `create_area`, `create_space`, `trash_board`, `restore_board` |
| `manage_org` | `manage-org` | `list_members`, `add_member`, `remove_member`, `list_roles` |
| `get_audit` | `get-audit` | Read board or tenant audit log |
| `export_compliance_data` | `export-compliance-data` | Compliance export (`board` or `tenant` scope) |
| `gdpr_erase_user` | `gdpr-erase-user` | Irreversible GDPR user erasure (`--confirm`) |

## Public HTTP API Endpoints (`Authorization: Bearer pl_...`)

- `GET / POST /api/v1/tokens`, `DELETE /api/v1/tokens/:id` (`tokens:read`, `tokens:write`)
- `GET / POST /api/v1/webhooks`, `PATCH / DELETE /api/v1/webhooks/:id`, `POST .../test`, `GET .../deliveries` (`webhooks:read`, `webhooks:write`, tenant admin)
- `GET / POST /api/v1/boards/:id/ai-runs`, `POST /api/v1/boards/:id/ai-runs/:runId/revert` (`ai-runs:read`, `ai-runs:write`)
