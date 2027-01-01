// @ts-check
import { artboardOf } from "../../../packages/core/artboard.js";
import { makeElement } from "../../../packages/core/model.js";
import { updateNodeLayout, updateNodeProps } from "./artboard-author.js";
import { assertValidUiAst, mergeUiAst, nodeEditedFromBase } from "../../../packages/core/ui-ast.js";
import { astHash, decodeAst, encodeAst } from "./artboard-blob.js";

/** @typedef {import("../../../packages/core/ui-ast.js").UiAstDocument} Ast */
/**
 * The design at its element's size. A root with a fixed size of its own follows, unless someone locked it.
 * @param {Ast} ast @param {any} el @param {string} peer @returns {Ast}
 */
export function fitArtboard(ast, el, peer) {
  const width = Math.max(1, Math.abs(el?.width ?? ast.width)), height = Math.max(1, Math.abs(el?.height ?? ast.height));
  if (ast.width === width && ast.height === height) return ast;
  const { layout, provenance } = ast.nodes[ast.rootId];
  const fixed = {
    ...(typeof layout?.width === "number" && { width }),
    ...(typeof layout?.height === "number" && { height }),
  };
  const next = Object.keys(fixed).length && !provenance?.lockedByUser ? updateNodeLayout(ast, ast.rootId, fixed, peer) : ast;
  return { ...next, width, height };
}

/** @typedef {{id:string, nodeId:string, hash:string, base:Ast, text:string}} Draft */

/** @param {Draft} draft @param {string} peer */
export function editText({ base, nodeId, text }, peer) {
  const node = base.nodes[nodeId];
  if (node?.type !== "text") throw new Error("Component text cannot be edited here");
  return updateNodeProps(base, nodeId, { text }, peer);
}

/** @typedef {import("./artboard-store.js").AstStore} AstStore */
/** @typedef {(draft:Draft)=>Promise<void>} WriteText */
/** @returns {WriteText & {destroy():void}} */
export function createTextWriter(session, recover, opts) {
  const write = createAstWriter(session, recover, opts);
  return Object.assign(
    (/** @type {Draft} */ draft) => write(draft, (base, peer) => editText({ ...draft, base }, peer)),
    { destroy: write.destroy },
  );
}

/**
 * What an edit was made on. Without `base` it applies to whatever the artboard holds when it is written, and again to
 * whatever displaced it. `nodeIds` names every node a multi-selection edit touches. `refused` is for the writer's
 * `recover`: what this edit's maker does when it can't be saved. `grew`: has the edit changed since its transform last
 * ran? It is asked until the edit is committed, and a yes runs the transform again, so the save takes the change along.
 * @typedef {{id:string, hash?:string, base?:Ast|null, nodeId?:string, nodeIds?:string[], text?:string, history?:boolean, refused?:(error:Error)=>void, grew?:()=>boolean}} Source
 */
/** @typedef {(base:Ast,peer:string)=>Ast} Transform */
/** @typedef {{title?:string, hash:string}} Replay  the title and hash an exact replay returns to */
/** @typedef {{draft:Source, transform:Transform, retry?:boolean, replay?:Replay|null}} Job */

const SETTLED_LIMIT = 64;
/** @type {<T>(value: T) => T} */
const copy = (value) => JSON.parse(JSON.stringify(value));
/** @param {import("../../../packages/core/ui-ast.js").UINode | undefined} node */
const isContainer = (node) => node !== undefined && ["artboard", "box", "grid", "button", "badge", "table"].includes(node.type);

// A snapshot supplies the values to restore, but the person invoking history
// owns the change. Otherwise AI protection can reject the inverse gesture.
// A node the snapshot doesn't have stays as a tombstone: a concurrent edit of
// it then merges into the deletion instead of bringing the node back.
/** @param {Ast} base @param {Ast} snapshot @param {Ast} remote @param {string} peer */
function historyEdit(base, snapshot, remote, peer) {
  const nodes = { ...snapshot.nodes };
  const components = { ...snapshot.components };
  const stamp = (node, before, extra = []) => {
    const now = remote.nodes[node.id]?.provenance;
    return {
      ...node.provenance,
      lastEditedBy: "human",
      peer,
      lamport: Math.max(before?.provenance?.lamport ?? 0, node.provenance?.lamport ?? 0, now?.lamport ?? 0) + 1,
      ...(extra.length && { humanEditedProps: [...new Set([...(node.provenance?.humanEditedProps ?? []), ...extra])].sort() }),
    };
  };
  for (const [id, node] of Object.entries(nodes)) {
    const before = base.nodes[id];
    if (before && !nodeEditedFromBase(before, node)) continue;
    // Redoing an insertion answers the tombstone its undo left.
    const revive = !before && remote.nodes[id]?.isDeleted;
    nodes[id] = { ...node, ...(revive && { isDeleted: false }), provenance: stamp(node, before, revive ? ["isDeleted"] : []) };
  }
  const keepComponent = (id) => {
    if (!id || Object.hasOwn(components, id) || !base.components[id]) return;
    components[id] = base.components[id];
    for (const node of Object.values(components[id].nodes)) keepComponent(node.componentId);
  };
  for (const [id, node] of Object.entries(base.nodes)) {
    if (Object.hasOwn(nodes, id)) continue;
    // The parent may have turned back into something that holds no children (an instance that was detached).
    let parentId = node.parentId;
    while (parentId !== base.rootId && !isContainer(nodes[parentId] ?? base.nodes[parentId])) parentId = base.nodes[parentId].parentId;
    nodes[id] = { ...node, parentId, isDeleted: true, provenance: stamp(node, node, ["isDeleted"]) };
    keepComponent(node.componentId);
  }
  return { ...snapshot, components, nodes };
}

/**
 * Writes AST edits: one queue per artboard, each edit rebased on what the artboard holds by then. The returned function
 * takes the draft and its transform; `destroy()` stops following the room.
 * @param {any} session @param {(draft: Source, error: Error) => void} recover
 * @param {{ store?: AstStore | null, onCommit?: (id: string) => void }} [opts]
 *   store: the page's AST store. Without one every base is fetched and checked here.
 */
export function createAstWriter(session, recover, { store = null, onCommit = () => {} } = {}) {
  /** @type {Map<string,Promise<void>>} */
  const queues = new Map();
  const board = session.eds.board;
  /** @type {Map<string,{hash:string, rev:number, geometry:string, fileId:string|null, settled:boolean, job:Job}>} */
  const recent = new Map();
  let checkedRevision = -1, destroyed = false;
  const committed = (id) => session.connection.element("board", id);
  const pointer = (id) => {
    const el = committed(id);
    return el?.isDeleted ? null : artboardOf(el);
  };
  /** @param {string} hash @param {boolean} retry */
  const load = async (hash, retry) =>
    store ? store.load(hash, { retry }) : decodeAst(hash, await session.fetchAstBytes(hash));

  const geometry = ({ x, y, width, height, angle }) => JSON.stringify([x, y, width, height, angle]);

  function remember(id, saved) {
    recent.delete(id);
    if (destroyed) return;
    recent.set(id, saved);
    let settled = 0;
    for (const entry of recent.values()) if (entry.settled) settled++;
    for (const [key, entry] of recent) {
      if (settled <= SETTLED_LIMIT) break;
      if (!entry.settled) continue;
      recent.delete(key);
      settled--;
    }
  }

  // Two uploads can finish before either tab sees the other's op. Once the room
  // settles that version race, only the displaced writer rebases its draft.
  const unsubscribe = session.onHeard(() => {
    if (!recent.size) return;
    queueMicrotask(() => {
      if (destroyed || session.pending || session.status !== "live") return;
      const revision = session.connection.streamDoc("board").rev;
      if (revision === checkedRevision) return;
      checkedRevision = revision;
      for (const [id, saved] of [...recent]) {
        const now = pointer(id);
        if (now?.astSha256 === saved.hash) {
          remember(id, { ...saved, settled: true, geometry: geometry(committed(id)) });
          continue;
        }
        recent.delete(id);
        if (!now || !session.canWriteStream("board")) continue;
        // A higher revision can displace a delayed write. Once our hash
        // settled, a higher revision supersedes it intentionally. Equal
        // revisions can still race, and a transform can carry an old hash.
        if (saved.settled && now.rev > saved.rev) continue;
        // So can a poster finished for the design before ours: same place, another picture.
        const el = committed(id), reposted = !saved.settled && el.fileId !== saved.fileId;
        if (now.rev < saved.rev && !reposted && geometry(el) === saved.geometry) continue;
        enqueue({ ...saved.job, retry: true }).catch((error) => {
          board.flash = error.message;
          board.changed();
        });
      }
    });
  });

  /** @param {Job} job */
  async function commit({ draft, transform, retry = false, replay = null }) {
    const { id, hash } = draft;
    const base = draft.base ?? null;
    const named = draft.nodeIds ?? (draft.nodeId ? [draft.nodeId] : []);
    const grew = () => draft.grew?.() ?? false;
    let local;
    for (;;) {
      const current = pointer(id);
      if (!current || !session.canWriteStream("board") || !board.doc.editable(board.doc.get(id)))
        throw new Error("Artboard is no longer editable");
      const rev = current.rev + 1;
      if (!Number.isSafeInteger(rev)) throw new Error("Artboard revision limit reached");
      const remoteHash = current.astSha256;
      const rebased = base !== null && remoteHash !== hash;
      const remote = base !== null && !rebased ? base : await load(remoteHash, !retry);
      if (!retry && !replay && rebased && recent.get(id)?.hash === remoteHash)
        return commit({ draft: { ...draft, base: remote, hash: remoteHash }, transform });
      if (grew()) local = undefined;
      if (base === null) local = transform(remote, session.connection.client);
      else local ??= transform(base, session.connection.client);
      if (pointer(id)?.astSha256 !== remoteHash) continue;
      if (local === remote) return;
      if (rebased && !retry) {
        for (const nodeId of named) {
          for (let node = remote.nodes[nodeId]; node; node = remote.nodes[node.parentId]) {
            if (node.isDeleted || (node.provenance?.lockedByUser && !base.nodes[node.id]?.provenance?.lockedByUser))
              throw new Error("Node was deleted or locked");
            if (node.parentId === null) break;
          }
        }
      }
      // A single catch-up batch can contain both our write and a later
      // edit of this node, including a deliberate return to the base text.
      const node = remote.nodes[draft.nodeId];
      if (
        retry &&
        draft.text !== undefined &&
        node?.type === "text" &&
        (node.text === draft.text ||
          (node.provenance?.lamport ?? 0) > local.nodes[draft.nodeId].provenance.lamport)
      )
        return;
      let change = local;
      if (replay && (rebased || Object.keys(base.nodes).some((key) => !Object.hasOwn(local.nodes, key))))
        change = historyEdit(base, local, remote, session.connection.client);
      const merged = copy(rebased ? mergeUiAst(base, change, remote) : change);
      // An exact replay returns to a design this board has already saved: nothing to encode or upload.
      const known = replay && !rebased && change === local;
      const bytes = known ? null : encodeAst(merged);
      const astSha256 = known ? replay.hash : await astHash(bytes);
      if (grew()) continue;
      if (astSha256 === remoteHash) return;
      if (bytes && !(await session.uploadBlob(astSha256, bytes, "application/octet-stream")))
        throw new Error("Artboard upload failed");
      if (grew()) continue;
      const latest = pointer(id);
      if (latest?.astSha256 !== remoteHash || latest.rev !== current.rev) continue;
      const el = committed(id);
      if (!session.canWriteStream("board") || !board.doc.editable(el)) throw new Error("Artboard is locked");
      const artboard = { ...latest, astSha256, rev, width: merged.width, height: merged.height };
      // The title names the root node. An artboard titled otherwise keeps its title until the root is renamed.
      const name = merged.nodes[merged.rootId].name;
      const renamed = name !== remote.nodes[remote.rootId].name;
      if (renamed && (replay?.title ?? name)) artboard.title = String(replay?.title ?? name).slice(0, 120);
      if (!session.connection.fitsArtboardOp(el, artboard)) throw new Error("Artboard pointer exceeds 1 KiB");
      let sent = false;
      // Replay the gesture delta against the then-current blob. Keep the
      // original bytes for exact undo when no other AST edit intervened.
      const replayAst = (undo) =>
        enqueue({
          draft: { id, base: undo ? merged : remote, hash: undo ? astSha256 : remoteHash },
          transform: () => (undo ? remote : merged),
          replay: undo
            ? { hash: remoteHash, title: latest.title }
            : { hash: astSha256, title: artboard.title },
        });
      const keepsHistory = !retry && !replay && draft.history !== false;
      store?.set(astSha256, merged);
      session.act("board", (ed) => {
        sent = ed.setArtboardPointer(id, artboard, keepsHistory ? replayAst : false);
      });
      if (!sent) throw new Error("Board write access required");
      const saved = local;
      remember(id, {
        hash: astSha256,
        rev,
        geometry: geometry(el),
        fileId: el.fileId,
        settled: false,
        job: { draft, transform: base === null ? transform : () => saved, replay },
      });
      onCommit(id);
      return;
    }
  }
  /** @param {Job} job @returns {Promise<void>} */
  function enqueue(job) {
    const { id } = job.draft;
    const run = () => commit(job);
    const done = Promise.resolve(queues.get(id))
      .then(run, run)
      .catch((error) => {
        recover(job.draft, error);
        throw error;
      })
      .finally(() => {
        if (queues.get(id) === done) queues.delete(id);
      });
    queues.set(id, done);
    return done;
  }
  return Object.assign(
    (/** @type {Source} */ draft, /** @type {Transform} */ transform) => enqueue({ draft, transform }),
    {
      /** Is an edit of this artboard waiting or being saved? @param {string} id */
      busy: (id) => queues.has(id),
      destroy() {
        destroyed = true;
        unsubscribe?.();
        recent.clear();
      },
    },
  );
}

/**
 * Build a starter `ui-ast-v1` document that passes `assertValidUiAst`.
 * @param {{ title?: string, width?: number, height?: number }} [opts]
 * @returns {Ast}
 */
export function defaultStarterAst({ title = "UI Artboard", width = 390, height = 640 } = {}) {
  const safeW = Number.isFinite(width) && width > 0 ? Math.round(width) : 390;
  const safeH = Number.isFinite(height) && height > 0 ? Math.round(height) : 640;
  const safeTitle = String(title || "UI Artboard").slice(0, 120);
  /** @type {Ast} */
  const ast = {
    schema: "ui-ast-v1",
    rootId: "root",
    width: safeW,
    height: safeH,
    components: {},
    nodes: {
      root: {
        id: "root",
        type: "artboard",
        name: safeTitle,
        parentId: null,
        orderKey: "a0",
        layout: { display: "flex", direction: "column", gap: 16, padding: { top: 24, right: 24, bottom: 24, left: 24 } },
        style: { background: "#ffffff" },
      },
      heading: {
        id: "heading",
        type: "text",
        name: "Title",
        parentId: "root",
        orderKey: "a0",
        text: safeTitle,
        style: { color: "#18181B", typography: { size: 22, weight: 600 } },
      },
      card: {
        id: "card",
        type: "box",
        name: "Card",
        parentId: "root",
        orderKey: "a1",
        layout: { display: "flex", direction: "column", gap: 8, padding: { top: 16, right: 16, bottom: 16, left: 16 } },
        style: { background: "#F2F0EB", radius: 12 },
      },
      body: {
        id: "body",
        type: "text",
        name: "Subtitle",
        parentId: "card",
        orderKey: "a0",
        text: "Edit this artboard with the Design Inspector.",
        style: { color: "#52504A", typography: { size: 14, weight: 400 } },
      },
    },
  };
  assertValidUiAst(ast);
  return ast;
}

/**
 * An empty artboard: a white root that lays its children out in a column, as the starter's does.
 * @param {{ title?: string, width?: number, height?: number }} [opts]
 * @returns {Ast}
 */
export function blankAst(opts = {}) {
  const starter = defaultStarterAst(opts);
  return { ...starter, nodes: { [starter.rootId]: starter.nodes[starter.rootId] } };
}

/**
 * Create a new `ui-ast-v1` UIArtboard: encode, hash, and upload the AST blob first,
 * then insert one `image` element with `customData.artboard` (rev 1) in a single op.
 * A failed upload adds no element and rejects.
 * @param {any} session
 * @param {{ title?: string, width?: number, height?: number, x?: number, y?: number, ast?: Ast, store?: AstStore | null, onCommit?: (id: string) => void }} [opts]
 */
export async function createUiArtboard(session, { title = "UI Artboard", width = 390, height = 640, x, y, ast: customAst, store = null, onCommit = () => {} } = {}) {
  if (!session?.canWriteStream?.("board")) throw new Error("Board write access required");
  const ast = customAst ?? defaultStarterAst({ title, width, height });
  assertValidUiAst(ast);
  const w = Number.isFinite(ast.width) && ast.width > 0 ? ast.width : width;
  const h = Number.isFinite(ast.height) && ast.height > 0 ? ast.height : height;
  const bytes = encodeAst(ast);
  const astSha256 = await astHash(bytes);
  const uploaded = await session.uploadBlob(astSha256, bytes, "application/octet-stream");
  if (!uploaded) throw new Error("Artboard upload failed");
  if (!session.canWriteStream("board")) throw new Error("Board write access required");

  const board = session.eds.board;
  const center = board.toWorld({ x: (board.size?.w ?? 800) / 2, y: (board.size?.h ?? 600) / 2 });
  const px = Number.isFinite(x) ? x : Math.round(center.x - w / 2);
  const py = Number.isFinite(y) ? y : Math.round(center.y - h / 2);
  const pointer = {
    kind: /** @type {const} */ ("ui-ast-v1"),
    astSha256,
    rev: 1,
    width: w,
    height: h,
    title: String(title || "UI Artboard").slice(0, 120),
  };
  const el = makeElement("image", {
    x: px,
    y: py,
    width: w,
    height: h,
    customData: {
      layer: board.activeLayer,
      z: board.doc.maxZ(board.activeLayer) + 1,
      artboard: pointer,
    },
  });
  if (session.connection?.fitsArtboardOp && !session.connection.fitsArtboardOp(el, pointer)) {
    throw new Error("Artboard pointer exceeds 1 KiB");
  }
  store?.set(astSha256, ast);
  let added = false;
  const acted = session.act("board", ed => {
    ed.transact(tx => {
      tx.add(el);
    });
    ed.select([el.id]);
    added = true;
  });
  if (!acted || !added) throw new Error("Board write access required");
  onCommit(el.id);
  return { id: el.id, ast, hash: astSha256, pointer };
}
export * from "./artboard-author.js";
