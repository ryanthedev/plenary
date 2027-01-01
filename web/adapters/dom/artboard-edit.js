// @ts-check
import { artboardOf } from "../../../packages/core/artboard.js";
import { updateNodeProps } from "./artboard-author.js";
import { mergeUiAst, nodeEditedFromBase } from "../../../packages/core/ui-ast.js";
import { astHash, decodeAst, encodeAst } from "./artboard-blob.js";

/** @typedef {import("../../../packages/core/ui-ast.js").UiAstDocument} Ast */
/** @typedef {{id:string, nodeId:string, hash:string, base:Ast, text:string}} Draft */

/** @param {Draft} draft @param {string} peer */
export function editText({ base, nodeId, text }, peer) {
  const node = base.nodes[nodeId];
  if (node?.type !== "text") throw new Error("Component text cannot be edited here");
  return updateNodeProps(base, nodeId, { text }, peer);
}

export function createTextWriter(session, recover) {
  const write = createAstWriter(session, recover);
  return (draft) => write(draft, (base, peer) => editText({ ...draft, base }, peer));
}

/** @typedef {{id:string, hash:string, base:Ast, nodeId?:string, text?:string}} Source */
/** @typedef {(base:Ast,peer:string)=>Ast} Transform */

// A snapshot supplies the values to restore, but the person invoking history
// owns the change. Otherwise AI protection can reject the inverse gesture.
/** @param {Ast} base @param {Ast} snapshot @param {Ast} remote @param {string} peer */
function historyEdit(base, snapshot, remote, peer) {
  const nodes = { ...snapshot.nodes };
  for (const [id, node] of Object.entries(nodes)) {
    const before = base.nodes[id];
    if (before && !nodeEditedFromBase(before, node)) continue;
    nodes[id] = {
      ...node,
      provenance: {
        ...node.provenance,
        lastEditedBy: "human",
        peer,
        lamport: Math.max(before?.provenance?.lamport ?? 0, remote.nodes[id]?.provenance?.lamport ?? 0) + 1,
      },
    };
  }
  return { ...snapshot, nodes };
}

export function createAstWriter(session, recover) {
  const queues = new Map();
  const board = session.eds.board;
  /** @type {Map<string,{hash:string, rev:number, geometry:string, settled:boolean, replay:boolean, draft:Source, local:Ast}>} */
  const recent = new Map();
  let checkedRevision = -1;
  const committed = (id) => session.connection.element("board", id);
  const pointer = (id) => artboardOf(committed(id));

  const geometry = ({ x, y, width, height, angle }) => JSON.stringify([x, y, width, height, angle]);

  // Two uploads can finish before either tab sees the other's op. Once the room
  // settles that version race, only the displaced writer rebases its draft.
  session.onHeard(() => {
    if (!recent.size) return;
    queueMicrotask(() => {
      if (session.pending || session.status !== "live") return;
      const revision = session.connection.streamDoc("board").rev;
      if (revision === checkedRevision) return;
      checkedRevision = revision;
      for (const [id, saved] of recent) {
        const now = pointer(id);
        if (now?.astSha256 === saved.hash) {
          saved.settled = true;
          saved.geometry = geometry(committed(id));
          continue;
        }
        recent.delete(id);
        if (!now || !session.canWriteStream("board")) continue;
        // A higher revision can displace a delayed write. Once our hash
        // settled, a higher revision supersedes it intentionally. Equal
        // revisions can still race, and a transform can carry an old hash.
        if (saved.settled && now.rev > saved.rev) continue;
        if (now.rev < saved.rev && geometry(committed(id)) === saved.geometry) continue;
        enqueue(saved.draft, () => saved.local, true, saved.replay).catch((error) => {
          board.flash = error.message;
          board.changed();
        });
      }
    });
  });

  /** @param {Source} draft @param {Transform} transform */
  async function commit(draft, transform, retry, replay, queued) {
    const { id, base, hash } = draft;
    let local;
    for (;;) {
      const current = pointer(id);
      if (!current || !session.canWriteStream("board") || !board.doc.editable(board.doc.get(id)))
        throw new Error("Artboard is no longer editable");
      const rev = current.rev + 1;
      if (!Number.isSafeInteger(rev)) throw new Error("Artboard revision limit reached");
      const remoteHash = current.astSha256;
      const remote =
        remoteHash === hash ? base : await decodeAst(remoteHash, await session.fetchAstBytes(remoteHash));
      if (queued && !retry && !replay && recent.get(id)?.hash === remoteHash && remoteHash !== hash)
        return commit({ ...draft, base: remote, hash: remoteHash }, transform, false, false, false);
      local ??= transform(base, session.connection.client);
      const node = remote.nodes[draft.nodeId];
      if (pointer(id)?.astSha256 !== remoteHash) continue;
      if (remote !== base && draft.nodeId && !retry) {
        for (
          let currentNode = remote.nodes[draft.nodeId];
          currentNode;
          currentNode = remote.nodes[currentNode.parentId]
        ) {
          if (
            currentNode.isDeleted ||
            (currentNode.provenance?.lockedByUser && !base.nodes[currentNode.id]?.provenance?.lockedByUser)
          )
            throw new Error("Node was deleted or locked");
          if (currentNode.parentId === null) break;
        }
      }
      // A single catch-up batch can contain both our write and a later
      // edit of this node, including a deliberate return to the base text.
      if (
        retry &&
        draft.text !== undefined &&
        node?.type === "text" &&
        (node.text === draft.text ||
          (node.provenance?.lamport ?? 0) > local.nodes[draft.nodeId].provenance.lamport)
      )
        return;
      const change = replay && remote !== base ? historyEdit(base, local, remote, session.connection.client) : local;
      const merged = remote === base ? local : mergeUiAst(base, change, remote);
      const bytes = encodeAst(merged);
      const astSha256 = await astHash(bytes);
      if (astSha256 === remoteHash) return;
      if (!(await session.uploadBlob(astSha256, bytes, "application/octet-stream")))
        throw new Error("Artboard upload failed");
      const latest = pointer(id);
      if (latest?.astSha256 !== remoteHash || latest.rev !== current.rev) continue;
      const el = committed(id);
      if (!session.canWriteStream("board") || !board.doc.editable(el)) throw new Error("Artboard is locked");
      const artboard = { ...latest, astSha256, rev };
      if (!session.connection.fitsArtboardOp(el, artboard)) throw new Error("Artboard pointer exceeds 1 KiB");
      let sent = false;
      // Replay the gesture delta against the then-current blob. Keep the
      // original bytes for exact undo when no other AST edit intervened.
      const replayAst = (undo) =>
        enqueue(
          { id, base: undo ? merged : remote, hash: undo ? astSha256 : remoteHash },
          () => (undo ? remote : merged),
          false,
          true,
        );
      session.act("board", (ed) => {
        sent = ed.setArtboardPointer(id, artboard, retry || replay ? false : replayAst);
      });
      if (!sent) throw new Error("Board write access required");
      recent.set(id, { hash: astSha256, rev, geometry: geometry(el), settled: false, replay, draft, local });
      return;
    }
  }
  /** @param {Source} draft @param {Transform} transform */
  function enqueue(draft, transform, retry = false, replay = false) {
    const previous = queues.get(draft.id);
    const run = () => commit(draft, transform, retry, replay, !!previous);
    const job = Promise.resolve(previous)
      .then(run, run)
      .catch((error) => {
        recover(draft, error);
        throw error;
      })
      .finally(() => {
        if (queues.get(draft.id) === job) queues.delete(draft.id);
      });
    queues.set(draft.id, job);
    return job;
  }
  return enqueue;
}
export * from "./artboard-author.js";
