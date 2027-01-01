// @ts-check
// A run of edits to nested auto-layout frames, as an editor makes them: resizing, reparenting, deleting, undoing.
import { makeElement } from "../../../packages/core/model.js";

/** Three levels of frames that hug or fill, each with boxes, one with a label. */
export function layoutScene() {
  const stamp = { version: 1, versionNonce: 1, updated: 1, seed: 1 };
  const frame = (/** @type {string} */ id, /** @type {string | null} */ frameId, /** @type {string} */ dir, sizing = { w: "hug", h: "hug" }) => makeElement("frame", {
    ...stamp, id, frameId, width: 300, height: 200, customData: { autoLayout: { dir, gap: 8, pad: [4, 6, 8, 10] }, layoutChild: { sizing } },
  });
  const box = (/** @type {string} */ id, /** @type {string} */ frameId, /** @type {number} */ width, sizing = {}) => makeElement("rectangle", { ...stamp, id, frameId, width, height: 20, customData: { layoutChild: { sizing } } });
  return { elements: [
    frame("page", null, "column"), frame("row", "page", "row"), frame("side", "page", "column", { w: "fill", h: "hug" }), frame("deep", "row", "column"),
    box("a", "row", 40), box("b", "row", 60), box("c", "deep", 30), box("d", "deep", 50, { w: "fill" }), box("e", "side", 70), box("f", "page", 90),
    makeElement("text", { ...stamp, id: "label", containerId: "c", text: "Hi", width: 20, height: 20 }),
  ] };
}

/** @param {any} ed an Editor of `layoutScene()` @returns {Record<string, string>} every element's box after each step */
export function runLayoutEdits(ed) {
  const set = (/** @type {string} */ id, /** @type {Record<string, any>} */ patch) => () => ed.transact((/** @type {any} */ tx) => { Object.assign(tx.get(id), patch); });
  const steps = {
    resize: set("c", { width: 120 }),
    resizeAgain: set("c", { width: 45, height: 33 }),
    intoParent: set("b", { frameId: "page" }),
    intoNested: set("f", { frameId: "deep" }),
    frameMoves: set("deep", { frameId: "side" }),
    leaves: set("e", { frameId: null }),
    deletes: () => ed.deleteIds(["a"]),
    undoDelete: () => ed.undo(),
    deletesFrame: () => ed.deleteIds(["deep"]),
    undoFrame: () => ed.undo(),
  };
  /** @type {Record<string, string>} */
  const out = {};
  for (const [name, run] of Object.entries(steps)) {
    run();
    out[name] = ed.doc.live().map((/** @type {any} */ e) => `${e.id} ${e.x},${e.y} ${e.width}x${e.height}`).sort().join("; ");
  }
  return out;
}
