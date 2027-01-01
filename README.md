# Plenary

**Plenary** is an open-source (Apache-2.0), self-hostable collaborative infinite canvas built with Bun, vanilla ESM JavaScript, and a strict hexagonal architecture — from a 5-minute single-node pilot to a multi-node high-availability cluster.

**[Try Plenary Live (`p5y.omni.ooo`)](https://p5y.omni.ooo)** · **[Interactive Showcase & Overview](https://ryan.upubli.sh/plenary/)** · **[GitHub Repository](https://github.com/ryanthedev/plenary)**

Presenters sketch diagrams, import Excalidraw/Draw.io/Mermaid scenes, animate multi-swimlane timelines, and run live presentations, while annotators and audiences collaborate in real time through isolated **board**, **notes**, and **comments (`records`)** streams.

---

## Capabilities

- **Infinite Canvas & Diagramming:** 12 core tools (`Select`, `Hand`, `Rectangle`, `Diamond`, `Ellipse`, `Arrow`, `Line`, `Pen`, `Text`, `Eraser`, `Frame`, `Laser`), Sticky Notes & Highlighter (`notes` stream), smart port-snapping connectors & elbow arrows, Mermaid flowchart import, Swimlane & Table builders, Rich Link Cards (GitHub, Linear, Jira, Azure DevOps), Media Embeds (YouTube, Figma, Google Docs/Sheets/Slides, Notion, PDF, video/image), Icon Packs (Kubernetes & Cloud), and `.excalidrawlib` support.
- **Animation, Frames & Present Mode:** `Draw` / `Animate` / `Present` modes, multi-swimlane NLE timeline with 25 presets, 7 easings, cue markers, `Reduced motion` support, Frames (`F`), Saved Views (`⌘J`), local Solo Layer, and deep links (`#frame=`, `#el=`, `#view=`).
- **Live Collaboration & Governance:** Real-time cursors, selections, live stroke previews, 8 emotes, Laser pointer (`K`), Lock Audience, spatial comment pins & threads, 5-tier access ladder (`Owner`, `Editor`, `Annotator`, `Commenter`, `Viewer`), Personal & Shared Spaces, Areas, 30-day Trash, Version History (up to 50 snapshots), Audit Logs, Custom Roles, Teams, and Offboarding.
- **Import & Export:** `.excalidraw`/`.json`, `.drawio`/`.xml`, PNG/JPEG/GIF/WebP (≤10 MB), MP4/WebM/QuickTime video with HTTP `Range` streaming (≤50 MB); export to `SVG`, `PNG`, `PDF / Print`, and `.excalidraw` (excluding private notes, comments, and cursors).
- **Mobile Web & PWA:** Chrome-on-iOS / touch ergonomics, 2-finger Undo / 3-finger Redo, Apple Pencil pressure + palm rejection, swipe bottom sheets, and Light & Dark themes (`Warm Studio Craft` / `Obsidian Studio`).
- **Enterprise Auth & Deployment:** Simultaneous multi-provider OIDC SSO (**Google Workspace**, **Microsoft Entra ID**, and **Generic OIDC**) plus local dev tokens; Single-Node mode (SQLite + local disk blobs) and HA Cluster mode (PostgreSQL + NATS + S3-compatible blobs + Prometheus `/metrics`).
- **Automation & AI Agents:** 46-command Agent CLI (`scripts/plenary-cli.js`) and 43-tool JSON-RPC 2.0 stdio MCP server (`scripts/plenary-mcp.js`).

---

## Quickstart ("Try it")

Requires [Bun](https://bun.sh) **1.4.4+** and one dependency install:

```sh
bun install --frozen-lockfile
```

Start a local single-node server with temporary SQLite storage and two dev users (no Postgres, NATS, or IdP account needed):

```sh
PORT=8099 PLENARY_DATA_DIR="$(mktemp -d)" \
PLENARY_DEV_TOKENS='{"dev-ada":{"name":"ada","role":"owner"},"dev-bo":{"name":"bo","role":"editor"}}' \
bun server/main.js
```

Open two browser tabs to collaborate live:

- **ada (owner):** <http://localhost:8099/?as=ada>
- **bo (editor):** <http://localhost:8099/?as=bo>

Without `?board=`, you land on **Home**: the starter dev board appears under *Your boards* for `ada` and *Shared with me* for `bo`. Without `?as=`, the sign-in page lists dev users as buttons (only when `HOST` and `PUBLIC_URL` are loopback, no OIDC provider is configured, and the token has no `admin`, `domain`, or `content` flags). Use `PORT=0` to pick an ephemeral free port, and check `GET /health` for readiness.

> **Note:** Dev tokens are strictly for local testing (`GET /auth/dev` is disabled automatically behind a non-loopback `PUBLIC_URL`, non-loopback `HOST`, or when OIDC is enabled).

---

## Architecture & Repository Layout

Plenary uses plain ESM JavaScript with TypeScript JSDoc checking (`jsconfig.json`, zero build step) organized in a hexagonal ports-and-adapters layout:

| Path | Role |
| --- | --- |
| `packages/core/` | 34 pure canvas, editor, geometry, rendering, animation, importer, and export modules (owned directly in Plenary) |
| `packages/protocol/` | 10 pure Protocol v1.1 modules: envelope/codec, client `Replica`, reference `Room` sequencer, presence, records, moderation, and ports |
| `server/main.js` | Composition root wiring SQLite or PostgreSQL + NATS, local disk or S3 blobs, Prometheus metrics, and multi-provider OIDC |
| `server/core/` | Gateway, room host, feed, blob access/reaper, trash sweep, tenancy, access/spaces/roles/move/offboard/versions, and admin services |
| `server/ports/` | Outbound & inbound port contracts (`auth`, `blobs`, `bus`, `entra-directory`, `idp`, `live-sources`, `metrics`, `registry`, `store`, `webhook-delivery`) |
| `server/adapters/` | `driving/` (HTTP, WS, Auth, Blobs, Metrics, Static), `driven/` (SQLite, PostgreSQL, NATS, S3, Disk, OIDC, Prometheus), and `support/` (codecs & DB schemas) |
| `web/` | Browser client served by the server (`index.html`, `main.js`, `style.css`, `home.css`, `styles/`, `ports/`, `core/`, `adapters/`) |
| `scripts/` | Agent CLI (`plenary-cli.js`), MCP server (`plenary-mcp.js`), `admin-bootstrap.js`, `cluster-rig.js`, `bench.js`, `clean.js` |
| `deploy/` | `Dockerfile`, single-node `compose.yml`, `docker-compose.enterprise.yml`, Helm chart (`deploy/helm/plenary/`), and backup/restore scripts |
| `test/` | Unit, protocol, server, auth, admin, web UI, architecture, purity, load, and deployment kit test suites (`bun test`) |
| `docs/` | End-user guide, OIDC & Enterprise ops handbooks, design system (`docs/design/DESIGN.md`), and benchmark report |

### Browser-Only Dev Sandbox

You can also run the canvas entirely in-browser via a `SharedWorker` without starting the Node/Bun server (using any static file server, not `file://`):

```sh
python3 -m http.server 0 --bind 127.0.0.1
```

Open `/web/dev-main.html?board=demo&as=ada` (or `bo`, `cy`, `di`, `ed`, `fi`). Note that `server/main.js` intentionally blocks `web/dev*.html` in server mode.

---

## Multi-Provider SSO & Tenant Bootstrap

Plenary supports configuring **Google Workspace**, **Microsoft Entra ID**, and **Generic OIDC** simultaneously (or any single provider). Configured providers are listed by `GET /auth/providers` and selected via `GET /auth/login?provider=google|microsoft|oidc`, sharing a single `OIDC_REDIRECT_URI`:

- **Google Workspace:** `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`
- **Microsoft Entra ID:** `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`, `MICROSOFT_TENANT_ID` (`common` default, `organizations`, `consumers`, or tenant GUID)
- **Generic OIDC (Okta, Keycloak, Authentik, Pocket ID, Auth0, etc.):** `OIDC_ISSUER_URL`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`
- **Verified email & org auto-provisioning:** `PLENARY_TRUST_VERIFIED_EMAIL` and `PLENARY_AUTO_PROVISION_DOMAIN_ORGS` (on by default for verified corporate `google:` and `microsoft:` domains)

To bootstrap a tenant's initial admin or content-tier holders via CLI (idempotent):

```sh
bun scripts/admin-bootstrap.js --domain acme.com --admin alice@acme.com
```

See [`docs/self-hosting-oidc.md`](docs/self-hosting-oidc.md) for provider recipes, group gating, and security guarantees.

---

## Self-Hosting & Production Deployment

- **Single-Node Docker Compose:** SQLite (`plenary.db`, `registry.db`) + local-disk blobs (`PLENARY_DATA_DIR=/data`) via `deploy/compose.yml`.
- **Enterprise HA Compose:** Plenary + PostgreSQL 17 + NATS + Caddy automatic HTTPS via `deploy/docker-compose.enterprise.yml`.
- **Kubernetes Helm Chart:** `deploy/helm/plenary/` supporting `mode=single` and `mode=ha` (PostgreSQL `DATABASE_URL`, NATS `NATS_URL`, S3-compatible blobs `S3_ENDPOINT` + `S3_*`, `PodDisruptionBudget`, non-root read-only rootfs).
- **Observability:** Set `PLENARY_METRICS_TOKEN` (≥16 chars) to expose Prometheus metrics at `GET /metrics` (Bearer-authenticated; `404` when unset).

See [`docs/enterprise-hosting.md`](docs/enterprise-hosting.md) and [`deploy/README.md`](deploy/README.md) for step-by-step runbooks, backups, and air-gap checklists.

---

## Agent CLI & MCP Server

Plenary ships a 46-command Agent CLI and a 43-tool JSON-RPC 2.0 stdio MCP server speaking HTTP Admin API + Protocol v1.1 WebSockets, including `apply_board_transaction`, `manage_comments`, `read_diff`, `watch_events`, `upload_blob`, and the v4 artboard & design tools (`upsert_artboard`, `patch_artboard_nodes`, `render_frame_preview`, `compare_artboard_to_reference`, `manage_tokens`, `lint_design`, `rollback_ai_run`, `export_artboard_code`, and the tools [listed below](#mcp-v4-tools)):

```sh
# Agent CLI
PLENARY_URL=http://localhost:8099 PLENARY_TOKEN=dev-ada \
  bun scripts/plenary-cli.js list-boards

# Stdio MCP server
PLENARY_URL=http://localhost:8099 PLENARY_TOKEN=dev-ada \
  bun scripts/plenary-mcp.js
```

> **Artboard Rasterization (Chromium Requirement):** `render_frame_preview` and poster generation in `upsert_artboard` / `patch_artboard_nodes` (when `posterBytes` / `posterBase64` is not supplied), and every `manage_components` change, require a local Google Chrome or Chromium binary, launched air-gapped with no network access. Plenary auto-detects standard macOS/Linux Chrome/Chromium paths, or you can point to a specific binary with `PLENARY_CHROMIUM_BIN=/path/to/chrome`.

### Live UIArtboards

An artboard is one image element on the board. It points to a `ui-ast-v1` document (a tree of UI nodes, stored by its SHA-256) and to a poster image of it. People edit it on the canvas in the Design Inspector; agents edit it with `upsert_artboard`, `patch_artboard_nodes` and `manage_components`.

- **Agents don't overwrite people.** A patch leaves text and properties a person edited, and nodes a person locked, as they are.
- **Agents don't overwrite each other.** If another change to the artboard gets there first, the call fails with `version-conflict` and changes nothing. Read the artboard again and retry.
- **Every change can be reverted.** Artboard, component and transaction changes are recorded as AI runs unless `recordAiRun` is `false`. Pass `replyToThreadId` and `summary` to post a changelog reply with a **Revert** button in a comment thread. If a run can't be recorded, the change stands and the result says so in `aiRunError`.
- **Posters are drawn at 2x**, or less for very large artboards, to stay within 8192 px a side and 16.7 million pixels, but never below 1x. An artboard with more pixels than that at 1x is drawn at 1x. `render_frame_preview` draws at 1x unless you pass `scale`.

Two settings for the server and the rasterizer:

| Variable | Where | Meaning |
| --- | --- | --- |
| `PLENARY_SANDBOX_ORIGIN` | server | A separate bare HTTPS origin (or `http://localhost:<port>`) that serves the artboard sandbox page, so artboard content runs isolated from the app. Optional. |
| `PLENARY_RASTER_CONCURRENCY` | CLI, MCP server | How many Chromium processes may run at once in one CLI or MCP process (default `2`). Further renders wait their turn. |

**Headless Chromium on Linux** draws only with installed fonts, and minimal images have none. On Debian or Ubuntu:

```sh
apt-get install -y chromium fonts-liberation fonts-noto-core fonts-noto-color-emoji   # add fonts-noto-cjk for Chinese, Japanese and Korean
```

On Ubuntu, `chromium` is a snap. Snap Chromium can't read `/tmp`, so its temporary files go in `$HOME/snap/chromium/common/`, and `HOME` must be set.

### Design Tokens and `DESIGN.md`

A board can carry design tokens (CSS custom properties such as `--brand`, or nested groups) and a `DESIGN.md` text with the rules for using them. Artboards on the board can use the tokens as `var(--brand)`.

```sh
bun scripts/plenary-cli.js manage-tokens --board <id> --action set \
  --tokens '{"--brand":"#3366ff"}' --design-md-file DESIGN.md
bun scripts/plenary-cli.js design-context --board <id>
```

`design-context` (`get_design_context`) returns both, with an outline of every artboard and the named frames: start there before designing. `manage_tokens` is for design tokens; API tokens are `manage_api_tokens`.

### MCP v4 tools

| MCP tool | CLI command | What it does |
| --- | --- | --- |
| `upsert_artboard` | `upsert-artboard` | Create an artboard, or replace its document |
| `patch_artboard_nodes` | `patch-artboard-nodes` | Change some nodes, components, variants or tokens |
| `read_artboard` | `artboard read` | Read one artboard: document, components, and nodes people edited |
| `duplicate_artboard` | `artboard duplicate` | Copy an artboard beside the original |
| `manage_components` | `component` | List, create and instantiate components; edit variants |
| `get_design_context` | `design-context` | Read `DESIGN.md`, tokens, artboards and frames |
| `manage_tokens` | `manage-tokens` | Read or set design tokens and `DESIGN.md` |
| `render_frame_preview` | `render-frame-preview` | Render a frame or artboard to an image |
| `compare_artboard_to_reference` | `diff-artboard` | Pixel-diff an artboard against a reference screenshot with heatmap and palette deltas |
| `lint_design` | `lint-design` | Find overlaps and layout problems |
| `export_artboard_code` | `export-artboard-code` | Export React + Tailwind or HTML + CSS |
| `list_ai_runs` | `ai-runs` | List recorded AI runs |
| `rollback_ai_run` | `rollback-ai-run` | Revert an AI run |
| `manage_api_tokens` | `api-token` | List, create and revoke API tokens |
| `manage_webhooks` | `webhook` | Manage and test webhooks, and read their deliveries |

An invalid document is refused with every problem in `details.errors`, along with the allowed node types and keys.

### Public API

The CLI and MCP server call these for you; they also work with any HTTP client and an `Authorization: Bearer pl_...` header.

| Endpoint | Methods | Scopes |
| --- | --- | --- |
| `/api/v1/tokens`, `/api/v1/tokens/:id` | `GET`, `POST`; `DELETE` | `tokens:read`, `tokens:write` |
| `/api/v1/webhooks`, `/api/v1/webhooks/:id` (also `/test`, `/deliveries`) | `GET`, `POST`; `PATCH`, `DELETE` | `webhooks:read`, `webhooks:write` |
| `/api/v1/boards/:id/ai-runs` (also `/:runId/revert`) | `GET`, `POST` | `ai-runs:read`, `ai-runs:write` |

```sh
# The token is shown once, here. A pl_... token also works as PLENARY_TOKEN.
bun scripts/plenary-cli.js api-token create --name ci --scopes boards:write,ai-runs:read,ai-runs:write

# Use another token for /api/v1 only: --api-token, or PLENARY_API_TOKEN
bun scripts/plenary-cli.js ai-runs --board <id> --limit 20 --api-token "$CI_TOKEN"

# --url is the Plenary server, so a webhook's target is --webhook-url. The secret is shown once.
bun scripts/plenary-cli.js webhook create --webhook-url https://example.com/hook --events board.changed,comment.added
```

Webhooks are for tenant admins. See [`docs/enterprise-hosting.md`](docs/enterprise-hosting.md#6-public-api-tokens--webhooks) for permissions, limits and delivery rules.

---

## Development & Verification

```sh
# Full test suite (Postgres/NATS/S3 contract tests auto-skip unless DATABASE_URL/NATS_URL/S3_* are set)
bun test

# Static typecheck (TypeScript over ESM + JSDoc via jsconfig.json)
bun run typecheck

# 3-node cluster integration test (Docker/Podman)
bun run test:compose

# Multi-node local rig / cluster tests
bun run test:cluster

# Dry-run cleanup of scratch test/load/rig directories
bun run clean
```

---

## Documentation

- **Live Instance:** <https://p5y.omni.ooo>
- **Interactive Showcase & Feature Overview:** <https://ryan.upubli.sh/plenary/>
- **End-User Guide:** [`docs/user-guide.md`](docs/user-guide.md)
- **OIDC, Google & Microsoft Entra ID Setup:** [`docs/self-hosting-oidc.md`](docs/self-hosting-oidc.md)
- **Enterprise Self-Hosting & Operations Handbook:** [`docs/enterprise-hosting.md`](docs/enterprise-hosting.md)
- **Visual & UX Design System:** [`docs/design/DESIGN.md`](docs/design/DESIGN.md)
- **Container & Release Packaging:** [`deploy/README.md`](deploy/README.md)
- **Wire Protocol Specification (v1.1):** [`PROTOCOL.md`](PROTOCOL.md)
- **Performance Benchmarks:** [`docs/benchmarks/report.md`](docs/benchmarks/report.md)
- **License:** Apache-2.0 — see [`LICENSE`](LICENSE)
