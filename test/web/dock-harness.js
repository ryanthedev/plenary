// A dock on a stub page over the in-page room, with the component actions the app gives it.
import { createOutlineDock } from "../../web/adapters/dom/outline-dock.js";
import { createComponentActions } from "../../web/adapters/dom/component-actions.js";
import { createAstWriter } from "../../web/adapters/dom/artboard-edit.js";
import { createAstStore } from "../../web/adapters/dom/artboard-store.js";
import { decodeAst } from "../../web/adapters/dom/artboard-blob.js";
import { artboardOf } from "../../packages/core/artboard.js";
import { localRoom } from "../../web/adapters/transport/local.js";
import { createSession } from "../../web/core/session.js";
import { installPage } from "./stub-page.js";

export const find = (root, test) => root.all().find(test);
export const findAll = (root, test) => root.all().filter(test);
export const attr = (root, name, value) => find(root, e => (value === undefined ? name in (e.attrs ?? {}) : e.attrs?.[name] === value));

/** `store`: the page's own AST store with these options, loading as the app does, in place of every design being at hand. */
export function dockHarness({ store: storeOptions = null, ...options } = {}) {
  const page = installPage(), blobs = new Map(), asts = new Map(), states = new Map(), toasts = [];
  const net = localRoom({ board: "b-dock", users: { t: { user: "alice", role: "owner" } }, clock: true });
  const S = createSession({ join: () => net.join(), token: "t", board: "b-dock", client: "alice-1", user: "alice", clock: net.clock });
  S.uploadBlob = async (hash, bytes) => { blobs.set(hash, new Uint8Array(bytes)); return true; };
  S.fetchAstBytes = async hash => { if (!blobs.has(hash)) throw new Error("missing blob"); return blobs.get(hash); };
  net.settle();
  const host = page.doc.createElement("aside");
  page.doc.body.append(host);
  let node = null, changes = 0;
  const hash = id => artboardOf(S.eds.board.doc.get(id))?.astSha256 ?? null;
  const store = storeOptions && createAstStore(S, { inUse: () => new Set(S.eds.board.doc.live().map(e => hash(e.id)).filter(Boolean)), onChange: () => { changes++; }, ...storeOptions });
  const stored = id => {
    const h = hash(id), ast = store.get(h);
    if (ast) return { status: "ready", ast, hash: h };
    if (!store.failed.has(h) && store.admits()) store.load(h).catch(() => {});
    return { status: store.failed.has(h) ? "failed" : "loading", ast: null, hash: h };
  };
  const getAstState = id => states.get(id) ?? (store ? stored(id) : asts.has(hash(id)) ? { status: "ready", ast: asts.get(hash(id)), hash: hash(id) } : { status: "loading", ast: null, hash: hash(id) });
  const getAst = id => getAstState(id).ast, writeAst = createAstWriter(S, () => {});
  const onChange = () => { changes++; }, toast = text => toasts.push(text);
  const actions = createComponentActions({ session: S, getAstState, writeAst, getNodeSelection: () => node, toast, onChange, readAst: store?.read ?? null });
  const dock = createOutlineDock({
    session: S, getAst, getAstHash: hash, getAstState, getNodeSelection: () => node, writeAst, onChange, toast, components: actions,
    selectElement: id => { node = null; S.eds.board.select([id]); },
    selectArtboardNode: (id, nodeId) => { S.eds.board.select([id]); node = { el: S.eds.board.doc.get(id), row: { nodeId } }; },
    ...options,
  });
  return {
    page, net, S, host, dock, actions, toasts, states, getAst, store, blobs,
    get changes() { return changes; },
    select: (id, nodeId) => { S.eds.board.select([id]); node = nodeId ? { el: S.eds.board.doc.get(id), row: { nodeId } } : null; },
    render: o => dock.render(host, o),
    /** Let writes finish, then load every design the board points at. */
    async settle() {
      for (let i = 0; i < 6; i++) { await crypto.subtle.digest("SHA-256", new Uint8Array(1)); await new Promise(r => setTimeout(r, 4)); net.settle(); }
      for (const el of S.eds.board.doc.live()) { const h = hash(el.id); if (h && blobs.has(h) && !asts.has(h)) asts.set(h, await decodeAst(h, blobs.get(h))); }
    },
  };
}
