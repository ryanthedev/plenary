// A Design Inspector over a real session and a real design writer, with one artboard that holds every kind of layer.
import { createDesignInspector } from "../../web/adapters/dom/design-inspector.js";
import { createComponentActions } from "../../web/adapters/dom/component-actions.js";
import { createUiArtboard, createAstWriter } from "../../web/adapters/dom/artboard-edit.js";
import { decodeAst } from "../../web/adapters/dom/artboard-blob.js";
import { assertValidUiAst } from "../../packages/core/ui-ast.js";
import { emitHtmlCss } from "../../packages/core/ui-ast-emit.js";
import { artboardOf } from "../../packages/core/artboard.js";
import { localRoom } from "../../web/adapters/transport/local.js";
import { createSession } from "../../web/core/session.js";

export const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const leaf = (id, type, orderKey, rest = {}) => ({ id, type, parentId: "col", orderKey, ...rest });
export const fixture = () => ({
  schema: "ui-ast-v1", rootId: "root", width: 390, height: 640,
  components: {
    cta: {
      id: "cta", name: "CTA", rootId: "c-root",
      nodes: {
        "c-root": { id: "c-root", type: "box", parentId: null, orderKey: "a0", style: { fill: "#3B48E8" } },
        "c-label": { id: "c-label", type: "text", name: "Label", parentId: "c-root", orderKey: "a0", text: "Go" },
      },
      variants: { ghost: { "c-root": { style: { fill: "#eeeeee" } } } },
    },
  },
  nodes: {
    root: { id: "root", type: "box", parentId: null, orderKey: "a0", layout: { display: "flex", direction: "column" } },
    col: { id: "col", type: "box", parentId: "root", orderKey: "a0", layout: { display: "flex", direction: "column", width: { mode: "fixed", value: 300 }, height: "hug" } },
    txt: leaf("txt", "text", "a0", { text: "Hi", style: { typography: { size: 16 } } }),
    ico: leaf("ico", "icon", "a1", { props: { name: "plus", size: 20 } }),
    img: leaf("img", "image", "a2", { props: { alt: "" } }),
    ava: leaf("ava", "avatar", "a3", { props: { initials: "AB" } }),
    inp: leaf("inp", "input", "a4", { props: { placeholder: "Email" } }),
    div: leaf("div", "divider", "a5", { layout: { width: "fill" }, props: { orientation: "horizontal" } }),
    tab: leaf("tab", "table", "a6", { props: { columns: ["A", "B"], rows: [["1", "2"]] } }),
    brd: leaf("brd", "box", "a7", { style: { border: { top: { width: 1, style: "solid", color: "#ff0000" }, left: { width: 2, style: "solid", color: "#00ff00" } } } }),
    inst: leaf("inst", "instance", "a8", { componentId: "cta" }),
  },
});
export const RECTS = {
  root: { x: 0, y: 0, width: 390, height: 640 }, col: { x: 20, y: 30, width: 300, height: 400 }, txt: { x: 24, y: 40, width: 120.4, height: 20 },
  div: { x: 20, y: 200, width: 300, height: 1 },
};

/** Let a write finish: a fixed wait, then behind whatever hashing it still has queued. */
export const tick = async () => {
  await new Promise(r => setTimeout(r, 20));
  for (let i = 0; i < 4; i++) { await crypto.subtle.digest("SHA-256", new Uint8Array(1)); await new Promise(r => setTimeout(r, 1)); }
};

/** The page must be installed first. @param {any} page @param {{ options?: any, ast?: any, role?: string }} [o] */
export async function mount(page, { options = {}, ast = fixture(), role = "owner" } = {}) {
  const net = localRoom({ board: "b-insp", users: { "t-a": { user: "alice", role: "owner" }, "t-b": { user: "bob", role } }, clock: true });
  const join = (token, user) => createSession({ join: () => net.join(), token, board: "b-insp", client: `${user}-1`, user, clock: net.clock });
  const blobs = new Map(), cache = new Map(), toasts = [], owner = join("t-a", "alice"), S = role === "owner" ? owner : join("t-b", "bob");
  for (const s of new Set([owner, S])) {
    s.uploadBlob = async (hash, bytes) => { blobs.set(hash, new Uint8Array(bytes)); return true; };
    s.fetchAstBytes = async hash => blobs.get(hash);
  }
  net.settle();
  const made = await createUiArtboard(owner, { title: "Page", ast });
  net.settle();
  const id = made.id, host = page.doc.createElement("aside");
  page.doc.body.append(host);

  const h = { net, S, id, host, toasts, cache, loaded: true, sel: null, rects: structuredClone(RECTS), renders: 0 };
  const element = () => S.eds.board.doc.get(id), getAstHash = () => artboardOf(element())?.astSha256 ?? null;
  const getAst = () => (h.loaded ? cache.get(getAstHash()) ?? null : null);
  const sync = async () => { const hash = getAstHash(); if (!cache.has(hash)) cache.set(hash, await decodeAst(hash, blobs.get(hash))); };
  await sync();
  const real = createAstWriter(S, () => {});
  const writeAst = async (source, transform) => { h.writes++; await real(source, transform); await sync(); };
  const components = createComponentActions({
    session: S, writeAst, getNodeSelection: () => h.sel, toast: t => toasts.push(t),
    getAstState: () => ({ status: "ready", ast: getAst(), hash: getAstHash() }),
  });
  const inspector = createDesignInspector({
    session: S, getAst, getAstHash, writeAst, components, getNodeSelection: () => h.sel, setNodeSelection: next => { h.sel = next; },
    nodeRectOf: (_, nodeId) => h.rects[nodeId] ?? null, toast: t => toasts.push(t),
    onChange: () => { h.renders++; inspector.render(host); }, ...options,
  });
  return Object.assign(h, {
    inspector, writes: 0, element, sync, ast: () => cache.get(getAstHash()), node: nodeId => cache.get(getAstHash()).nodes[nodeId],
    /** Select a layer; null selects the artboard itself. */
    select(nodeId) {
      S.eds.board.select([id]);
      h.sel = nodeId ? { el: element(), ast: cache.get(getAstHash()), hash: getAstHash(), row: { nodeId } } : null;
      return inspector.render(host);
    },
    get: (attr, value = null) => host.all().find(e => e.attrs?.[attr] !== undefined && (value === null || e.attrs[attr] === value)),
    field: key => h.get("data-insp-input", key),
    error: key => h.get("data-insp-error", key)?.textContent ?? null,
    /** Every saved design is valid and can be drawn. @returns {Promise<string>} its HTML and CSS */
    async saved() {
      await tick();
      net.settle();
      await sync();
      assertValidUiAst(h.ast());
      inspector.render(host);
      const out = /** @type {any} */ (emitHtmlCss(h.ast(), {}));
      return typeof out === "string" ? out : `${out.css}\n${out.html}`;
    },
    /** Give a field a value, as leaving it does. */
    set(el, value) { el.value = value; el.fire("change", { target: el }); return h.saved(); },
    click(attr, value = null) { h.get(attr, value).click(); return h.saved(); },
  });
}
