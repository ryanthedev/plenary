# Plenary `ui-ast-v1` Schema Reference

Verified against `packages/core/ui-ast-validate.js`, `packages/core/ui-ast-emit.js`, and `packages/core/icon-registry.js`.

## Contents

- [Root Document Shape](#root-document-shape)
- [Node Types (13 total)](#node-types-13-total)
- [Layout Properties (`node.layout`)](#layout-properties-nodelayout)
- [Style Properties (`node.style`)](#style-properties-nodestyle)
- [Built-in Lucide Icons (66 names)](#built-in-lucide-icons-66-names)
- [Reusable Components & Variants](#reusable-components--variants)
- [Local Validation Command](#local-validation-command)

## Root Document Shape

```json
{
  "schema": "ui-ast-v1",
  "version": 1,
  "rootId": "root",
  "tokens": {
    "--bg-canvas": "#04050A",
    "--accent": "#FFAA33"
  },
  "components": {},
  "nodes": {
    "root": {
      "id": "root",
      "type": "artboard",
      "parentId": null,
      "orderKey": "a0",
      "name": "Screen Title",
      "layout": {
        "display": "flex",
        "direction": "column",
        "width": 390,
        "height": 844,
        "overflow": "hidden"
      },
      "style": {
        "fill": "var(--bg-canvas)",
        "color": "var(--text-primary)"
      }
    }
  }
}
```

## Node Types (13 total)

- **Containers (may have child nodes):** `artboard`, `box`, `grid`, `button`, `badge`, `table`
- **Leaves (no children):** `text`, `input`, `image`, `avatar`, `icon`, `divider`, `instance`

### Allowed Keys on Every Node

`id`, `type`, `parentId`, `orderKey`, `name`, `slot`, `isDeleted`, `visible`, `text`, `props`, `layout`, `style`, `link`, `provenance`, `commentAnchors`, `componentId`, `variant`, `overrides`

- `id`: must match `/^[A-Za-z0-9._:-]+$/` and equal its key in `nodes`.
- `parentId`: `null` for `rootId` only; otherwise a container node ID in `nodes`.
- `orderKey`: fractional index string (e.g. `"a0"`, `"a1"`, `"a2"`, ..., `"a9"`, `"aA"`, `"aB"`, ..., `"aZ"`, `"aa"`, ..., `"az"`, `"b0"`). Keep siblings unique.
- `link`: optional prototype navigation target matching `/^(?:#back|#(?:frame|view)=[A-Za-z0-9._-]+)$/`.

### Allowed `props` by Node Type

| Type | Allowed `props` keys | Notes |
| --- | --- | --- |
| `artboard`, `box`, `grid` | `tag` | `div`, `section`, `article`, `header`, `footer`, `main`, `nav`, `aside` |
| `text` | `tag` | `p`, `span`, `h1`–`h6`, `label`, `strong`, `em`, `small` (put content in node `text`) |
| `button` | `disabled`, `variant` | Put label in node `text` or child `icon` + `text` nodes |
| `input` | `placeholder`, `value`, `inputType`, `disabled`, `label` | `inputType`: `text`, `email`, `password`, `search`, `number`, `tel`, `url` |
| `image` | `src`, `alt`, `objectFit` | `src`: `data:image/(png\|jpeg\|webp\|gif);base64,...` or `blob:...`; `objectFit`: `cover`, `contain`, `fill`, `none`, `scale-down` |
| `avatar` | `src`, `alt`, `initials`, `size` | Renders circular initials or image |
| `icon` | `name`, `path`, `paths`, `viewBox`, `size`, `strokeWidth`, `fill`, `stroke` | Prefer built-in Lucide `name` (see list below) |
| `badge` | `variant` | Put label in node `text` or child `icon` + `text` |
| `divider` | `orientation` | `"horizontal"` or `"vertical"` |
| `table` | `columns`, `rows`, `caption`, `striped` | `columns`: `string[]`, `rows`: `string[][]`, `striped`: `boolean` |
| `instance` | *(none)* | Uses `componentId`, optional `variant`, and optional `overrides` (`{ [childNodeId]: { text, style, layout, visible, props, link } }`) |

## Layout Properties (`node.layout`)

- **Flow:** `display` (`flex|grid|block|inline-flex`), `direction` (`row|column|row-reverse|column-reverse`), `wrap` (`nowrap|wrap|wrap-reverse`)
- **Spacing:** `gap`, `rowGap`, `columnGap` (number px, CSS length, or `var(--...)`); `padding` (number px, CSS length, or `{ top, right, bottom, left }`)
- **Grid tracks:** `columns`, `rows` (number of equal tracks, e.g. `2`, or track template string like `"1fr 1fr"` / `"58px 1fr"`)
- **Alignment:** `align` (`start|center|end|stretch|baseline`), `justify` (`start|center|end|between|around|evenly|stretch`), `alignSelf` (`auto|start|center|end|stretch|baseline`)
- **Sizing:** `width`, `height` (`"hug"`, `"fill"`, finite number px, CSS length like `"50%"`, or `var(--...)`); `minWidth`, `maxWidth`, `minHeight`, `maxHeight`
- **Positioning & Clipping:** `position` (`relative|absolute`), `top`, `right`, `bottom`, `left`, `zIndex`, `overflow` (`visible|hidden|auto|scroll|clip`)

## Style Properties (`node.style`)

- **Fill / Background:** `fill` or `background` — hex (`#RGB`, `#RGBA`, `#RRGGBB`, `#RRGGBBAA`), `rgb()`/`rgba()`, `hsl()`/`hsla()`, allowlisted keyword (`transparent`, `white`, `black`, `slate`, `amber`, etc.), `var(--token)`, or `linear-gradient(...)` string / `{ type: "linear-gradient", angle: 180, stops: [{ color: "#04050A", position: "0%" }, { color: "#1A120A", position: "100%" }] }`.
- **Foreground:** `color` (text & icon color)
- **Border:** `border` — either `{ width, style, color }` (all sides) or per-side `{ top?, right?, bottom?, left? }` where each side is `{ width, style, color }`. `style`: `solid|dashed|dotted|double|none`.
- **Radius:** `radius` — number px, CSS length, or `{ topLeft, topRight, bottomRight, bottomLeft }`.
- **Shadows:** `shadows` — array of `{ type?: "drop"|"inner", inset?: boolean, x: number, y: number, blur?: number, spread?: number, color: string }`.
- **Opacity:** `opacity` (`0` to `1`).
- **Typography (`style.typography`):**
  - `fontFamily`: safe font list (e.g. `"-apple-system, BlinkMacSystemFont, 'SF Pro Display', sans-serif"` or `"'SF Mono', ui-monospace, monospace"`)
  - `weight`: `100`–`900` or `"normal"` / `"bold"`
  - `size`: number px or CSS length
  - `lineHeight`: unitless multiplier (e.g. `1.4`) or CSS length
  - `letterSpacing`: number px or CSS length (e.g. `"-0.02em"` or `0.5`)
  - `align`: `left|center|right|justify`
  - `ellipsis`: `boolean`
  - `transform`: `none|uppercase|lowercase|capitalize`
  - `decoration`: `none|underline|line-through`

## Built-in Lucide Icons (66 names)

`activity`, `alert-circle`, `alert-triangle`, `arrow-down`, `arrow-left`, `arrow-right`, `arrow-up`, `bar-chart-2`, `bell`, `bookmark`, `calendar`, `check`, `check-check`, `chevron-down`, `chevron-left`, `chevron-right`, `chevron-up`, `clock`, `cloud`, `code`, `copy`, `credit-card`, `download`, `edit-3`, `external-link`, `eye`, `eye-off`, `file`, `filter`, `folder`, `github`, `globe`, `heart`, `home`, `house`, `image`, `info`, `layers`, `layout-grid`, `link`, `lock`, `log-out`, `mail`, `menu`, `message-square`, `minus`, `moon`, `more-horizontal`, `more-vertical`, `pause`, `pen`, `play`, `plus`, `redo`, `refresh-cw`, `save`, `search`, `send`, `settings`, `share-2`, `shield`, `sliders`, `sparkles`, `star`, `sun`, `tag`, `terminal`, `thumbs-up`, `trash`, `undo`, `unlock`, `upload`, `user`, `users`, `x`, `zap`

## Reusable Components & Variants

```json
"components": {
  "cmp-status-pill": {
    "id": "cmp-status-pill",
    "name": "Status Pill",
    "rootId": "pill-root",
    "nodes": {
      "pill-root": {
        "id": "pill-root",
        "type": "badge",
        "parentId": null,
        "orderKey": "a0",
        "layout": { "display": "inline-flex", "direction": "row", "align": "center", "gap": 5, "padding": { "top": 3, "right": 8, "bottom": 3, "left": 8 } },
        "style": { "fill": "#7DD3FC24", "color": "#7DD3FC", "radius": 999 }
      },
      "pill-label": {
        "id": "pill-label",
        "type": "text",
        "parentId": "pill-root",
        "orderKey": "a0",
        "text": "working",
        "style": { "typography": { "size": 11, "weight": 600 } }
      }
    },
    "variants": {
      "delivered": { "pill-root": { "style": { "fill": "#4ADE8024", "color": "#4ADE80" } }, "pill-label": { "text": "done" } },
      "blocked": { "pill-root": { "style": { "fill": "#FF553324", "color": "#FF5533" } }, "pill-label": { "text": "blocked" } }
    }
  }
}
```

Instantiate in `nodes`:

```json
"status-1": {
  "id": "status-1",
  "type": "instance",
  "parentId": "card-1",
  "orderKey": "a1",
  "componentId": "cmp-status-pill",
  "variant": "delivered",
  "overrides": {
    "pill-label": { "text": "18 tests passed" }
  }
}
```

## Local Validation Command

Validate any AST file before uploading:

```sh
bun -e 'import { readFileSync } from "node:fs"; import { validateUiAst } from "/Users/r/repos/plenary/packages/core/ui-ast.js"; const res = validateUiAst(JSON.parse(readFileSync("screen.json", "utf8"))); if (!res.ok) { console.error(JSON.stringify(res.errors, null, 2)); process.exit(1); } console.log("OK");'
```
