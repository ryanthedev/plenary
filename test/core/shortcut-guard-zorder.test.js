// @ts-check
import { describe, test, expect } from "bun:test";
import { Editor } from "../../packages/core/editor.js";
import { makeElement } from "../../packages/core/model.js";
import { RESERVED_COMBOS } from "../../web/core/settings.js";
import { buildCanvasMenuItems } from "../../web/adapters/dom/context-menu.js";

function setupEditorWithShapes(count = 2) {
  const ed = new Editor();
  ed.setSize(800, 600);
  const ids = [];
  ed.transact(tx => {
    for (let i = 0; i < count; i++) {
      const id = `r${i + 1}`;
      ids.push(id);
      tx.add(makeElement("rectangle", { id, x: i * 150, y: i * 40, width: 100, height: 80, roughness: 1 }));
    }
  });
  return { ed, ids };
}

describe("Editor.key Cmd/Ctrl+Alt guard (C1, C2)", () => {
  test("Cmd+Alt+G and Ctrl+Alt+G wrap and preserve groupIds, roughness and element order unchanged", () => {
    const { ed, ids } = setupEditorWithShapes(2);
    ed.select(ids);

    const beforeOrder = ed.doc.visible().map(e => e.id);
    const beforeRoughness = ids.map(id => ed.doc.get(id).roughness);
    const beforeGroups = ids.map(id => ed.doc.get(id).groupIds ?? []);

    for (const mods of [{cmd:true},{ctrl:true}]) {
      ed.select(ids);
      expect(ed.key("g", {...mods,alt:true})).toBe(true);
      expect(ed.selected()[0].type).toBe("frame");
      ed.undo();
    }

    expect(ed.doc.visible().map(e => e.id)).toEqual(beforeOrder);
    expect(ids.map(id => ed.doc.get(id).roughness)).toEqual(beforeRoughness);
    expect(ids.map(id => ed.doc.get(id).groupIds ?? [])).toEqual(beforeGroups);

    // Other Cmd/Ctrl+Alt chords also return false without side effects
    expect(ed.key("]", { cmd: true, alt: true })).toBe(false);
    expect(ed.key("a", { ctrl: true, alt: true })).toBe(false);
    expect(ed.doc.visible().map(e => e.id)).toEqual(beforeOrder);
  });

  test("Cmd+G still groups, Cmd+Shift+G still ungroups, Alt+A still aligns left, and plain G still toggles roughness", () => {
    const { ed, ids } = setupEditorWithShapes(2);
    ed.select(ids);

    // Cmd+G groups
    expect(ed.key("g", { cmd: true })).toBe(true);
    const g1 = ed.doc.get("r1").groupIds ?? [];
    const g2 = ed.doc.get("r2").groupIds ?? [];
    expect(g1.length).toBe(1);
    expect(g2).toEqual(g1);

    // Cmd+Shift+G ungroups
    expect(ed.key("g", { cmd: true, shift: true })).toBe(true);
    expect(ed.doc.get("r1").groupIds ?? []).toEqual([]);
    expect(ed.doc.get("r2").groupIds ?? []).toEqual([]);

    // Alt+A aligns left (r2.x moves from 150 to 0)
    expect(ed.doc.get("r2").x).toBe(150);
    expect(ed.key("a", { alt: true })).toBe(true);
    expect(ed.doc.get("r2").x).toBe(0);

    // Plain G toggles roughness (1 -> 0)
    expect(ed.doc.get("r1").roughness).toBe(1);
    expect(ed.key("g", {})).toBe(true);
    expect(ed.doc.get("r1").roughness).toBe(0);
    expect(ed.doc.get("r2").roughness).toBe(0);
  });

  test("text editing key handling is unchanged", () => {
    const { ed } = setupEditorWithShapes(1);
    ed.beginText(ed.doc.get("r1"), { x: 50, y: 40 });
    expect(ed.key("g", { cmd: true, alt: true })).toBe(false);
    expect(ed.text).toBeTruthy();
    expect(ed.key("escape", {})).toBe(true);
    expect(ed.text).toBeNull();
  });
});

describe("z-order shortcut labels match Editor.key behavior (C3, C4)", () => {
  test("RESERVED_COMBOS and context menu hints match Editor.key reorder for all four combos", () => {
    expect(RESERVED_COMBOS["Mod+]"]).toEqual({ label: "Bring to front", hard: false });
    expect(RESERVED_COMBOS["Mod+["]).toEqual({ label: "Send to back", hard: false });
    expect(RESERVED_COMBOS["]"]).toEqual({ label: "Bring forward / next view", hard: false });
    expect(RESERVED_COMBOS["["]).toEqual({ label: "Send backward / previous view", hard: false });

    const menuItems = buildCanvasMenuItems({
      mode: "element",
      may: true,
      canWrite: true,
      canPaste: true,
      canComment: true,
      canAnnotate: true,
      stream: "board",
      selected: [makeElement("rectangle", { id: "r1" })],
      layers: [],
      activeLayer: null,
      actions: {
        cut: () => {}, copy: () => {}, pasteHere: () => {}, duplicate: () => {}, del: () => {},
        group: () => {}, ungroup: () => {}, tidy: () => {}, reorder: () => {}, moveToLayer: () => {},
        toggleLock: () => {},
      },
    });
    const byId = new Map(menuItems.filter(i => i.id).map(i => [i.id, i]));
    expect(byId.get("bring-front")?.shortcut).toBe("⌘]");
    expect(byId.get("bring-forward")?.shortcut).toBe("]");
    expect(byId.get("send-backward")?.shortcut).toBe("[");
    expect(byId.get("send-back")?.shortcut).toBe("⌘[");

    // Drive Editor.key for all four combos on 3 overlapping stacked shapes [r1, r2, r3] (back -> front)
    const ed = new Editor();
    ed.setSize(800, 600);
    ed.transact(tx => {
      tx.add(makeElement("rectangle", { id: "r1", x: 0, y: 0, width: 100, height: 80, customData: { z: 1 } }));
      tx.add(makeElement("rectangle", { id: "r2", x: 20, y: 20, width: 100, height: 80, customData: { z: 2 } }));
      tx.add(makeElement("rectangle", { id: "r3", x: 40, y: 40, width: 100, height: 80, customData: { z: 3 } }));
    });
    const order = () => ed.doc.visible().map(e => e.id);
    expect(order()).toEqual(["r1", "r2", "r3"]);

    // Mod+] ("Bring to front" / ⌘]) moves r1 from back to front
    ed.select(["r1"]);
    expect(ed.key("]", { cmd: true })).toBe(true);
    expect(order()).toEqual(["r2", "r3", "r1"]);

    // Mod+[ ("Send to back" / ⌘[) moves r1 from front to back
    expect(ed.key("[", { cmd: true })).toBe(true);
    expect(order()).toEqual(["r1", "r2", "r3"]);

    // ] ("Bring forward" / ]) moves r1 forward by one step
    expect(ed.key("]", {})).toBe(true);
    expect(order()).toEqual(["r2", "r1", "r3"]);

    // [ ("Send backward" / [) moves r1 backward by one step
    expect(ed.key("[", {})).toBe(true);
    expect(order()).toEqual(["r1", "r2", "r3"]);
  });
});
