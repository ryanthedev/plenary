import { test, expect } from "bun:test";
import { Editor } from "../../packages/core/editor.js";
import { makeElement } from "../../packages/core/model.js";
import { hitTest } from "../../packages/core/geometry.js";

test("click-by-click markup arrows stay free through previews, finish, duplicate and reload", () => {
  const ops = [];
  const target = makeElement("rectangle", { x: 200, y: 100, width: 100, height: 100 });
  const ed = new Editor({ scene: { elements: [target] }, onOp: op => ops.push(op) });
  ed.view = { x: 0, y: 0, scale: 1 };
  ed.markup = true;
  ed.setTool("arrow");
  const a = { x: 0, y: 150 }, b = { x: 200, y: 150 };
  ed.pointerDown(a); ed.pointerUp(a);
  ed.pointerMove(b); ed.pointerDown(b); ed.pointerUp(b);
  ed.finishPoly();
  expect(ops.some(op => op.transient)).toBe(true);
  expect(ops.some(op => !op.transient)).toBe(true);
  for (const op of ops) for (const el of op.elements) {
    expect(el.customData.markup).toBe(true);
    expect(el.endBinding).toBeFalsy();
  }
  expect(ed.tool).toBe("arrow");
  expect(ed.sel.size).toBe(0);
  ed.markup = false;
  ed.select([ops[0].elements[0].id]);
  ed.cloneSelection(0, 100);
  ed.load(ed.scene());
  expect(ed.doc.visible().filter(e => e.customData.markup)).toHaveLength(2);
  expect(hitTest(ed.doc, { x: 100, y: 150 }, 2)?.type).toBe("arrow");
  ed.doc.setMarkupVisible(false);
  expect(hitTest(ed.doc, { x: 100, y: 150 }, 2)).toBeFalsy();
  expect(ed.doc.visible().map(e => e.id)).toEqual([target.id]);
  ed.doc.setMarkupVisible(true);
  expect(ed.doc.visible()).toHaveLength(3);
});
