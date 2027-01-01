import { test, expect } from "bun:test";
import * as edit from "../../web/adapters/dom/artboard-edit.js";
import { assertValidUiAst, mergeUiAst, getOrderedChildren } from "../../packages/core/ui-ast.js";
import { emitHtmlCss, emitReactTailwind } from "../../packages/core/ui-ast-emit.js";

const node = (id, type, parentId = null, orderKey = "a0") => ({ id, type, parentId, orderKey });
const base = {
  schema: "ui-ast-v1",
  rootId: "r",
  width: 400,
  height: 300,
  nodes: {
    r: node("r", "artboard"),
    a: node("a", "box", "r"),
    b: node("b", "box", "r"),
    t: { ...node("t", "text", "a"), text: "sample" },
    i: { ...node("i", "instance", "r", "a1"), componentId: "c" },
  },
  components: {
    c: { id: "c", rootId: "x", nodes: { x: node("x", "box"), y: node("y", "text", "x") }, variants: { blue: {} } },
  },
};
test("deleted subtree omitted and root protected", () => {
  for (const [id, value] of [
    ["r", false],
    ["t", 0],
  ]) {
    const d = structuredClone(base);
    d.nodes[id].isDeleted = value;
    expect(() => assertValidUiAst(d)).toThrow();
  }
  const d = edit.deleteNode(base, "a", "p");
  expect(d.nodes.t).toEqual(base.nodes.t);
  for (const emit of [emitHtmlCss, emitReactTailwind]) expect(JSON.stringify(emit(d))).not.toContain("sample");
});
for (const [name, id, path, ...args] of [
  ["updateNodeLayout", "a", "layout.gap", { gap: 5 }],
  ["updateNodeStyle", "a", "style.opacity", { opacity: 0.2 }],
  ["updateNodeProps", "t", "text", { text: "new" }],
  ["renameNode", "a", "name", "A"],
  ["toggleNodeVisibility", "a", "visible"],
  ["toggleNodeLock", "a", "provenance.lockedByUser"],
  ["toggleAbsoluteBreakout", "a", "layout.position"],
  ["deleteNode", "a", "isDeleted"],
  ["reparentNode", "t", "parentId", "b", 0],
  ["reorderNode", "i", "orderKey", 1],
  ["insertNode", "a", "parentId", { type: "text" }, 0],
  ["duplicateNode", "a", "parentId"],
  ["setInstanceVariant", "i", "variant", "blue"],
  ["setInstanceOverride", "i", "overrides.y.text", "y", { text: "abc" }],
  ["detachNodeInstance", "i", "type"],
])
  test(name, () => {
    const snapshot = structuredClone(base);
    const apply = (d) => edit[name](d, id, ...args, "p");
    const d = apply(base);
    assertValidUiAst(d);
    const target = ["insertNode", "duplicateNode"].includes(name)
      ? Object.values(d.nodes).find((n) => !base.nodes[n.id])
      : d.nodes[id];
    expect(target.provenance).toMatchObject({ lastEditedBy: "human", peer: "p", lamport: 1 });
    expect(target.provenance.humanEditedProps).toContain(path);
    expect(() => apply(edit.deleteNode(base, id, "q"))).toThrow();
    if (name !== "toggleNodeLock") expect(() => apply(edit.toggleNodeLock(base, id, "q"))).toThrow();
    expect(base).toEqual(snapshot);
    if (name === "reorderNode") expect(getOrderedChildren(d.nodes, "r").map((n) => n.id)).toEqual(["a", "i", "b"]);
    if (name === "duplicateNode") expect(getOrderedChildren(d.nodes, target.id)[0].text).toBe("sample");
    const merged = mergeUiAst(base, d, edit.renameNode(base, "b", "remote", "q"));
    expect(merged.nodes.b.name).toBe("remote");
    expect(merged.nodes[target.id][path.split(".")[0]]).toEqual(target[path.split(".")[0]]);
  });

import { createSession } from "../../web/core/session.js";
import { browserClock } from "../../web/adapters/clock/browser.js";
import { localRoom } from "../../web/adapters/transport/local.js";
import { makeElement } from "../../packages/core/model.js";
import { encodeAst, decodeAst, astHash } from "../../web/adapters/dom/artboard-blob.js";

test.each([false, true])("two writers, interleaved geometry and rebased undo/redo (AI origin %s)", async (ai) => {
  const room = localRoom({ users: { a: { user: "a", role: "owner" }, b: { user: "b", role: "editor" } } });
  const original = structuredClone(base);
  if (ai) original.nodes.t.provenance = { lastEditedBy: "ai", peer: "generator", lamport: 4 };
  const bytes = encodeAst(original),
    hash = await astHash(bytes),
    blobs = new Map([[hash, bytes]]);
  const users = ["a", "b"].map((token) => {
    const s = createSession({ join: () => room.join(), token, client: token, board: "b1", clock: browserClock() });
    s.fetchAstBytes = async (key) => blobs.get(key);
    s.uploadBlob = async (key, data) => !!blobs.set(key, data);
    return s;
  });
  room.settle();
  const el = makeElement("image", { width: 400, height: 300, fileId: "a".repeat(40) });
  el.customData.artboard = { kind: "ui-ast-v1", width: 400, height: 300, rev: 0, astSha256: hash };
  users[0].act("board", (ed) => ed.transact((tx) => tx.add(el)));
  room.settle();
  const errors = [],
    writers = users.map((s) => edit.createAstWriter(s, (_, e) => errors.push(e)));
  const ed = users[0].eds.board;
  const read = async () => {
    room.settle();
    const key = ed.doc.get(el.id).customData.artboard.astSha256;
    return { id: el.id, hash: key, base: await decodeAst(key, blobs.get(key)) };
  };
  await writers[0](await read(), (d, p) => edit.deleteNode(d, "t", p));
  room.settle();
  ed.transact((tx) => {
    tx.get(el.id).x = 80;
  });
  await writers[1](await read(), (d, p) => edit.renameNode(d, "b", "remote", p));
  room.settle();
  ed.undo();
  expect((await read()).base.nodes.b.name).toBe("remote");
  await ed.undo();
  const restored = (await read()).base;
  expect(restored.nodes.t.isDeleted).toBeFalsy();
  expect(restored.nodes.b.name).toBe("remote");
  expect(restored.nodes.t.provenance).toMatchObject({
    lastEditedBy: "human", peer: users[0].connection.client, lamport: ai ? 6 : 2, humanEditedProps: ["isDeleted"],
  });
  await ed.redo();
  const redone = (await read()).base;
  expect(redone.nodes.t.isDeleted).toBe(true);
  expect(redone.nodes.t.provenance.lamport).toBe(ai ? 7 : 3);
  expect(redone.nodes.b).toEqual(restored.nodes.b);
  expect(errors).toEqual([]);
  for (const s of users) s.connection.close();
});

test("structure guards, retained tombstones, tied keys and repeated edits", () => {
  for (const parent of ["t", "a", "i"]) expect(() => edit.reparentNode(base, "a", parent, 0, "p")).toThrow();
  for (const name of ["deleteNode", "duplicateNode"]) expect(() => edit[name](base, "r", "p")).toThrow();
  expect(() => edit.reparentNode(base, "r", "a", 0, "p")).toThrow();
  expect(() => edit.setInstanceVariant(base, "a", "blue", "p")).toThrow();
  const first = edit.updateNodeLayout(base, "a", { gap: 2 }, "p");
  const second = edit.updateNodeLayout(first, "a", { gap: 3 }, "p");
  expect(second.nodes.a.provenance).toMatchObject({ lamport: 2, humanEditedProps: ["layout.gap"] });
  const inserted = edit.insertNode(base, "a", { type: "text" }, 0, "p");
  const id = getOrderedChildren(inserted.nodes, "a")[0].id;
  const deleted = edit.deleteNode(inserted, id, "p");
  const copied = edit.duplicateNode(deleted, "a", "p");
  expect(copied.nodes[id].isDeleted).toBe(true);
  const clone = getOrderedChildren(copied.nodes, "r")[1];
  expect(getOrderedChildren(copied.nodes, clone.id)).toHaveLength(1);
});
