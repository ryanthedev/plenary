#!/usr/bin/env bun
// @ts-check
// Plenary MCP Server v4 (JSON-RPC 2.0 over stdio).
// Exposes Plenary HTTP Admin API & Protocol v1.1 board operations as 42 MCP tools.
// Never writes non-JSON-RPC output to stdout; diagnostics go to stderr only.

import { ICONS } from "../packages/core/icon-registry.js";
import { NODE_TYPES } from "../packages/core/ui-ast.js";
import { BoardSessionPool, createPlenaryClient, PlenaryError, resolveCredentials } from "./plenary-client.js";

export const MCP_PROTOCOL_VERSION = "2024-11-05";
export const SUPPORTED_PROTOCOL_VERSIONS = new Set(["2024-11-05", "2025-03-26", "2025-06-18"]);
export const SERVER_INFO = { name: "plenary-mcp", version: "0.4.0" };
export const MAX_LINE_BYTES = 16 * 1024 * 1024; // 16 MiB cap on a single JSON-RPC line

const ANIM_SCHEMA = {
  type: "object",
  properties: {
    preset: { type: "string", description: "Animation preset name (e.g. fade, pop, slide-up, draw, pulse, bounce-in)." },
    start: { type: "number", minimum: 0, description: "Start time in milliseconds (default 0)." },
    duration: { type: "number", exclusiveMinimum: 0, description: "Duration in milliseconds." },
    easing: { type: "string", description: "Optional easing name (linear, ease-in, ease-out, ease-in-out, back-out, spring, bounce)." },
    loop: { type: "boolean", description: "Optional loop flag." },
  },
  required: ["preset"],
};

const BINDING_SCHEMA = {
  type: ["object", "null"],
  properties: {
    elementId: { type: "string", description: "Target element ID to bind to." },
    focus: { type: "number", description: "Optional focus offset in [-100, 100] (default 0)." },
    gap: { type: "number", minimum: 0, description: "Optional gap in pixels (default 6)." },
    fixedPoint: {
      type: ["array", "null"],
      items: { type: "number" },
      minItems: 2,
      maxItems: 2,
      description: "Optional normalized anchor point [fx, fy].",
    },
    side: { type: "string", enum: ["top", "right", "bottom", "left"] },
  },
  required: ["elementId"],
};

const CROP_SCHEMA = {
  type: ["object", "null"],
  properties: {
    x: { type: "number", minimum: 0 },
    y: { type: "number", minimum: 0 },
    width: { type: "number", exclusiveMinimum: 0 },
    height: { type: "number", exclusiveMinimum: 0 },
    naturalWidth: { type: "number", exclusiveMinimum: 0 },
    naturalHeight: { type: "number", exclusiveMinimum: 0 },
  },
  required: ["x", "y", "width", "height"],
};

const AI_RUN_PROPERTIES = {
  recordAiRun: {
    oneOf: [
      { type: "boolean" },
      {
        type: "object",
        properties: {
          summary: { type: "string" },
          triggerThreadId: { type: "string" },
        },
        additionalProperties: false,
      },
    ],
    description: "Record this change as an AI run people can revert (default true). Only false turns it off; an object sets its summary and triggerThreadId.",
  },
  triggerThreadId: { type: "string", description: "Optional comment thread ID that triggered this AI run (default: replyToThreadId)." },
  summary: { type: "string", description: "What changed and why, for the AI run and the changelog reply." },
  replyToThreadId: { type: "string", description: "Optional comment thread ID: posts the summary there as a changelog reply, with a Revert button for the recorded run." },
};

const POSTER_PROPERTY = {
  type: "string",
  description: "Optional base64-encoded PNG/JPEG/GIF/WebP poster image (skips headless rasterization when supplied).",
};

const CSS_SIZE = { type: ["number", "string"], description: "A number (px) or a CSS length, e.g. \"1.5rem\"." };
const UI_SIZING = {
  description: "\"hug\" (fit the content), \"fill\" (take the space left), a number (px), or a CssLength string such as \"50%\" or \"20rem\".",
  anyOf: [{ type: "string" }, { type: "number" }],
};
const BORDER_SIDE_SCHEMA = {
  type: "object",
  properties: {
    width: CSS_SIZE,
    style: { type: "string", enum: ["solid", "dashed", "dotted", "double", "none"] },
    color: { type: "string" },
  },
};
const UI_LAYOUT_SCHEMA = {
  type: "object",
  description: "Flow and size. Also rowGap, columnGap, columns, rows, alignSelf, minWidth, maxWidth, minHeight, maxHeight, position (relative | absolute), top, right, bottom, left, zIndex, overflow.",
  properties: {
    display: { type: "string", enum: ["flex", "grid", "block", "inline-flex"] },
    direction: { type: "string", enum: ["row", "column", "row-reverse", "column-reverse"] },
    gap: CSS_SIZE,
    padding: { description: "A number or CSS length, or { top, right, bottom, left }.", type: ["number", "string", "object"] },
    align: { type: "string", enum: ["start", "center", "end", "stretch", "baseline"] },
    justify: { type: "string", enum: ["start", "center", "end", "between", "around", "evenly", "stretch"] },
    width: UI_SIZING,
    height: UI_SIZING,
  },
};
const UI_STYLE_SCHEMA = {
  type: "object",
  description: "Paint. Colors are hex, rgb(), hsl(), a basic name, or var(--token).",
  properties: {
    fill: { type: ["string", "object"], description: "A color, or { type: \"linear-gradient\", angle?, stops: [{ color, position? }] }." },
    background: { type: ["string", "object"], description: "As fill." },
    color: { type: "string", description: "Text and icon color." },
    border: {
      description: "One { width, style, color } for all sides, or per side { top?, right?, bottom?, left? }, each { width, style, color }.",
      type: "object",
      properties: {
        ...BORDER_SIDE_SCHEMA.properties,
        top: BORDER_SIDE_SCHEMA,
        right: BORDER_SIDE_SCHEMA,
        bottom: BORDER_SIDE_SCHEMA,
        left: BORDER_SIDE_SCHEMA,
      },
    },
    radius: { type: ["number", "string", "object"], description: "A number or CSS length, or { topLeft, topRight, bottomRight, bottomLeft }." },
    shadows: {
      type: "array",
      items: {
        type: "object",
        properties: {
          type: { type: "string", enum: ["drop", "inner"] },
          x: { type: "number" },
          y: { type: "number" },
          blur: { type: "number", minimum: 0 },
          spread: { type: "number" },
          color: { type: "string" },
        },
        required: ["x", "y", "color"],
      },
    },
    opacity: { type: "number", minimum: 0, maximum: 1 },
    typography: {
      type: "object",
      properties: {
        fontFamily: { type: "string" },
        weight: { type: ["number", "string"], description: "100-900, normal, or bold." },
        size: CSS_SIZE,
        lineHeight: { type: ["number", "string"], description: "A number is a multiple of the size." },
        letterSpacing: CSS_SIZE,
        align: { type: "string", enum: ["left", "center", "right", "justify"] },
        ellipsis: { type: "boolean" },
        transform: { type: "string", enum: ["none", "uppercase", "lowercase", "capitalize"] },
        decoration: { type: "string", enum: ["none", "underline", "line-through"] },
      },
    },
  },
};
const UI_NODE_SCHEMA = {
  type: "object",
  properties: {
    id: { type: "string" },
    type: { type: "string", enum: [...NODE_TYPES] },
    parentId: { type: ["string", "null"], description: "The parent node's id; null for the root only. Parents: artboard, box, grid, button, badge, table." },
    orderKey: { type: "string", description: "Siblings sort by this fractional index, e.g. \"a0\", \"a1\", or \"a0V\" between them." },
    name: { type: "string" },
    slot: { type: "string", description: "A name that component variants and instance overrides can target." },
    text: { type: "string", description: "The words of a text, button or badge node." },
    props: {
      type: "object",
      description:
        "By type: artboard/box/grid/text { tag }; button { disabled, variant }; input { placeholder, value, inputType, disabled, label }; "
        + "image { src, alt, objectFit }; avatar { src, alt, initials, size }; badge { variant }; divider { orientation }; "
        + "table { columns: string[], rows: string[][], caption, striped }; "
        + "icon { name, size, strokeWidth } with props.name a Lucide icon (or path/paths with your own SVG path data). "
        + `Lucide names: ${Object.keys(ICONS).join(", ")}.`,
    },
    layout: UI_LAYOUT_SCHEMA,
    style: UI_STYLE_SCHEMA,
    link: { type: ["string", "object"], description: "https:// URL, #frame=<id>, #view=<id>, #back, or { href, label }." },
    componentId: { type: "string", description: "For type \"instance\": the component it shows." },
    variant: { type: "string", description: "For type \"instance\": the component variant." },
    overrides: { type: "object", description: "For type \"instance\": { <node id or slot>: { text?, style?, layout?, visible?, props?, link? } }." },
  },
};
const UI_AST_SUMMARY =
  `Node types: ${NODE_TYPES.join(", ")}. `
  + "Sizing (layout.width / layout.height): \"hug\" | \"fill\" | number | CssLength. "
  + "style.typography is { fontFamily, weight, size, lineHeight, letterSpacing, align }, style.border is { width, style, color } or per side, "
  + "style.shadows is [{ x, y, blur, spread, color }]. An icon node takes a named Lucide icon in props.name. "
  + "Invalid input returns details.errors with the allowed types and keys.";

const SPOT_SCHEMA = {
  type: "object",
  properties: {
    x: { type: "number", minimum: 0, maximum: 1 },
    y: { type: "number", minimum: 0, maximum: 1 },
  },
  required: ["x", "y"],
  additionalProperties: false,
};

export const TOOLS = [
  {
    name: "list_boards",
    description: "List all Plenary boards accessible to the authenticated user in their tenant.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "create_board",
    description: "Create a new Plenary board in the authenticated user's tenant (requires tenant admin).",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Optional board title (max 200 chars)." },
        memberRole: {
          type: ["string", "null"],
          enum: ["editor", "annotator", "commenter", "viewer", null],
          description: "Default role for workspace members (default 'viewer'; null for no automatic access).",
        },
        space: { type: "string", description: "Optional Space ID to create the board in." },
        tenant: { type: "string", description: "Optional Tenant ID." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "create_share_link",
    description: "Create a share link for a Plenary board with a specified role, optional expiry, optional passcode (4..128 chars), and optional noDownload policy.",
    inputSchema: {
      type: "object",
      properties: {
        board: { type: "string", description: "Target board ID." },
        role: {
          type: "string",
          enum: ["editor", "annotator", "viewer"],
          description: "Role granted by the share link (default 'viewer').",
        },
        expiresAt: {
          type: ["number", "null"],
          description: "Optional expiry timestamp in Unix epoch milliseconds.",
        },
        passcode: {
          type: ["string", "null"],
          minLength: 4,
          maxLength: 128,
          description: "Optional passcode (4..128 chars) required to redeem the share link.",
        },
        noDownload: {
          type: "boolean",
          description: "When true, disables export/download for viewers redeeming this link.",
        },
      },
      required: ["board"],
      additionalProperties: false,
    },
  },
  {
    name: "get_audit",
    description: "Retrieve audit log events for a specific board or for the whole tenant (tenant admin).",
    inputSchema: {
      type: "object",
      properties: {
        board: { type: "string", description: "Board ID to query. Omit (or set scope='tenant') for tenant-wide audit." },
        scope: { type: "string", enum: ["board", "tenant"], description: "Query /boards/:board/audit or /admin/audit." },
        limit: { type: "integer", minimum: 1, maximum: 200, description: "Max events to return (default 50, max 200)." },
        before: { type: "string", description: "Pagination cursor (nextBefore from a previous response)." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "read_board",
    description: "Connect to a Plenary board over Protocol v1.1 WebSocket, sync its state, and return elements, notes, and comment threads.",
    inputSchema: {
      type: "object",
      properties: {
        board: { type: "string", description: "Board ID to read." },
      },
      required: ["board"],
      additionalProperties: false,
    },
  },
  {
    name: "check_layout",
    description: "Deterministically audit a board and its notes for overlapping shapes, sticky notes covering board shapes, overlapping sibling frames, overflowing box/note text, arrows cutting through unrelated boxes, and literal escaped '\\n' strings. Returns exact element IDs, overlap rects, and concrete non-overlapping coordinate suggestions.",
    inputSchema: {
      type: "object",
      properties: {
        board: { type: "string", description: "Board ID to audit." },
        minOverlapPx: { type: "number", description: "Minimum overlap in scene px on both axes to flag (default 4)." },
        maxClashes: { type: "number", description: "Maximum clash entries to return (default 100)." },
      },
      required: ["board"],
      additionalProperties: false,
    },
  },
  {
    name: "add_elements",
    description: "Add one or more canvas elements (rectangle, ellipse, diamond, text, arrow, line, frame, freedraw, image, video) to a board via Protocol v1.1 WebSocket. Supports frameId, z, groupIds, allowlisted customData (style, frame, autoLayout, layoutChild, vectorPath, artboard, effects, provenance, meta), layer, anim, startBinding/endBinding, containerId (for bound text labels), fileId (for image/video), and crop; automatically chunks large batches into ≤512 KB ops.",
    inputSchema: {
      type: "object",
      properties: {
        board: { type: "string", description: "Board ID to modify." },
        stream: { type: "string", enum: ["board", "notes"], description: "Target element stream (default 'board')." },
        elements: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              type: { type: "string", description: "Element type: rectangle, ellipse, diamond, text, arrow, line, frame, freedraw, image, video." },
              x: { type: "number" },
              y: { type: "number" },
              width: { type: "number" },
              height: { type: "number" },
              text: { type: "string" },
              link: { type: ["string", "null"], description: "Set a strict http:// or https:// link on standalone text, a shape, line, drawing or image. Use #frame=<id>, #view=<id> or #back on standalone text, shapes and frames for same-board navigation. Pass null to clear. Use add_link_card for a rich provider card." },
              containerId: { type: ["string", "null"], description: "For text elements, ID of the host container (rectangle, ellipse, diamond, arrow, or line) in this batch or already on the board; boundElements is reconciled automatically." },
              frameId: { type: ["string", "null"], description: "Optional enclosing frame ID (or null)." },
              groupIds: { type: "array", items: { type: "string" }, description: "Optional group IDs." },
              z: { type: "number", description: "Optional z-order stored in customData.z." },
              customData: { type: "object", description: "Optional allowlisted customData keys (style, frame, autoLayout, layoutChild, vectorPath, artboard, effects, provenance, meta)." },
              fileId: { type: "string", description: "40 lowercase hex SHA-1 blob id (required for image and video elements)." },
              mimeType: { type: "string", enum: ["video/mp4", "video/webm", "video/quicktime"], description: "Video MIME type." },
              loop: { type: "boolean" },
              muted: { type: "boolean" },
              autoplay: { type: "boolean" },
              posterDataUrl: { type: ["string", "null"] },
              name: { type: ["string", "null"] },
              strokeColor: { type: "string" },
              backgroundColor: { type: "string" },
              layer: { type: "string", description: "Target layer ID stored in customData.layer (default 'base')." },
              anim: ANIM_SCHEMA,
              startBinding: BINDING_SCHEMA,
              endBinding: BINDING_SCHEMA,
              crop: CROP_SCHEMA,
            },
          },
          description: "Array of element specifications to create.",
        },
      },
      required: ["board", "elements"],
      additionalProperties: false,
    },
  },
  {
    name: "add_mermaid",
    description: "Parse a Mermaid flowchart (graph/flowchart TD|LR|BT|RL) into laid-out board elements and add them to a Plenary board over Protocol v1.1 WebSocket.",
    inputSchema: {
      type: "object",
      properties: {
        board: { type: "string", description: "Board ID to add the diagram to." },
        source: { type: "string", description: "Mermaid flowchart source (e.g. 'flowchart LR\\n  A[Start] --> B[End]')." },
        origin: {
          type: "object",
          properties: { x: { type: "number" }, y: { type: "number" } },
          description: "Optional top-left scene coordinates { x, y } for placing the diagram.",
        },
        layer: { type: "string", description: "Optional target layer id (default 'base')." },
        elbow: { type: "boolean", description: "Use orthogonal elbow arrows when true." },
      },
      required: ["board", "source"],
      additionalProperties: false,
    },
  },
  {
    name: "add_note",
    description: "Add a sticky note (filled rectangle with bound text) to a board's notes stream via Protocol v1.1 WebSocket.",
    inputSchema: {
      type: "object",
      properties: {
        board: { type: "string", description: "Board ID to annotate." },
        text: { type: "string", description: "Sticky note text content." },
        x: { type: "number", description: "X coordinate on the canvas (default 0)." },
        y: { type: "number", description: "Y coordinate on the canvas (default 0)." },
        width: { type: "number", description: "Sticky note width (default 200)." },
        height: { type: "number", description: "Sticky note height (default 140)." },
        backgroundColor: { type: "string", description: "Fill color hex (default '#fef08a')." },
        strokeColor: { type: "string", description: "Stroke color hex (default '#1e1e1e')." },
      },
      required: ["board", "text"],
      additionalProperties: false,
    },
  },
  {
    name: "add_comment",
    description: "Create a new comment thread (anchored to a point or element) or reply to an existing thread on a board's records stream via Protocol v1.1 WebSocket.",
    inputSchema: {
      type: "object",
      properties: {
        board: { type: "string", description: "Board ID to comment on." },
        text: { type: "string", description: "Comment text." },
        x: { type: "number", description: "Anchor X coordinate (default 0)." },
        y: { type: "number", description: "Anchor Y coordinate (default 0)." },
        thread: { type: "string", description: "Existing thread ID to reply to. Omit to start a new thread." },
        element: { type: "string", description: "Optional element ID to anchor a new thread to." },
        stream: { type: "string", enum: ["board", "notes"], description: "Stream of the anchored element (default 'board')." },
        spot: { ...SPOT_SCHEMA, description: "Optional normalized anchor spot { x, y } in [0, 1] (element anchors only)." },
        nodeId: { type: "string", description: "Optional UI-AST sub-node ID within an anchored board element (board-stream element anchors only)." },
      },
      required: ["board", "text"],
      additionalProperties: false,
    },
  },
  {
    name: "update_elements",
    description: "Patch existing elements on a board by id with optional per-element baseVersion optimistic concurrency guard (checks synced board version on connect and returns a structured version-conflict error on stale reads; also moves/re-layers bound text labels with their host shape).",
    inputSchema: {
      type: "object",
      properties: {
        board: { type: "string", description: "Board ID to modify." },
        stream: { type: "string", enum: ["board", "notes"], description: "Target element stream (default 'board')." },
        updates: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            properties: {
              id: { type: "string", description: "ID of the existing element to patch." },
              baseVersion: { type: "integer", minimum: 0, description: "Optional expected element version for optimistic concurrency control." },
              x: { type: "number" },
              y: { type: "number" },
              width: { type: "number" },
              height: { type: "number" },
              angle: { type: "number" },
              strokeColor: { type: "string" },
              backgroundColor: { type: "string" },
              fillStyle: { type: "string" },
              strokeStyle: { type: "string" },
              strokeWidth: { type: "number" },
              roughness: { type: "number" },
              opacity: { type: "number" },
              locked: { type: "boolean" },
              link: { type: ["string", "null"], description: "Set a strict http:// or https:// link on standalone text, a shape, line, drawing or image. Use #frame=<id>, #view=<id> or #back on standalone text, shapes and frames for same-board navigation. Pass null to clear. Use add_link_card for a rich provider card." },
              frameId: { type: ["string", "null"] },
              groupIds: { type: "array", items: { type: "string" } },
              customData: { type: "object", description: "Allowlisted customData patch merged per key (null removes a key)." },
              mimeType: { type: "string", enum: ["video/mp4", "video/webm", "video/quicktime"] },
              loop: { type: "boolean" },
              muted: { type: "boolean" },
              autoplay: { type: "boolean" },
              posterDataUrl: { type: ["string", "null"] },
              text: { type: "string" },
              name: { type: ["string", "null"] },
              layer: { type: "string" },
              z: { type: "number" },
              anim: { oneOf: [ANIM_SCHEMA, { type: "null" }] },
              startBinding: BINDING_SCHEMA,
              endBinding: BINDING_SCHEMA,
              crop: CROP_SCHEMA,
            },
            required: ["id"],
          },
          description: "Array of element patch objects.",
        },
      },
      required: ["board", "updates"],
      additionalProperties: false,
    },
  },
  {
    name: "delete_elements",
    description: "Soft-delete (isDeleted: true) one or more elements by id (cascading to bound text labels and clearing bindings on attached arrows) with optional per-element baseVersion optimistic concurrency guard against stale reads.",
    inputSchema: {
      type: "object",
      properties: {
        board: { type: "string", description: "Board ID to modify." },
        stream: { type: "string", enum: ["board", "notes"], description: "Target element stream (default 'board')." },
        ids: {
          type: "array",
          minItems: 1,
          items: {
            oneOf: [
              { type: "string" },
              {
                type: "object",
                properties: {
                  id: { type: "string" },
                  baseVersion: { type: "integer", minimum: 0 },
                },
                required: ["id"],
              },
            ],
          },
          description: "Array of element IDs (or { id, baseVersion } objects) to soft-delete.",
        },
        baseVersions: {
          type: "object",
          additionalProperties: { type: "integer", minimum: 0 },
          description: "Optional map of elementId -> expected version for optimistic concurrency control.",
        },
      },
      required: ["board", "ids"],
      additionalProperties: false,
    },
  },
  {
    name: "set_animation",
    description: "Set or clear customData.anim (preset, start, duration, easing, loop) on one or more elements on a board.",
    inputSchema: {
      type: "object",
      properties: {
        board: { type: "string", description: "Board ID to modify." },
        stream: { type: "string", enum: ["board", "notes"], description: "Target element stream (default 'board')." },
        ids: {
          type: "array",
          minItems: 1,
          items: { type: "string" },
          description: "Array of element IDs to animate (or clear animation from).",
        },
        anim: {
          oneOf: [ANIM_SCHEMA, { type: "null" }],
          description: "Animation spec { preset, start, duration, easing?, loop? }, or null to clear animation.",
        },
        baseVersions: {
          type: "object",
          additionalProperties: { type: "integer", minimum: 0 },
          description: "Optional map of elementId -> expected version.",
        },
      },
      required: ["board", "ids", "anim"],
      additionalProperties: false,
    },
  },
  {
    name: "manage_layers",
    description: "List, create, rename, toggle visibility, toggle lock, or reorder board layers in appState.herdr.layers.",
    inputSchema: {
      type: "object",
      properties: {
        board: { type: "string", description: "Board ID." },
        action: {
          type: "string",
          enum: ["list", "create", "rename", "toggle_visible", "toggle_locked", "reorder"],
          description: "Layer management action to perform.",
        },
        id: { type: "string", description: "Layer ID (optional for create; required for rename, toggle_visible, toggle_locked)." },
        name: { type: "string", description: "Layer display name (required for create and rename, max 200 chars)." },
        visible: { type: "boolean", description: "Explicit visibility (optional for create and toggle_visible)." },
        locked: { type: "boolean", description: "Explicit lock state (optional for create and toggle_locked)." },
        opacity: { type: "number", minimum: 0, maximum: 100, description: "Layer opacity 0..100 (optional for create, default 100)." },
        order: {
          type: "array",
          items: { type: "string" },
          description: "Full permutation of existing layer IDs (required for reorder).",
        },
      },
      required: ["board", "action"],
      additionalProperties: false,
    },
  },
  {
    name: "add_link_card",
    description: "Add a rich link card (a 340x112 provider-styled card with title, key pill, subtitle, URL footer, and an open badge) to a board via Protocol v1.1 WebSocket. Supported providers only: GitHub issues, PRs, discussions, and files (https://github.com/<owner>/<repo>/blob/<ref>/<path> with optional #L21 or #L21-L40 line anchor; the card shows the filename and lines and keeps the exact URL); Linear issues; Jira issues; Azure DevOps work items, PRs, repos, and boards. Fails with bad-request for a non-strict https URL or an unsupported provider/shape (e.g. malformed or reversed line ranges). For any other https link, or a compact inline link, use add_elements with a text element and `link` instead.",
    inputSchema: {
      type: "object",
      properties: {
        board: { type: "string", description: "Board ID." },
        url: { type: "string", description: "Strict https:// URL (no credentials, ports, whitespace, or control characters) for a GitHub issue/PR/discussion or file (/blob/<ref>/<path>[#L21|#L21-L40]), Linear issue, Jira issue, or Azure DevOps work item/PR/repo/board." },
        x: { type: "number", description: "X coordinate on the canvas (default 0)." },
        y: { type: "number", description: "Y coordinate on the canvas (default 0)." },
        width: { type: "number", exclusiveMinimum: 0, description: "Optional card width (default 340)." },
        height: { type: "number", exclusiveMinimum: 0, description: "Optional card height (default 112)." },
        title: { type: "string", description: "Optional display title override." },
        layer: { type: "string", description: "Optional target layer ID (default 'base')." },
        id: { type: "string", description: "Optional element ID." },
      },
      required: ["board", "url"],
      additionalProperties: false,
    },
  },
  {
    name: "list_frames",
    description: "List all live frames on a board with { id, name, x, y, width, height, layer }.",
    inputSchema: {
      type: "object",
      properties: {
        board: { type: "string", description: "Board ID." },
      },
      required: ["board"],
      additionalProperties: false,
    },
  },
  {
    name: "manage_views",
    description: "List, create, or delete Named Presentation Views ({ id, name, frameId, visibleLayers }) in appState.herdr.views.",
    inputSchema: {
      type: "object",
      properties: {
        board: { type: "string", description: "Board ID." },
        action: {
          type: "string",
          enum: ["list", "create", "delete"],
          description: "View management action to perform.",
        },
        id: { type: "string", description: "View ID (optional for create; required for delete)." },
        name: { type: "string", description: "View display name (required for create, max 200 chars)." },
        frameId: { type: ["string", "null"], description: "Optional target frame ID (default null)." },
        visibleLayers: {
          type: "array",
          items: { type: "string" },
          description: "Optional list of visible layer IDs (defaults to currently visible layers on create).",
        },
      },
      required: ["board", "action"],
      additionalProperties: false,
    },
  },
  {
    name: "set_moderation",
    description: "Set all-hands audience moderation state ({ locked?, mutedUsers? }) in appState.herdr.moderation over Protocol v1.1 WebSocket.",
    inputSchema: {
      type: "object",
      properties: {
        board: { type: "string", description: "Board ID." },
        locked: { type: "boolean", description: "When true, blocks non-moderator audience writes (annotator/commenter)." },
        mutedUsers: {
          type: "array",
          items: { type: "string", minLength: 1, maxLength: 128 },
          maxItems: 200,
          description: "List of muted user IDs (max 200, unique, 1..128 chars each).",
        },
      },
      required: ["board"],
      additionalProperties: false,
    },
  },
  {
    name: "manage_versions",
    description: "List, create (capturing synced board scene + label), get, restore, or delete named board version snapshots against /boards/:board/versions.",
    inputSchema: {
      type: "object",
      properties: {
        board: { type: "string", description: "Board ID." },
        action: {
          type: "string",
          enum: ["list", "create", "get", "delete", "restore"],
          description: "Version history action to perform.",
        },
        label: { type: "string", minLength: 1, maxLength: 120, description: "Snapshot label (required for create, 1..120 chars)." },
        versionId: { type: "string", description: "Version ID (required for get, restore, and delete)." },
      },
      required: ["board", "action"],
      additionalProperties: false,
    },
  },
  {
    name: "manage_spaces",
    description: "Manage Plenary workspace home, areas (groups), spaces, and board trash/restore lifecycle.",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["list_home", "create_area", "create_space", "trash_board", "restore_board"],
          description: "Space/lifecycle action to perform.",
        },
        name: { type: "string", minLength: 1, maxLength: 200, description: "Area or space name (required for create_area and create_space)." },
        group: { type: ["string", "null"], description: "Optional Area (group) ID for create_space." },
        general: {
          type: ["string", "null"],
          enum: ["editor", "annotator", "commenter", "viewer", null],
          description: "Optional general access role for create_area or create_space (null = invite-only).",
        },
        board: { type: "string", description: "Board ID (required for trash_board and restore_board)." },
        from: { type: "string", description: "Optional current Space ID for trash_board (auto-resolved from board metadata if omitted)." },
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
  {
    name: "manage_org",
    description: "Manage organization members and inspect workspace roles (list_members, add_member, remove_member, list_roles).",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["list_members", "add_member", "remove_member", "list_roles"],
          description: "Organization management action to perform.",
        },
        tenant: { type: "string", description: "Optional tenant ID (auto-resolved to caller's admin tenant if omitted)." },
        email: { type: "string", description: "Member email address (required for add_member and remove_member)." },
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
  {
    name: "export_compliance_data",
    description: "Export redacted compliance data for a single board (scope='board') or the entire tenant (scope='tenant', tenant admin).",
    inputSchema: {
      type: "object",
      properties: {
        scope: { type: "string", enum: ["board", "tenant"], description: "Export scope: 'board' or 'tenant' (defaults to 'board' if board is provided, else 'tenant')." },
        board: { type: "string", description: "Board ID (required when scope='board')." },
        tenant: { type: "string", description: "Optional tenant ID." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "gdpr_erase_user",
    description: "Irreversibly erase a user's personal data under GDPR (POST /admin/gdpr/erase). Requires explicit confirm: true.",
    inputSchema: {
      type: "object",
      properties: {
        userId: { type: "string", description: "Target user ID to erase (e.g. 'google:123' or 'dev:bob')." },
        tenant: { type: "string", description: "Optional tenant ID (defaults to caller's admin tenant)." },
        confirm: { type: "boolean", description: "Must be explicitly set to true to authorize irreversible GDPR erasure." },
      },
      required: ["userId", "confirm"],
      additionalProperties: false,
    },
  },
  {
    name: "apply_board_transaction",
    description: "Atomically validate and apply add, update, and delete mutations on one element stream as a single Protocol v1.1 op (<= MAX_OP_BYTES), then record it as an AI run (by default) and post any commentReply and replyToThreadId replies with the run's Revert footer.",
    inputSchema: {
      type: "object",
      properties: {
        board: { type: "string", description: "Board ID to modify." },
        stream: { type: "string", enum: ["board", "notes"], description: "Target element stream (default 'board')." },
        add: { type: "array", items: { type: "object" }, description: "Elements to add." },
        update: { type: "array", items: { type: "object" }, description: "Element patches (with optional baseVersion)." },
        delete: {
          type: "array",
          items: {
            oneOf: [
              { type: "string" },
              {
                type: "object",
                properties: {
                  id: { type: "string" },
                  baseVersion: { type: "integer", minimum: 0 },
                },
                required: ["id"],
              },
            ],
          },
          description: "Element IDs (or { id, baseVersion } objects) to soft-delete.",
        },
        commentReply: {
          type: "array",
          items: {
            type: "object",
            properties: {
              thread: { type: "string" },
              text: { type: "string" },
            },
            required: ["thread", "text"],
            additionalProperties: false,
          },
          description: "Optional comment replies, posted after the element op commits and its AI run is recorded.",
        },
        ...AI_RUN_PROPERTIES,
      },
      required: ["board"],
      additionalProperties: false,
    },
  },
  {
    name: "manage_comments",
    description: "List and manage comment threads on a board (list, resolve, reopen, react, edit, delete, move).",
    inputSchema: {
      type: "object",
      properties: {
        board: { type: "string", description: "Board ID." },
        action: {
          type: "string",
          enum: ["list", "resolve", "reopen", "react", "edit", "delete", "move"],
          description: "Comment lifecycle action.",
        },
        status: { type: "string", enum: ["open", "resolved", "all"], description: "Filter for list (default 'all')." },
        frameId: { type: "string", description: "Optional frame ID filter for list." },
        sinceSeq: { type: "integer", minimum: 0, description: "Optional seq filter for list." },
        mention: { type: "string", description: "Optional case-insensitive @mention name filter for list." },
        thread: { type: "string", description: "Thread ID (for resolve, reopen, move)." },
        comment: { type: "string", description: "Comment ID (for react, edit, delete)." },
        emoji: { type: "string", description: "Reaction emoji (for react)." },
        on: { type: "boolean", description: "Explicit reaction state true/false (for react)." },
        text: { type: "string", description: "Updated comment text (for edit)." },
        x: { type: "number", description: "Anchor X coordinate (for move)." },
        y: { type: "number", description: "Anchor Y coordinate (for move)." },
        element: { type: "string", description: "Optional element ID anchor (for move)." },
        stream: { type: "string", enum: ["board", "notes"], description: "Stream of the anchored element (for move)." },
        spot: SPOT_SCHEMA,
      },
      required: ["board", "action"],
      additionalProperties: false,
    },
  },
  {
    name: "read_diff",
    description: "Read incremental board changes (added/changed elements, deleted IDs, changed settings, and record actions) after sinceSeq, or report history-compacted if folded.",
    inputSchema: {
      type: "object",
      properties: {
        board: { type: "string", description: "Board ID." },
        sinceSeq: { type: "integer", minimum: 0, description: "Sequence number to diff from." },
      },
      required: ["board", "sinceSeq"],
      additionalProperties: false,
    },
  },
  {
    name: "watch_events",
    description: "Wait on the shared board session until matching events (comments, elements, settings) exist after sinceSeq, or return an empty list at timeoutMs.",
    inputSchema: {
      type: "object",
      properties: {
        board: { type: "string", description: "Board ID." },
        sinceSeq: { type: "integer", minimum: 0, description: "Optional sequence number to watch from (defaults to current board seq)." },
        timeoutMs: { type: "number", minimum: 0, maximum: 300000, description: "Maximum wait time in milliseconds (default 15000)." },
        filter: {
          oneOf: [
            { type: "string", enum: ["comments", "elements", "settings"] },
            { type: "array", items: { type: "string", enum: ["comments", "elements", "settings"] }, minItems: 1 },
          ],
          description: "Optional event kind filter (comments, elements, settings).",
        },
      },
      required: ["board"],
      additionalProperties: false,
    },
  },
  {
    name: "upload_blob",
    description: "Upload a PNG, JPEG, GIF, WebP, MP4, WebM, or QuickTime media blob from a local filePath or base64 data via WS signed URL + HTTP PUT. Returns { fileId, mimeType, bytes, created }.",
    inputSchema: {
      type: "object",
      properties: {
        board: { type: "string", description: "Board ID." },
        filePath: { type: "string", description: "Local file path to upload (mutually exclusive with data)." },
        data: { type: "string", description: "Base64-encoded media bytes (mutually exclusive with filePath)." },
      },
      required: ["board"],
      additionalProperties: false,
    },
  },
  {
    name: "upsert_artboard",
    description: "Validate a ui-ast-v1 document, upload its PLAST1\\0 SHA-256 AST blob and rasterized PNG/WebP poster, and create or update the artboard image pointer element in place without detaching comments. Returns version-conflict if another change won. " + UI_AST_SUMMARY,
    inputSchema: {
      type: "object",
      properties: {
        board: { type: "string", description: "Board ID." },
        id: { type: "string", description: "Optional existing artboard element ID to update in place." },
        x: { type: "number", description: "Canvas X coordinate." },
        y: { type: "number", description: "Canvas Y coordinate." },
        width: { type: "number", exclusiveMinimum: 0, description: "Artboard width in scene px (defaults to ast.width)." },
        height: { type: "number", exclusiveMinimum: 0, description: "Artboard height in scene px (defaults to ast.height)." },
        title: { type: "string", description: "Optional artboard title (max 200 chars)." },
        ast: {
          type: "object",
          description: "A ui-ast-v1 document. nodes is a flat map by id; the root has parentId null.",
          properties: {
            schema: { type: "string", enum: ["ui-ast-v1"] },
            rootId: { type: "string" },
            width: { type: "number", exclusiveMinimum: 0 },
            height: { type: "number", exclusiveMinimum: 0 },
            tokens: { type: "object", description: "CSS custom properties, e.g. { \"--brand\": \"#3366ff\" }." },
            components: { type: "object", description: "Component definitions by id ({} for none): { id, name, rootId, nodes, variants?, defaultVariant? }." },
            nodes: { type: "object", additionalProperties: UI_NODE_SCHEMA },
          },
          required: ["schema", "rootId", "width", "height", "components", "nodes"],
        },
        posterBase64: POSTER_PROPERTY,
        layer: { type: "string", description: "Optional target layer ID." },
        ...AI_RUN_PROPERTIES,
      },
      required: ["board", "ast"],
      additionalProperties: false,
    },
  },
  {
    name: "patch_artboard_nodes",
    description: "Download an artboard's current PLAST1\\0 AST, apply node/style/text/layout/component/variant changes through mergeUiAst (preserving humanEditedProps, lockedByUser, and surviving nodeId comment anchors), upload the new AST + refreshed poster, and update the pointer atomically. Returns version-conflict if another change won. " + UI_AST_SUMMARY,
    inputSchema: {
      type: "object",
      properties: {
        board: { type: "string", description: "Board ID." },
        artboardId: { type: "string", description: "Target artboard element ID." },
        patch: {
          type: "object",
          description: "Structured UI-AST patch ({ nodes?, addNodes?, removeNodes?, deleteNodes?, components?, variants?, tokens?, width?, height?, tokensRef? }). Objects merge and null deletes a key; fill, background, width, height and link are replaced whole, and so is a border that changes between uniform and per side.",
          properties: {
            nodes: { type: "object", additionalProperties: { ...UI_NODE_SCHEMA, type: ["object", "null"] }, description: "Changes by node id; null removes the node." },
            addNodes: { type: "array", items: { ...UI_NODE_SCHEMA, required: ["id", "type", "parentId", "orderKey"] } },
          },
        },
        author: { type: "string", description: "Author identity stamped on provenance (default 'ai')." },
        baseVersion: { type: "integer", minimum: 0, description: "Optional expected element version for optimistic concurrency control." },
        baseRev: { type: "integer", minimum: 0, description: "Optional expected artboard rev for optimistic concurrency control." },
        posterBase64: POSTER_PROPERTY,
        ...AI_RUN_PROPERTIES,
      },
      required: ["board", "artboardId", "patch"],
      additionalProperties: false,
    },
  },
  {
    name: "render_frame_preview",
    description: "Render a native vector frame (or full board) or a ui-ast-v1 artboard via air-gapped headless Chromium and return a PNG image block plus metadata for visual inspection.",
    inputSchema: {
      type: "object",
      properties: {
        board: { type: "string", description: "Board ID." },
        frameId: { type: "string", description: "Optional frame (or artboard) element ID to render." },
        artboardId: { type: "string", description: "Optional ui-ast-v1 artboard element ID to render." },
        width: { type: "number", exclusiveMinimum: 0, description: "Optional output width in pixels." },
        height: { type: "number", exclusiveMinimum: 0, description: "Optional output height in pixels." },
        theme: { type: "string", enum: ["light", "dark"], description: "Theme for native frame export (default 'light')." },
        page: { type: "string", enum: ["board", "white"], description: "Page background mode for native frame export (default 'board')." },
        padding: { type: "number", minimum: 0, description: "Optional padding around a native frame in px." },
        scale: { type: "number", exclusiveMinimum: 0, maximum: 4, description: "Device scale factor (default 1)." },
      },
      required: ["board"],
      additionalProperties: false,
    },
  },
  {
    name: "manage_tokens",
    description: "Get or set board design tokens and optional DESIGN.md prose in appState.herdr.tokens.",
    inputSchema: {
      type: "object",
      properties: {
        board: { type: "string", description: "Board ID." },
        action: { type: "string", enum: ["get", "set"], description: "Token action: 'get' or 'set'." },
        tokens: { type: "object", description: "Plain JSON design tokens object (for action='set')." },
        designMd: { type: "string", description: "Optional DESIGN.md guidance stored at tokens.designMd (for action='set')." },
      },
      required: ["board", "action"],
      additionalProperties: false,
    },
  },
  {
    name: "lint_design",
    description: "Run layout-check.js on a board with mode ('ui-mock', 'diagram', or 'auto'), minOverlapPx, and maxClashes.",
    inputSchema: {
      type: "object",
      properties: {
        board: { type: "string", description: "Board ID." },
        mode: { type: "string", enum: ["ui-mock", "diagram", "auto"], description: "Lint mode (default 'auto')." },
        minOverlapPx: { type: "number", description: "Minimum overlap in scene px to flag (default 4)." },
        maxClashes: { type: "number", description: "Maximum clash entries to return (default 100)." },
      },
      required: ["board"],
      additionalProperties: false,
    },
  },
  {
    name: "rollback_ai_run",
    description: "Revert a recorded AI run journal entry on a board via POST /api/v1/boards/:id/ai-runs/:runId/revert.",
    inputSchema: {
      type: "object",
      properties: {
        board: { type: "string", description: "Board ID." },
        runId: { type: "string", description: "AI run journal ID to revert." },
      },
      required: ["board", "runId"],
      additionalProperties: false,
    },
  },
  {
    name: "export_artboard_code",
    description: "Export a ui-ast-v1 artboard to clean React + Tailwind JSX ('react-tailwind') or standalone HTML + CSS ('html-css').",
    inputSchema: {
      type: "object",
      properties: {
        board: { type: "string", description: "Board ID." },
        artboardId: { type: "string", description: "Target artboard element ID." },
        format: { type: "string", enum: ["react-tailwind", "html-css"], description: "Output code format (default 'react-tailwind')." },
        componentName: { type: "string", description: "Optional React component name (for format='react-tailwind')." },
        title: { type: "string", description: "Optional HTML document title (for format='html-css')." },
      },
      required: ["board", "artboardId"],
      additionalProperties: false,
    },
  },
  {
    name: "read_artboard",
    description: "Read one ui-ast-v1 artboard: title, bounds, revision, its verified and decoded UI-AST, components, node count, and the nodes people edited or locked.",
    inputSchema: {
      type: "object",
      properties: {
        board: { type: "string", description: "Board ID." },
        artboardId: { type: "string", description: "Artboard element ID." },
      },
      required: ["board", "artboardId"],
      additionalProperties: false,
    },
  },
  {
    name: "get_design_context",
    description: "Read what to design with on a board: DESIGN.md guidance, design tokens, every artboard in outline (size, components, top-level nodes), and named native frames. An artboard that can't be read is listed with its own error.",
    inputSchema: {
      type: "object",
      properties: { board: { type: "string", description: "Board ID." } },
      required: ["board"],
      additionalProperties: false,
    },
  },
  {
    name: "manage_components",
    description: "List an artboard's components, or change them: create_from_node turns a node into a component and leaves an instance in its place; instantiate adds an instance; upsert_variant and delete_variant edit variants. A change renders a new poster and updates it together with the AST, or changes nothing.",
    inputSchema: {
      type: "object",
      properties: {
        board: { type: "string", description: "Board ID." },
        artboardId: { type: "string", description: "Artboard element ID." },
        action: { type: "string", enum: ["list", "create_from_node", "instantiate", "upsert_variant", "delete_variant"] },
        nodeId: { type: "string", description: "create_from_node: the node to convert. instantiate: optional id for the new instance." },
        name: { type: "string", description: "create_from_node: the component's name." },
        componentId: { type: "string", description: "The component. Optional for create_from_node (made from the name)." },
        variantName: { type: "string", description: "The variant to edit, to show (instantiate), or to start with (create_from_node, default 'default')." },
        parentId: { type: "string", description: "instantiate: the container to add to (default: the root)." },
        order: { type: "string", description: "instantiate: orderKey among its siblings (default: last)." },
        layout: { ...UI_LAYOUT_SCHEMA, description: "instantiate: the instance's own layout." },
        overrides: { type: "object", description: "upsert_variant and instantiate: { <node id or slot>: { text?, style?, layout?, visible?, props?, link? } }." },
        baseVersion: { type: "integer", minimum: 0, description: "Optional expected element version." },
        baseRev: { type: "integer", minimum: 0, description: "Optional expected artboard rev." },
        ...AI_RUN_PROPERTIES,
      },
      required: ["board", "artboardId", "action"],
      additionalProperties: false,
    },
  },
  {
    name: "duplicate_artboard",
    description: "Copy an artboard under a new element ID with the same content and size. The source is unchanged. Without x and y the copy goes beside it, clear of other elements.",
    inputSchema: {
      type: "object",
      properties: {
        board: { type: "string", description: "Board ID." },
        artboardId: { type: "string", description: "Artboard element ID to copy." },
        x: { type: "number", description: "Optional canvas X coordinate." },
        y: { type: "number", description: "Optional canvas Y coordinate." },
        title: { type: "string", description: "Optional title (max 200 chars, default '<title> copy')." },
      },
      required: ["board", "artboardId"],
      additionalProperties: false,
    },
  },
  {
    name: "list_ai_runs",
    description: "List a board's recorded AI runs via GET /api/v1/boards/:id/ai-runs.",
    inputSchema: {
      type: "object",
      properties: {
        board: { type: "string", description: "Board ID." },
        limit: { type: "integer", minimum: 1, maximum: 1000, description: "Runs to return." },
        offset: { type: "integer", minimum: 0, description: "Runs to skip." },
      },
      required: ["board"],
      additionalProperties: false,
    },
  },
  {
    name: "manage_api_tokens",
    description: "List, create, or revoke Plenary API tokens (pl_...) via /api/v1/tokens. The token itself is in the create result only: store it then. For board design tokens use manage_tokens.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "create", "revoke"] },
        name: { type: "string", description: "create: what the token is for." },
        scopes: {
          type: "array",
          items: { type: "string" },
          description: "create: '*', or any of boards:read, boards:write, ai-runs:read, ai-runs:write, webhooks:read, webhooks:write, tokens:read, tokens:write.",
        },
        boardScope: { type: "string", description: "create: limit the token to one board ID." },
        botId: { type: "string", description: "create: mint for a bot instead of yourself (tenant admins only)." },
        id: { type: "string", description: "revoke: the token's ID." },
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
  {
    name: "manage_webhooks",
    description: "List, create, update, delete, or test webhooks, or read their deliveries, via /api/v1/webhooks (tenant admins). The signing secret is in the create result and in an update with rotateSecret only: store it then.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "create", "update", "delete", "test", "deliveries"] },
        id: { type: "string", description: "Webhook ID (update, delete, test, deliveries)." },
        url: { type: "string", description: "create, update: the https:// URL to call." },
        events: {
          type: "array",
          items: { type: "string", enum: ["board.changed", "comment.added", "role.changed"] },
          description: "create, update: the events to send.",
        },
        secret: { type: "string", description: "create: optional signing secret, 16 to 256 chars (default: generated)." },
        active: { type: "boolean", description: "create, update: send events or not." },
        rotateSecret: { type: "boolean", description: "update: replace the signing secret with a new generated one." },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "deliveries: how many to return." },
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
];

const TOOL_NAMES = new Set(TOOLS.map(t => t.name));

/**
 * Dispatch one MCP tool call against a Plenary client instance.
 * @param {any} client
 * @param {string} name
 * @param {Record<string, any>} [args]
 * @param {{ signal?: AbortSignal }} [opts]
 */
export async function executeTool(client, name, args = {}, { signal } = {}) {
  const withSig = { ...(args ?? {}), ...(signal ? { signal } : {}) };
  switch (name) {
    case "list_boards": return client.listBoards(withSig);
    case "create_board": return client.createBoard(withSig);
    case "create_share_link": return client.createShareLink(withSig);
    case "get_audit": return client.getAudit(withSig);
    case "read_board": return client.readBoard(withSig);
    case "check_layout": return client.checkLayout(withSig);
    case "add_elements": return client.addElements(withSig);
    case "update_elements": return client.updateElements(withSig);
    case "delete_elements": return client.deleteElements(withSig);
    case "set_animation": return client.setAnimation(withSig);
    case "manage_layers": return client.manageLayers(withSig);
    case "add_link_card": return client.addLinkCard(withSig);
    case "list_frames": return client.listFrames(withSig);
    case "manage_views": return client.manageViews(withSig);
    case "add_mermaid": return client.addMermaid(withSig);
    case "add_note": return client.addNote(withSig);
    case "add_comment": return client.addComment(withSig);
    case "set_moderation": return client.setModeration(withSig);
    case "manage_versions": return client.manageVersions(withSig);
    case "manage_spaces": return client.manageSpaces(withSig);
    case "manage_org": return client.manageOrg(withSig);
    case "export_compliance_data": return client.exportComplianceData(withSig);
    case "gdpr_erase_user": return client.gdprEraseUser(withSig);
    case "apply_board_transaction": return client.applyBoardTransaction(withSig);
    case "manage_comments": return client.manageComments(withSig);
    case "read_diff": return client.readDiff(withSig);
    case "watch_events": return client.watchEvents(withSig);
    case "upload_blob": return client.uploadBlob(withSig);
    case "upsert_artboard": return client.upsertArtboard(withSig);
    case "patch_artboard_nodes": return client.patchArtboardNodes(withSig);
    case "render_frame_preview": return client.renderFramePreview(withSig);
    case "manage_tokens": return client.manageTokens(withSig);
    case "lint_design": return client.lintDesign(withSig);
    case "rollback_ai_run": return client.rollbackAiRun(withSig);
    case "export_artboard_code": return client.exportArtboardCode(withSig);
    case "read_artboard": return client.readArtboard(withSig);
    case "get_design_context": return client.getDesignContext(withSig);
    case "manage_components": return client.manageComponents(withSig);
    case "duplicate_artboard": return client.duplicateArtboard(withSig);
    case "list_ai_runs": return client.listAiRuns(withSig);
    case "manage_api_tokens": return client.manageApiTokens(withSig);
    case "manage_webhooks": return client.manageWebhooks(withSig);
    default: throw new PlenaryError(`Unknown tool: ${name}`, { code: "unknown-tool" });
  }
}

const okResp = (id, result) => ({ jsonrpc: "2.0", id, result });
const errResp = (id, code, message, data) => ({
  jsonrpc: "2.0",
  id,
  error: { code, message, ...(data !== undefined ? { data } : {}) },
});

/**
 * Create a JSON-RPC 2.0 request handler for the Plenary MCP server.
 * Supports concurrent dispatch and `notifications/cancelled` via per-request AbortControllers.
 * Returns `null` for notifications, client responses, and cancelled requests.
 * @param {{ env?: Record<string, string | undefined>, clientFactory?: () => any }} [opts]
 */
export function createMcpHandler({ env = process.env, clientFactory } = {}) {
  /** @type {Map<string|number, AbortController>} */
  const active = new Map();
  /** @type {Set<AbortController>} */
  const activeWatches = new Set();
  /** @type {{ url: string, token: string, pool: BoardSessionPool, client: any } | null} */
  let cached = null;

  const closePool = () => {
    if (cached) {
      try { cached.pool.close(); } catch { /* ignore */ }
      cached = null;
    }
  };

  const getClient = () => {
    if (clientFactory) return clientFactory();
    const creds = resolveCredentials({ env });
    if (creds.expired) {
      closePool();
      throw new PlenaryError("Credentials expired — run 'plenary login' to re-authenticate.", { code: "auth-expired" });
    }
    if (!creds.token) {
      closePool();
      throw new PlenaryError("Not authenticated — run 'plenary login' (or set PLENARY_URL and PLENARY_TOKEN).", { code: "config-error" });
    }
    const resolvedUrl = creds.url ?? "";
    const resolvedToken = creds.token;
    if (cached && cached.url === resolvedUrl && cached.token === resolvedToken && !cached.pool.closed) {
      return cached.client;
    }
    closePool();
    const pool = new BoardSessionPool({
      url: creds.url ?? undefined,
      token: resolvedToken,
      clientName: "plenary-mcp",
    });
    const client = createPlenaryClient({
      url: creds.url ?? undefined,
      token: resolvedToken,
      apiToken: env?.PLENARY_API_TOKEN,
      clientName: "plenary-mcp",
      pool,
    });
    cached = { url: resolvedUrl, token: resolvedToken, pool, client };
    return client;
  };

  async function handleMessage(msg) {
    if (!msg || typeof msg !== "object" || Array.isArray(msg)) {
      return errResp(null, -32600, "Invalid Request");
    }

    // L13: Ignore JSON-RPC responses sent by the client (result/error without method).
    if (msg.jsonrpc === "2.0" && !Object.prototype.hasOwnProperty.call(msg, "method")
      && (Object.prototype.hasOwnProperty.call(msg, "result") || Object.prototype.hasOwnProperty.call(msg, "error"))) {
      return null;
    }

    const isNotification = !Object.prototype.hasOwnProperty.call(msg, "id");
    const id = isNotification ? null : msg.id;

    if (msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
      return isNotification ? null : errResp(id, -32600, "Invalid Request");
    }

    const { method, params } = msg;

    if (method === "notifications/initialized") {
      return null;
    }

    if (method === "notifications/cancelled") {
      const reqId = params?.requestId;
      if (reqId !== undefined && active.has(reqId)) {
        const ac = active.get(reqId);
        active.delete(reqId);
        ac.abort(params?.reason ?? "cancelled");
      }
      return null;
    }

    if (method === "initialize") {
      const requested = typeof params?.protocolVersion === "string" ? params.protocolVersion : null;
      const protocolVersion = requested && SUPPORTED_PROTOCOL_VERSIONS.has(requested)
        ? requested
        : MCP_PROTOCOL_VERSION;
      return isNotification ? null : okResp(id, {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      });
    }

    if (method === "ping") {
      return isNotification ? null : okResp(id, {});
    }

    if (method === "tools/list") {
      return isNotification ? null : okResp(id, { tools: TOOLS });
    }

    if (method === "tools/call") {
      if (!params || typeof params !== "object" || typeof params.name !== "string") {
        return isNotification ? null : errResp(id, -32602, "Invalid params: expected { name, arguments? }");
      }
      const { name, arguments: toolArgs = {} } = params;
      if (!TOOL_NAMES.has(name)) {
        return isNotification ? null : errResp(id, -32602, `Unknown tool: ${name}`);
      }
      if (toolArgs !== null && (typeof toolArgs !== "object" || Array.isArray(toolArgs))) {
        return isNotification ? null : errResp(id, -32602, "Invalid params: arguments must be an object");
      }
      const ac = new AbortController();
      if (!isNotification) active.set(id, ac);
      if (name === "watch_events") activeWatches.add(ac);
      try {
        const client = getClient();
        const result = await executeTool(client, name, toolArgs ?? {}, { signal: ac.signal });
        if (isNotification || ac.signal.aborted) return null;
        if (name === "render_frame_preview" && result && typeof result.data === "string") {
          const { data, mimeType, ...meta } = result;
          return okResp(id, {
            content: [
              { type: "image", data, mimeType: mimeType ?? "image/png" },
              { type: "text", text: JSON.stringify({ ...meta, mimeType: mimeType ?? "image/png" }, null, 2) },
            ],
          });
        }
        return okResp(id, {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        });
      } catch (err) {
        if (isNotification || ac.signal.aborted) return null;
        const payload = {
          error: err?.message ?? String(err),
          code: err?.code ?? "tool-error",
          ...(err?.status !== undefined ? { status: err.status } : {}),
          ...(err?.details !== undefined ? { details: err.details } : {}),
        };
        return okResp(id, {
          content: [{ type: "text", text: JSON.stringify(payload) }],
          isError: true,
        });
      } finally {
        if (name === "watch_events") activeWatches.delete(ac);
        if (!isNotification && active.get(id) === ac) active.delete(id);
      }
    }

    return isNotification ? null : errResp(id, -32601, `Method not found: ${method}`);
  }

  handleMessage.cancelWatches = () => {
    for (const ac of [...activeWatches]) ac.abort();
  };
  handleMessage.close = closePool;
  return handleMessage;
}

/**
 * Run the line-delimited JSON-RPC 2.0 stdio transport loop with concurrent dispatch and line-size cap.
 * @param {{ env?: Record<string, string | undefined>, stdin?: any, stdout?: any, stderr?: any, clientFactory?: () => any, maxLineBytes?: number }} [opts]
 */
export async function runStdioServer({
  env = process.env,
  stdin = process.stdin,
  stdout = process.stdout,
  stderr = process.stderr,
  clientFactory,
  maxLineBytes = MAX_LINE_BYTES,
} = {}) {
  const handle = createMcpHandler({ env, clientFactory });
  const writeLine = obj => {
    if (obj === null || obj === undefined) return;
    stdout.write(JSON.stringify(obj) + "\n");
  };

  let buffer = "";
  let droppingOversized = false;
  /** @type {Set<Promise<void>>} */
  const inFlight = new Set();

  const dispatchLine = rawLine => {
    const line = rawLine.trim();
    if (!line) return;
    const task = (async () => {
      let parsed;
      try { parsed = JSON.parse(line); }
      catch {
        writeLine(errResp(null, -32700, "Parse error"));
        return;
      }
      try {
        const resp = await handle(parsed);
        writeLine(resp);
      } catch (err) {
        stderr.write(`[plenary-mcp] internal error: ${err?.message ?? err}\n`);
        const id = parsed && typeof parsed === "object" && Object.prototype.hasOwnProperty.call(parsed, "id") ? parsed.id : null;
        if (id !== null) writeLine(errResp(id, -32603, "Internal error"));
      }
    })();
    inFlight.add(task);
    task.finally(() => inFlight.delete(task));
  };

  try {
    await new Promise((resolve, reject) => {
      stdin.setEncoding?.("utf8");
      stdin.on("data", chunk => {
        const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
        buffer += text;
        for (;;) {
          const nl = buffer.indexOf("\n");
          if (nl < 0) {
            if (Buffer.byteLength(buffer, "utf8") > maxLineBytes) {
              if (!droppingOversized) {
                droppingOversized = true;
                stderr.write(`[plenary-mcp] line exceeded ${maxLineBytes} bytes; dropping\n`);
                writeLine(errResp(null, -32700, "Parse error: message exceeds maximum line size"));
              }
              buffer = "";
            }
            break;
          }
          const line = buffer.slice(0, nl);
          buffer = buffer.slice(nl + 1);
          if (droppingOversized) {
            droppingOversized = false;
            continue;
          }
          if (Buffer.byteLength(line, "utf8") > maxLineBytes) {
            stderr.write(`[plenary-mcp] line exceeded ${maxLineBytes} bytes; dropping\n`);
            writeLine(errResp(null, -32700, "Parse error: message exceeds maximum line size"));
            continue;
          }
          dispatchLine(line);
        }
      });
      stdin.on("end", () => {
        if (!droppingOversized && buffer.trim()) {
          if (Buffer.byteLength(buffer, "utf8") > maxLineBytes) {
            writeLine(errResp(null, -32700, "Parse error: message exceeds maximum line size"));
          } else {
            dispatchLine(buffer);
          }
        }
        buffer = "";
        handle.cancelWatches?.();
        Promise.allSettled([...inFlight]).then(() => resolve(undefined), reject);
      });
      stdin.on("error", reject);
    });
  } finally {
    handle.close?.();
  }
}

if (import.meta.main) {
  runStdioServer().catch(err => {
    process.stderr.write(`[plenary-mcp] fatal: ${err?.message ?? err}\n`);
    process.exit(1);
  });
}
