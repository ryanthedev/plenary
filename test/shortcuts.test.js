import { test, expect } from "bun:test";
import { Editor } from "../packages/core/editor.js";
import { makeElement } from "../packages/core/model.js";
import { SHORTCUTS } from "../packages/core/shortcuts.js";
import { resolveKeybind } from "../web/core/settings.js";

function scene(count = 1) {
  const ed = new Editor();
  ed.setSize(800, 600);
  for (let i = 0; i < count; i++)
    ed.transact((tx) =>
      tx.add(
        makeElement("rectangle", {
          id: "r" + i,
          x: 200 - i * 70,
          y: 40,
          width: 40,
          height: 40,
          backgroundColor: "#000000",
        }),
      ),
    );
  ed.select(ed.doc.visible().map((e) => e.id));
  return ed;
}
for (const [, rows] of SHORTCUTS)
  for (const [label, , probe] of rows)
    if (probe)
      test(label, () => {
        const [k, m, setup] = probe;
        const ed = scene({ sel2: 2, sel3: 3, two: 2, frames: 2 }[setup] ?? (setup ? 1 : 0));
        if (setup === "hand") ed.setTool("hand");
        if (setup === "redo") ed.undo();
        if (setup === "two") ed.select(["r1"]);
        if (setup === "frames" || setup === "frame" || setup === "child") ed.key("g", { cmd: true, alt: true });
        if (setup === "child") ed.select(["r0"]);
        expect(ed.key(k, m)).toBe(true);
      });
test("frame wrap and inferred row order undo separately", () => {
  const ed = scene(2);
  ed.key("g", { ctrl: true, alt: true });
  const f = ed.selected()[0];
  expect(f).toMatchObject({ type: "frame", x: 130, width: 110 });
  ed.key("a", { shift: true });
  expect(ed.doc.get(f.id).customData.autoLayout.dir).toBe("row");
  expect(ed.doc.get("r1").x).toBeLessThan(ed.doc.get("r0").x);
  ed.undo();
  expect(ed.doc.get("r0").x).toBe(200);
  ed.undo();
  expect(ed.doc.get(f.id)).toBeFalsy();
});
test("nested frames and groups", () => {
  const ed = scene();
  ed.transact((tx) => {
    for (const [id, frameId] of [
      ["outer", null],
      ["inner", "outer"],
    ])
      tx.add(makeElement("frame", { id, frameId, x: 0, y: 0, width: 400, height: 200 }));
    Object.assign(tx.get("r0"), { frameId: "inner", groupIds: ["g", "h"] });
  });
  ed.select([]);
  const p = ed.toScreen({ x: 220, y: 60 });
  const click = (m) => {
    ed.pointerDown(p, m);
    ed.pointerUp(p, m);
  };
  click({});
  expect([...ed.sel]).toEqual(["outer"]);
  click({ clickCount: 2 });
  expect([...ed.sel]).toEqual(["inner"]);
  click({ cmd: true });
  expect([...ed.sel]).toEqual(["r0"]);
  expect(ed.scopeStack.length).toBe(4);
  ed.key("enter", { shift: true });
  expect(ed.scopeStack.length).toBe(3);
  ed.key("escape");
  expect(ed.scopeStack.length).toBe(2);
});
test("panel alias and explicit override", () => {
  const keybinds = { "action.panel": "P" };
  expect(resolveKeybind({ keybinds }, "Mod+\\")?.action).toBe("action.panel");
  keybinds["action.views"] = "Mod+\\";
  expect(resolveKeybind({ keybinds }, "Mod+\\")?.action).toBe("action.views");
});
