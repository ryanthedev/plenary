// @ts-check
import { artboardOf } from "../../../packages/core/artboard.js";
import { mergeUiAst } from "../../../packages/core/ui-ast.js";
import { astHash, decodeAst, encodeAst } from "./artboard-blob.js";

/** @typedef {import("../../../packages/core/ui-ast.js").UiAstDocument} Ast */
/** @typedef {{id:string, nodeId:string, hash:string, base:Ast, text:string}} Draft */

/** @param {Draft} draft @param {string} peer */
export function editText({ base, nodeId, text }, peer) {
  const node = base.nodes[nodeId];
  if (node?.type !== "text") throw new Error("Component text cannot be edited here");
  const prev = node.provenance;
  const provenance = {
    ...prev, lastEditedBy: "human", peer, lamport: (prev?.lamport ?? 0) + 1,
    humanEditedProps: [...new Set([...(prev?.humanEditedProps ?? []), "text"])],
  };
  return { ...base, nodes: { ...base.nodes, [nodeId]: { ...node, text, provenance } } };
}

/** @param {(draft:Draft,error:Error)=>void} recover */
export function createTextWriter(session, recover) {
  const board = session.eds.board;
  /** @type {Map<string,{hash:string, rev:number, geometry:string, settled:boolean, draft:Draft}>} */
  const recent = new Map();
  let checkedRevision = -1;
  const committed = id => session.connection.element("board", id);
  const pointer = id => artboardOf(committed(id));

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
        commit(saved.draft, true).catch(error => recover(saved.draft, error));
      }
    });
  });

  /** @param {Draft} draft */
  async function commit(draft, retry = false) {
    const { id, base, hash } = draft;
    const local = editText(draft, session.connection.client);
    for (;;) {
      const current = pointer(id);
      if (!current || !session.canWriteStream("board") || !board.doc.editable(board.doc.get(id)))
        throw new Error("Artboard is no longer editable");
      const rev = current.rev + 1;
      if (!Number.isSafeInteger(rev)) throw new Error("Artboard revision limit reached");
      const remoteHash = current.astSha256;
      const remote = remoteHash === hash ? base :
        await decodeAst(remoteHash, await session.fetchAstBytes(remoteHash));
      const node = remote.nodes[draft.nodeId];
      if (pointer(id)?.astSha256 !== remoteHash) continue;
      // A single catch-up batch can contain both our write and a later
      // edit of this node, including a deliberate return to the base text.
      if (retry && node?.type === "text" && (node.text === draft.text ||
          (node.provenance?.lamport ?? 0) > local.nodes[draft.nodeId].provenance.lamport)) return;
      const merged = remote === base ? local : mergeUiAst(base, local, remote);
      const bytes = encodeAst(merged);
      const astSha256 = await astHash(bytes);
      if (astSha256 === remoteHash) return;
      if (!await session.uploadBlob(astSha256, bytes, "application/octet-stream"))
        throw new Error("Artboard upload failed");
      const latest = pointer(id);
      if (latest?.astSha256 !== remoteHash || latest.rev !== current.rev) continue;
      const el = committed(id);
      if (!board.doc.editable(el)) throw new Error("Artboard is locked");
      const artboard = { ...latest, astSha256, rev };
      if (!session.connection.fitsArtboardOp(el, artboard)) throw new Error("Artboard pointer exceeds 1 KiB");
      let sent = false;
      session.act("board", ed => { sent = ed.setArtboardPointer(id, artboard); });
      if (!sent) throw new Error("Board write access required");
      recent.set(id, { hash:astSha256, rev, geometry:geometry(el), settled:false, draft });
      return;
    }
  }
  return commit;
}
