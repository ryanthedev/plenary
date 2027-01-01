// The Outline's index, filter, names and order, and what a render of the dock keeps.
import { afterAll, describe, expect, test } from "bun:test";
import { astChildIndex, buildOutlineModel, filterOutline, planNativeReorder } from "../../web/adapters/dom/outline-dock.js";
import { createUiArtboard } from "../../web/adapters/dom/artboard-edit.js";
import { getOrderedChildren } from "../../packages/core/ui-ast.js";
import { makeElement } from "../../packages/core/model.js";
import { artboardOf } from "../../packages/core/artboard.js";
import { attr, dockHarness, find, findAll } from "./dock-harness.js";
import { restoreGlobals } from "./stub-page.js";

afterAll(restoreGlobals);

function bigAst(count) {
  const nodes = { root: { id: "root", type: "artboard", parentId: null, orderKey: "a0", name: "Root" } };
  for (let i = 1; i < count; i++) nodes[`n${i}`] = { id: `n${i}`, type: i % 7 ? "text" : "box", parentId: i < 20 ? "root" : `n${Math.floor(i / 7) * 7 % 140 || 7}`, orderKey: `a${(i * 37) % 10}`, name: `Node ${i}`, ...(i % 50 === 0 ? { isDeleted: true } : {}) };
  for (let i = 7; i <= 140; i += 7) nodes[`n${i}`].parentId = i < 20 ? "root" : `n${Math.floor(i / 14) * 7}`;
  return { rootId: "root", nodes };
}
const board = (els, rev = 1) => ({ rev, live: () => els, get: id => els.find(e => e.id === id) });
const artboardEl = id => makeElement("image", { id, width: 10, height: 10, customData: { artboard: { kind: "ui-ast-v1", astSha256: "a".repeat(64), rev: 1, width: 10, height: 10, title: "Big" } } });
const keys = host => findAll(host, e => e.attrs?.role === "treeitem").map(e => e.attrs["data-outline-key"]);
const rect = (id, z, extra = {}) => makeElement("rectangle", { id, x: 0, y: 0, width: 10, height: 10, ...extra, customData: { layer: "base", z, style: {}, name: id, ...extra.customData } });
const add = (h, ...els) => { h.S.act("board", ed => ed.transact(tx => els.forEach(e => tx.add(e)))); h.net.settle(); };
const row = (h, key) => attr(h.host, "data-outline-key", key);

describe("child index", () => {
  test("a 500-node design is read once, whatever its depth, in getOrderedChildren's order", () => {
    const ast = bigAst(500);
    let scans = 0;
    const counted = { rootId: "root", nodes: new Proxy(ast.nodes, { ownKeys: t => { scans++; return Reflect.ownKeys(t); } }) };
    const el = artboardEl("big");
    expect(artboardOf(el)).not.toBeNull();
    const build = a => buildOutlineModel({ doc: board([el]), getAst: () => a, selectedElementIds: new Set() });
    const roots = build(counted);
    expect(scans).toBe(1);
    build(counted);
    expect(scans).toBe(1);
    let rows = 0;
    const check = (r, id) => {
      rows++;
      expect(r.children.map(c => c.nodeId)).toEqual(getOrderedChildren(ast.nodes, id).filter(n => !n.isDeleted).map(n => n.id));
      for (const c of r.children) check(c, c.nodeId);
    };
    check(roots[0], "root");
    expect(rows).toBeGreaterThan(400);

    const time = fn => {
      const copies = Array.from({ length: 400 }, () => ({ rootId: "root", nodes: { ...ast.nodes } }));
      const t = copies.map(a => { const at = performance.now(); fn(a); return performance.now() - at; }).sort((x, y) => x - y);
      return `p50 ${t[200].toFixed(3)} ms, p95 ${t[380].toFixed(3)} ms`;
    };
    time(build);
    console.log(`500-node Outline: child index ${time(astChildIndex)}; index and rows ${time(build)}; target 0.2 ms`);
  });
});

describe("rows", () => {
  test("loose styled shapes and their groups are listed; plain drawings are not", () => {
    const els = [rect("styled", 1), makeElement("rectangle", { id: "plain", width: 5, height: 5 }), rect("g-a", 3, { groupIds: ["g"], customData: { groupNames: { g: "Buttons" } } }), makeElement("rectangle", { id: "g-b", width: 5, height: 5, groupIds: ["g"] })];
    const roots = buildOutlineModel({ doc: board(els), getAst: () => null, selectedElementIds: new Set() });
    expect(roots.map(r => [r.kind, r.label])).toEqual([["native-el", "styled"], ["native-group", "Buttons"]]);
    expect(roots[1].children.map(r => r.elementId)).toEqual(["g-a", "g-b"]);
  });

  test("filter keeps matches and what leads to them", () => {
    const roots = buildOutlineModel({ doc: board([artboardEl("big")]), getAst: () => bigAst(150), selectedElementIds: new Set() });
    const hit = filterOutline(roots, "NODE 41");
    const path = [];
    for (let r = hit[0]; r; r = r.children[0]) { expect(r.children.length).toBeLessThanOrEqual(1); path.push(r.label); }
    expect(path.at(-1)).toBe("Node 41");
    expect(filterOutline(roots, "nothing like it")).toEqual([]);
    expect(filterOutline(roots, " ")).toBe(roots);
  });

  test("typing in the filter narrows the tree around the field in use", () => {
    const h = dockHarness();
    add(h, rect("alpha", 1), rect("beta", 2));
    h.render();
    const field = attr(h.host, "data-outline-filter");
    field.focus();
    field.value = "bet";
    field.fire("input");
    expect(keys(h.host)).toEqual(["el:beta"]);
    add(h, rect("better", 3));
    expect(h.render()).toBe(true);   // a remote change while the field has the focus
    expect(keys(h.host)).toEqual(["el:beta", "el:better"]);
    expect(attr(h.host, "data-outline-filter")).toBe(field);
    field.value = "zzz";
    field.fire("input");
    expect(attr(h.host, "data-outline-no-match")).toBeDefined();
  });

  test("names are text, whatever they hold", () => {
    const h = dockHarness(), evil = "<img src=x onerror=alert(1)>";
    add(h, rect("x", 1, { customData: { name: evil } }));
    h.render();
    expect(find(h.host, e => e.className === "outline-row-label").textContent).toBe(evil);
    expect(find(h.host, e => e.tagName === "IMG")).toBeUndefined();
  });

  test("New Artboard passes the chosen size", () => {
    const made = [], presets = [{ id: "mobile", label: "Mobile" }, { id: "card", label: "Card" }];
    const h = dockHarness({ newArtboard: p => made.push(p), artboardPresets: presets });
    h.render();
    const select = attr(h.host, "data-artboard-preset");
    select.value = "card";
    select.fire("change");
    attr(h.host, "data-new-artboard").click();
    expect(made).toEqual([presets[1]]);
  });
});

describe("rename", () => {
  const rename = (h, key, name, end = "Enter") => {
    row(h, key).fire("keydown", { key: "F2" });
    const input = attr(h.host, "data-outline-rename", key);
    expect(h.page.doc.activeElement).toBe(input);
    input.value = name;
    input.fire("input");
    input.fire("keydown", { key: end });
    return input;
  };

  test("an artboard's root keeps the name in its design and its pointer", async () => {
    const h = dockHarness(), ab = await createUiArtboard(h.S, { title: "Login" });
    await h.settle();
    h.render();
    rename(h, `el:${ab.id}`, "Sign in");
    expect(attr(h.host, "data-outline-rename")).toBeUndefined();   // at once, though a field had the focus
    await h.settle();
    h.render();
    expect(h.getAst(ab.id).nodes[h.getAst(ab.id).rootId].name).toBe("Sign in");
    expect(row(h, `el:${ab.id}`).textContent).toContain("Sign in");
  });

  test("a group's name lives on its members; Escape drops the draft; double-click starts one", () => {
    const h = dockHarness();
    add(h, rect("a", 1, { groupIds: ["g"] }), rect("b", 2, { groupIds: ["g"] }));
    h.render();
    rename(h, "grp::g", "Nope", "Escape");
    expect(row(h, "grp::g").textContent).toContain("Group (2)");
    expect(h.page.doc.activeElement).toBe(row(h, "grp::g"));
    rename(h, "grp::g", "Actions");
    expect(row(h, "grp::g").textContent).toContain("Actions");
    expect(h.S.eds.board.doc.get("b").customData.groupNames).toEqual({ g: "Actions" });
    h.S.act("board", ed => ed.undo());
    h.render();
    expect(row(h, "grp::g").textContent).toContain("Group (2)");
    find(row(h, "grp::g"), e => e.className === "outline-row-label").fire("click", { detail: 2 });
    expect(attr(h.host, "data-outline-rename", "grp::g")).toBeDefined();
  });
});

describe("native order", () => {
  test("a frame moves with what is in it, in one undo step, and the order is saved", () => {
    const h = dockHarness();
    add(h, makeElement("frame", { id: "f", name: "F", width: 9, height: 9, customData: { layer: "base", z: 1 } }), rect("in", 2, { frameId: "f" }), rect("a", 3), rect("b", 4));
    h.render();
    expect(keys(h.host).filter(k => k !== "el:in")).toEqual(["el:f", "el:a", "el:b"]);
    row(h, "el:f").fire("dragstart");
    row(h, "el:a").fire("drop", { dropPosition: "after" });
    h.net.settle();
    expect(h.S.connection.element("board", "f").customData.z).toBeGreaterThan(3);
    expect(h.S.eds.board.doc.live().map(e => e.id)).toEqual(["a", "f", "in", "b"]);
    expect(keys(h.host).filter(k => k !== "el:in")).toEqual(["el:a", "el:f", "el:b"]);
    h.S.act("board", ed => ed.undo());
    expect(h.S.eds.board.doc.live().map(e => e.id)).toEqual(["f", "in", "a", "b"]);
  });

  test("equal z values are spread; other layers, other parents and locked rows are refused", () => {
    const h = dockHarness();
    add(h, rect("a", 1), rect("b", 1), rect("c", 1), rect("up", 1, { customData: { layer: "other", z: 1, style: {} } }), rect("locked", 9, { locked: true }));
    const { doc } = h.S.eds.board, base = doc.live().filter(e => ["a", "b", "c"].includes(e.id)).map(e => e.id);
    h.render();
    row(h, `el:${base[2]}`).fire("dragstart");
    row(h, `el:${base[1]}`).fire("drop", { dropPosition: "before" });
    expect(doc.live().filter(e => base.includes(e.id)).map(e => e.id)).toEqual([base[0], base[2], base[1]]);
    expect(planNativeReorder(doc, ["a"], ["up"], "after")).toBeNull();
    const rev = doc.rev;
    row(h, "el:locked").fire("dragstart");
    row(h, "el:a").fire("drop", { dropPosition: "before" });
    expect(doc.rev).toBe(rev);
  });

  test("dragging a filtered group moves the members the filter hides", () => {
    const h = dockHarness();
    add(h, rect("one", 1, { groupIds: ["g"] }), rect("two", 2, { groupIds: ["g"] }), rect("one-more", 3));
    h.render();
    const field = attr(h.host, "data-outline-filter");
    field.value = "one";
    field.fire("input");
    expect(keys(h.host)).toEqual(["grp::g", "el:one", "el:one-more"]);
    row(h, "grp::g").fire("dragstart");
    row(h, "el:one-more").fire("drop", { dropPosition: "after" });
    expect(h.S.eds.board.doc.live().map(e => e.id)).toEqual(["one-more", "one", "two"]);
  });
});

describe("render and key", () => {
  test("the key ignores geometry and style, and follows names, order, selection, tokens and tab", () => {
    const h = dockHarness();
    add(h, rect("a", 1), rect("b", 2));
    const edit = fn => { h.S.act("board", ed => ed.transact(tx => fn(tx.get("a")))); h.net.settle(); return h.dock.key(); };
    const first = h.dock.key();
    expect(edit(a => { a.x = 99; a.backgroundColor = "#ff0000"; })).toBe(first);
    const renamed = edit(a => { a.customData = { ...a.customData, name: "New" }; });
    expect(renamed).not.toBe(first);
    const moved = edit(a => { a.customData = { ...a.customData, z: 5 }; });
    expect(moved).not.toBe(renamed);
    h.S.eds.board.select(["a"]);
    const selected = h.dock.key();
    expect(selected).not.toBe(moved);
    h.S.act("board", ed => ed.setAppState({ tokens: { "--a": "1px" } }), { settings: true });
    const tokens = h.dock.key();
    expect(tokens).not.toBe(selected);
    expect(h.dock.key()).toBe(tokens);
    h.dock.setTab("tokens");
    expect(h.dock.key()).not.toBe(tokens);
  });

  test("each tab keeps its scroll, and the sheet form has no tab strip", () => {
    const h = dockHarness();
    h.render();
    const body = () => find(h.host, e => e.className === "design-dock-body");
    expect(findAll(h.host, e => "data-dock-tab" in (e.attrs ?? {})).map(e => e.textContent)).toEqual(["Outline", "Components", "Tokens", "DESIGN.md"]);
    body().scrollTop = 120;
    h.render();
    expect(body().scrollTop).toBe(120);
    h.dock.setTab("tokens");
    expect(body().scrollTop).toBe(0);
    body().scrollTop = 30;
    h.dock.setTab("outline");
    expect(body().scrollTop).toBe(120);
    h.render({ embedded: true });
    expect(attr(h.host, "data-dock-tab")).toBeUndefined();
    expect(find(h.host, e => e.className.includes("design-close-btn"))).toBeUndefined();
  });

  test("a focused draft holds a render back", () => {
    const h = dockHarness();
    h.dock.setTab("design-md");
    h.render();
    const area = attr(h.host, "data-design-md-input");
    area.focus();
    area.value = "# Draft";
    area.fire("input");
    expect(h.render()).toBe(false);
    expect(attr(h.host, "data-design-md-input")).toBe(area);
  });
});

describe("tokens tab", () => {
  const tokens = h => h.S.eds.board.doc.appState?.herdr?.tokens ?? {};
  const open = values => {
    const h = dockHarness({ saveFile: (name, text, type) => { h.files.push({ name, text, type }); if (h.fail) throw new Error("disk full"); } });
    h.files = [];
    h.S.act("board", ed => ed.setAppState({ tokens: values }), { settings: true });
    h.net.settle();
    h.dock.setTab("tokens");
    h.render();
    return h;
  };

  test("an invalid addition and a good one both show at once from a focused field", () => {
    const h = open({});
    const category = attr(h.host, "data-token-new-category");
    category.value = "shadow";
    category.fire("change");
    expect(attr(h.host, "data-token-new-name").value).toBe("--shadow-");
    const enter = (name, value) => {
      for (const [k, v] of [["data-token-new-name", name], ["data-token-new-value", value]]) { const el = attr(h.host, k); el.focus(); el.value = v; el.fire("input"); }
      attr(h.host, "data-token-new-value").fire("keydown", { key: "Enter" });
    };
    enter("--shadow-card", "url(x)");
    expect(attr(h.host, "data-token-form-error")).toBeDefined();
    expect(tokens(h)).toEqual({});
    enter("--shadow-card", "0 1px 2px #000");
    expect(attr(h.host, "data-token-form-error")).toBeUndefined();
    expect(find(attr(h.host, "data-token-group", "shadow"), e => e.attrs?.["data-token-row"] === "--shadow-card")).toBeDefined();
  });

  test("typing is written once it rests; an invalid value keeps its text and says why", async () => {
    const h = open({ "--space-a": "1px", designMd: "# keep", other: { a: 1 } });
    const field = attr(h.host, "data-token-input", "--space-a");
    field.focus();
    const ops = [];
    for (const v of ["2px", "24px"]) { field.value = v; field.fire("input"); ops.push(tokens(h)["--space-a"]); }
    expect(ops).toEqual(["1px", "1px"]);
    await new Promise(r => setTimeout(r, 380));
    expect(tokens(h)).toEqual({ "--space-a": "24px", designMd: "# keep", other: { a: 1 } });
    field.value = "url(evil)";
    field.fire("input");
    field.fire("change");
    expect(attr(h.host, "data-token-error", "--space-a")).toBeDefined();
    expect(tokens(h)["--space-a"]).toBe("24px");
    h.render({ force: true });
    expect(attr(h.host, "data-token-input", "--space-a").value).toBe("url(evil)");
  });

  test("the color picker stays the same element while it is open, and follows someone else's value", () => {
    const h = open({ "--color-a": "#112233" });
    attr(h.host, "data-token-swatch", "--color-a").click();
    const picker = attr(h.host, "data-token-picker", "--color-a"), slider = find(picker, e => e.attrs?.type === "range");
    expect(slider).toBeDefined();
    slider.value = "200";
    slider.fire("input");
    slider.fire("change");
    expect(tokens(h)["--color-a"]).not.toBe("#112233");
    h.render({ force: true });
    expect(attr(h.host, "data-token-picker", "--color-a")).toBe(picker);
    expect(find(h.host, e => e === slider)).toBe(slider);
    h.S.act("board", ed => ed.setAppState({ tokens: { "--color-a": "#abcdef" } }), { settings: true });
    h.render({ force: true });
    expect(attr(h.host, "data-token-picker", "--color-a")).not.toBe(picker);
  });

  test("shadow layers are edited, added and removed as CSS", () => {
    const h = open({ "--shadow-a": "0 1px 2px #000000" });
    attr(h.host, "data-shadow-edit", "--shadow-a").click();
    const set = (key, value) => { const el = attr(h.host, "data-shadow-field", key); el.value = value; el.fire("input"); el.fire("change"); };
    set("0:blur", "12px");
    expect(tokens(h)["--shadow-a"]).toBe("0 1px 12px 0 #000000");
    set("0:blur", "-3px");
    expect(attr(h.host, "data-token-error", "--shadow-a")).toBeDefined();
    expect(tokens(h)["--shadow-a"]).toBe("0 1px 12px 0 #000000");
    set("0:blur", "4px");
    attr(h.host, "data-shadow-add").click();
    expect(tokens(h)["--shadow-a"]).toBe("0 1px 4px 0 #000000, 0 2px 8px 0 rgba(0, 0, 0, 0.2)");
    attr(h.host, "data-shadow-remove", "0").click();
    expect(tokens(h)["--shadow-a"]).toBe("0 2px 8px 0 rgba(0, 0, 0, 0.2)");
  });

  test("exports save a file, name what is left out, and show a failure", () => {
    const h = open({ "--space-a": "4px", "--radius-a": "50%", designMd: "# private" });
    attr(h.host, "data-token-export", "css").click();
    attr(h.host, "data-token-export", "dtcg").click();
    expect(h.files.map(f => f.name)).toEqual(["tokens.css", "tokens.json"]);
    expect(JSON.parse(h.files[1].text)).toEqual({ spacing: { "space-a": { $type: "dimension", $value: { value: 4, unit: "px" } } } });
    expect(h.files.some(f => f.text.includes("private"))).toBe(false);
    expect(attr(h.host, "data-token-export-note").textContent).toContain("--radius-a");
    h.fail = true;
    attr(h.host, "data-token-export", "css").click();
    expect(attr(h.host, "data-token-export-error").textContent).toContain("disk full");
  });

  test("the payload limit still refuses, in the row", () => {
    const h = open({ "--font-a": "Inter", designMd: "x".repeat(16300) });
    const field = attr(h.host, "data-token-input", "--font-a");
    field.value = "a".repeat(200);
    field.fire("change");
    expect(attr(h.host, "data-token-error", "--font-a").textContent).toContain("16384-byte limit");
    expect(tokens(h)["--font-a"]).toBe("Inter");
  });
});
