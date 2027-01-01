# Plenary `ui-ast-v1` Schema Reference

Verified against `packages/core/ui-ast-validate.js`, `packages/core/ui-ast-emit.js`, and `packages/core/icon-registry.js`.

## Contents

- [Root Document Shape](#root-document-shape)
- [Node Types (17 total)](#node-types-17-total)
- [Layout Properties (`node.layout`)](#layout-properties-nodelayout)
- [Style Properties (`node.style`)](#style-properties-nodestyle)
- [Built-in Lucide Icons (130 names)](#built-in-lucide-icons-130-names)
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

## Node Types (17 total)

- **Containers (may have child nodes):** `artboard`, `box`, `grid`, `button`, `badge`, `table`
- **Leaves (no children):** `text`, `input`, `image`, `avatar`, `icon`, `divider`, `progress`, `slider`, `switch`, `select`, `instance`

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
| `icon` | `name`, `path`, `paths`, `viewBox`, `size`, `strokeWidth`, `fill`, `stroke` | Prefer built-in Lucide `name` (see list below); `paths` also accepts `{ d, fill?, stroke?, strokeWidth?, opacity? }` for multi-color custom SVGs |
| `badge` | `variant` | Put label in node `text` or child `icon` + `text` |
| `divider` | `orientation` | `"horizontal"` or `"vertical"` |
| `table` | `columns`, `rows`, `caption`, `striped` | `columns`: `string[]`, `rows`: `string[][]`, `striped`: `boolean` |
| `progress` | `value`, `max`, `trackColor`, `barColor`, `height`, `radius`, `label` | Horizontal progress bar (`value` 0..`max`) |
| `slider` | `value`, `min`, `max`, `trackColor`, `fillColor`, `thumbColor`, `thumbBorder`, `trackHeight`, `thumbSize`, `disabled`, `label` | Range slider track + active fill + circular thumb |
| `switch` | `checked`, `activeColor`, `inactiveColor`, `thumbColor`, `width`, `height`, `disabled`, `label` | iOS/pill toggle switch |
| `select` | `value`, `placeholder`, `options`, `chevronColor`, `disabled`, `label` | Pill/box dropdown control with chevron icon |
| `instance` | *(none)* | Uses `componentId`, optional `variant`, and optional `overrides` (`{ [childNodeId]: { text, style, layout, visible, props, link } }`) |

## Layout Properties (`node.layout`)

- **Flow:** `display` (`flex|grid|block|inline-flex`), `direction` (`row|column|row-reverse|column-reverse`), `wrap` (`nowrap|wrap|wrap-reverse`)
- **Spacing:** `gap`, `rowGap`, `columnGap` (number px, CSS length, or `var(--...)`); `padding` (number px, CSS length, or `{ top, right, bottom, left }`)
- **Grid tracks & spans:** `columns`, `rows` (number of equal tracks, e.g. `2`, or track template string like `"1fr 1fr"`), `colSpan` (`1..24 | "full"`), `rowSpan` (`1..24`)
- **Alignment & Flex:** `align` (`start|center|end|stretch|baseline`), `justify` (`start|center|end|between|around|evenly|stretch`), `alignSelf`, `justifySelf`, `flexGrow` (`0..24`), `flexShrink` (`0..24`), `aspectRatio` (number or `"16 / 9"`)
- **Sizing:** `width`, `height` (`"hug"`, `"fill"`, finite number px, CSS length like `"50%"`, or `var(--...)`); `minWidth`, `maxWidth`, `minHeight`, `maxHeight`
- **Positioning & Clipping:** `position` (`relative|absolute`), `top`, `right`, `bottom`, `left`, `zIndex`, `overflow` (`visible|hidden|auto|scroll|clip`)

## Style Properties (`node.style`)

- **Fill / Background:** `fill` or `background` — hex, `rgb()`/`rgba()`, `hsl()`/`hsla()`, allowlisted keyword, `var(--token)`, `linear-gradient(...)`, `radial-gradient(...)`, `conic-gradient(...)`, or structured `{ type: "linear-gradient"|"radial-gradient"|"conic-gradient", angle?, shape?, position?, stops: [{ color, position? }] }`.
- **Background Image:** `backgroundImage` (`data:image/(png|jpeg|webp|gif);base64,...` or authorized `blob:`), `backgroundSize` (`cover|contain|auto`), `backgroundPosition` (`center`, `50% 30%`, etc.).
- **Foreground:** `color` (text & icon color)
- **Border & Outline:** `border` — `{ width, style, color }` or per-side `{ top?, right?, bottom?, left? }`. `outline` — `{ width, style?, color, offset? }`.
- **Radius:** `radius` — number px, CSS length, or `{ topLeft, topRight, bottomRight, bottomLeft }`.
- **Shadows:** `shadows` — array of `{ type?: "drop"|"inner", inset?: boolean, x: number, y: number, blur?: number, spread?: number, color: string }`.
- **Glassmorphism, Filter, Blend & Transform:** `backdropBlur` (`0..200` px or CSS length), `backdropSaturate` (number `0..10` or `%`), `filter` (`{ blur?, brightness?, contrast?, saturate?, grayscale? }`), `mixBlendMode` (`normal|multiply|screen|overlay|darken|lighten|soft-light|difference`), `transform` (`{ rotate?, scale?, translateX?, translateY? }`), `opacity` (`0..1`).
- **Typography (`style.typography`):**
  - `fontFamily`, `fontStyle` (`normal|italic`), `weight` (`100`–`900`, `normal`, `bold`), `size`, `lineHeight`, `letterSpacing`, `align` (`left|center|right|justify`), `ellipsis` (`boolean`), `transform` (`none|uppercase|lowercase|capitalize`), `decoration` (`none|underline|line-through`), `tabularNums` (`boolean`), `whiteSpace` (`normal|nowrap|pre|pre-wrap|break-spaces`), `wordBreak` (`normal|break-all|keep-all|break-word`), `textShadow` (CSS shadow string or `{ x, y, blur?, color }`).

## Built-in Lucide Icons (130 names)

`activity`, `alert-circle`, `alert-triangle`, `arrow-down`, `arrow-left`, `arrow-right`, `arrow-up`, `award`, `bar-chart-2`, `battery`, `battery-charging`, `bell`, `bell-off`, `bluetooth`, `bookmark`, `bot`, `bug`, `calendar`, `camera`, `cast`, `cat`, `check`, `check-check`, `chevron-down`, `chevron-left`, `chevron-right`, `chevron-up`, `clock`, `cloud`, `code`, `coffee`, `columns`, `compass`, `copy`, `cpu`, `credit-card`, `crop`, `crown`, `database`, `download`, `droplet`, `edit-3`, `external-link`, `eye`, `eye-off`, `file`, `file-code`, `filter`, `flame`, `folder`, `folder-open`, `gauge`, `git-branch`, `git-commit`, `git-pull-request`, `github`, `globe`, `headphones`, `heart`, `home`, `house`, `image`, `info`, `lamp`, `laptop`, `layers`, `layout-grid`, `lightbulb`, `link`, `lock`, `log-out`, `mail`, `map-pin`, `maximize-2`, `menu`, `message-square`, `mic`, `mic-off`, `minimize-2`, `minus`, `monitor`, `moon`, `more-horizontal`, `more-vertical`, `move`, `music`, `palette`, `paperclip`, `pause`, `paw-print`, `pen`, `phone`, `pipette`, `play`, `plus`, `power`, `radio`, `redo`, `refresh-cw`, `rocket`, `rows`, `save`, `search`, `send`, `server`, `settings`, `share-2`, `shield`, `sliders`, `sliders-horizontal`, `smartphone`, `snowflake`, `sparkles`, `speaker`, `star`, `sun`, `tablet`, `tag`, `terminal`, `thermometer`, `thumbs-up`, `toggle-left`, `toggle-right`, `trash`, `tv`, `undo`, `unlock`, `upload`, `user`, `users`, `video`, `volume-2`, `volume-x`, `wifi`, `wind`, `wrench`, `x`, `zap`, `zoom-in`, `zoom-out`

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
