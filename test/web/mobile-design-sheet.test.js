// Slice E: Mobile / narrow viewport Design bottom-sheet parity.
import { describe, test, expect, afterAll } from "bun:test";
import { buildMobileSelectionActions, renderMobileDesignSheet } from "../../web/adapters/dom/mobile-sheets.js";
import { makeElement } from "../../packages/core/model.js";
import { localRoom } from "../../web/adapters/transport/local.js";
import { createSession } from "../../web/core/session.js";
import { memoryStore } from "../../web/adapters/storage/memory.js";
import { mountApp } from "../../web/adapters/dom/app.js";
import { installPage as install, stub, restoreGlobals } from "./stub-page.js";

let page;
const installPage = () => (page = install());
afterAll(restoreGlobals);

const USERS = {
  "t-owner": { user: "owner", role: "owner" },
  "t-view": { user: "view", role: "viewer" },
};

function setPhoneViewport() {
  for (const [q, val] of [["(max-width: 640px)", true], ["(max-width: 1023px)", true]]) {
    if (!stub.media.has(q)) stub.media.set(q, { matches: val, listeners: [] });
    else stub.media.get(q).matches = val;
  }
}

const find = (root, pred) => root.all().find(pred);

describe("E1: Mobile design sheet", () => {
  test("buildMobileSelectionActions is unchanged without canDesign, and includes Design when canDesign is true", () => {
    const rect = makeElement("rectangle", { width: 80, height: 50 });
    const actions = {
      duplicate() {}, del() {}, copyLink() {}, group() {}, ungroup() {},
      reorder() {}, toggleLock() {}, tidy() {}, spliceImage() {}, addComment() {},
      openDesign() {},
    };
    const plain = buildMobileSelectionActions({ canWrite: true, canComment: true, selected: [rect], actions });
    expect(plain.some(i => i.id === "design")).toBe(false);

    const eligible = buildMobileSelectionActions({ canWrite: true, canComment: true, canDesign: true, selected: [rect], actions });
    expect(eligible[0]).toMatchObject({ id: "design", label: "Design" });

    // Viewer (canWrite: false) never sees Design even if canDesign passed
    const ro = buildMobileSelectionActions({ canWrite: false, canComment: false, canDesign: true, selected: [rect], actions });
    expect(ro.some(i => i.id === "design")).toBe(false);
  });

  test("renderMobileDesignSheet renders >=44px touch targets, 16px inputs, token chips, text, radius, variant (instance only), and Copy Code", () => {
    installPage();
    const fills = [], texts = [], radii = [], variants = [];
    let copied = 0;

    // 1. Instance node on an artboard -> shows variant selector & Copy Code, binds var(--token)
    const ast = {
      schema: "ui-ast-v1",
      rootId: "root",
      width: 390,
      height: 640,
      components: {
        btn: { id: "btn", name: "Button", rootId: "r", nodes: { r: { id: "r", type: "box", parentId: null, orderKey: "a0" } }, variants: { primary: {}, ghost: {} } },
      },
      nodes: {
        root: { id: "root", type: "artboard", parentId: null, orderKey: "a0" },
        i1: { id: "i1", type: "instance", name: "CTA", parentId: "root", orderKey: "a0", componentId: "btn", variant: "primary" },
      },
    };
    const sheetInst = renderMobileDesignSheet({
      target: { kind: "artboard-node", el: { id: "ab1" }, ast, node: ast.nodes.i1, locked: false },
      tokens: { "--color-brand": "#3B48E8" },
      onApplyFill: v => fills.push(v),
      onApplyText: v => texts.push(v),
      onApplyRadius: v => radii.push(v),
      onApplyVariant: v => variants.push(v),
      onCopyCode: () => { copied++; },
    });
    const chip = find(sheetInst, e => e.attrs?.["data-mobile-token"] === "--color-brand");
    expect(chip).toBeDefined();
    expect(chip.style.minWidth).toBe("44px");
    expect(chip.style.minHeight).toBe("44px");
    chip.click();
    expect(fills).toEqual(["var(--color-brand)"]);

    const radInput = find(sheetInst, e => e.attrs?.["data-mobile-design-radius"] === "1");
    expect(radInput.style.fontSize).toBe("16px");
    expect(radInput.style.minHeight).toBe("44px");
    radInput.value = "12";
    radInput.fire("change", { target: radInput });
    expect(radii).toEqual([12]);

    const varSel = find(sheetInst, e => e.attrs?.["data-mobile-design-variant"] === "1");
    expect(varSel).toBeDefined();
    expect(varSel.style.fontSize).toBe("16px");
    varSel.value = "ghost";
    varSel.fire("change", { target: varSel });
    expect(variants).toEqual(["ghost"]);

    const copyBtn = find(sheetInst, e => e.attrs?.["data-mobile-design-copy-code"] === "1");
    expect(copyBtn).toBeDefined();
    expect(copyBtn.style.minHeight).toBe("44px");
    copyBtn.click();
    expect(copied).toBe(1);

    // 2. Native text element -> copies hex, shows text input (16px), hides variant & Copy Code
    const nativeFills = [];
    const sheetNative = renderMobileDesignSheet({
      target: { kind: "native", el: makeElement("text", { text: "Hi", customData: { style: {} } }), locked: false },
      tokens: { "--color-brand": "#3b48e8" },
      onApplyFill: v => nativeFills.push(v),
      onApplyText: v => texts.push(v),
      onApplyRadius: v => radii.push(v),
    });
    find(sheetNative, e => e.attrs?.["data-mobile-token"] === "--color-brand").click();
    expect(nativeFills).toEqual(["#3b48e8"]);
    const txtInput = find(sheetNative, e => e.attrs?.["data-mobile-design-text"] === "1");
    expect(txtInput).toBeDefined();
    expect(txtInput.style.fontSize).toBe("16px");
    txtInput.value = "Updated";
    txtInput.fire("change", { target: txtInput });
    expect(texts).toEqual(["Updated"]);
    expect(find(sheetNative, e => e.attrs?.["data-mobile-design-variant"] === "1")).toBeUndefined();
    expect(find(sheetNative, e => e.attrs?.["data-mobile-design-copy-code"] === "1")).toBeUndefined();
  });

  test("narrow viewport mounts no desktop sidebars and opens Design sheet inside #sheet via selection pill", () => {
    installPage();
    setPhoneViewport();
    const net = localRoom({ board: "b-mob", users: USERS, clock: true });
    const app = mountApp({
      startSession: ({ mine, onChange }) =>
        createSession({
          join: () => net.join(),
          token: "t-owner",
          board: "b-mob",
          client: "owner-mob",
          user: "owner",
          mine,
          onChange,
          clock: net.clock,
        }),
      net: { kind: "local", put() {}, onFile() {} },
      board: "b-mob",
      me: { user: "owner", name: "Owner", role: null },
      prefs: memoryStore(),
      theme: "light",
      clock: net.clock,
    });
    const step = (n = 1) => {
      for (let i = 0; i < n; i++) {
        while (net.step());
        net.advance(16);
        while (net.step());
        const q = stub.frames;
        stub.frames = [];
        for (const fn of q) fn();
      }
    };
    step(4);

    // Select a styled frame on phone viewport
    app.S.act("board", ed => {
      ed.setAppState({ tokens: { "--color-accent": "#3b48e8" } });
      const f = makeElement("frame", { name: "Mobile Screen", x: 0, y: 0, width: 390, height: 844, customData: { frame: { clipsContent: true } } });
      ed.transact(tx => tx.add(f));
      ed.select([f.id]);
    });
    step(20);

    // No desktop sidebars mounted
    expect(find(page.doc.body, e => e.attrs?.["data-design-dock"] === "1")).toBeUndefined();
    expect(find(page.doc.body, e => e.attrs?.["data-design-inspector"] === "1")).toBeUndefined();

    // Tap Design action in selection pill -> opens #sheet with mobile design editor
    const designBtn = find(page.doc.body, e => e.attrs?.["data-action"] === "design");
    expect(designBtn).toBeDefined();
    designBtn.click();
    step(20);
    expect(page.byId.sheet.hidden).toBe(false);
    expect(find(page.byId.sheet, e => e.attrs?.["data-mobile-design-sheet"] === "1")).toBeDefined();
  });
});

describe("mobile quick controls", () => {
  const draw = (target, over = {}) => { installPage(); return renderMobileDesignSheet({ target, tokens: { "--color-brand": "#3b48e8" }, onApplyFill() {}, onApplyText() {}, onApplyRadius() {}, ...over }); };

  test("an artboard whose design is still loading offers nothing to change", () => {
    const sheet = draw({ kind: "artboard-el", el: { id: "a" }, ast: null, hash: "x", node: null, locked: false });
    const controls = sheet.all().filter(e => /^(BUTTON|INPUT|SELECT)$/.test(e.tagName));
    expect(controls.length).toBeGreaterThan(0);
    expect(controls.every(e => e.disabled)).toBe(true);
  });

  test("an input's label is what its text field edits", () => {
    const texts = [];
    const node = { id: "i", type: "input", props: { label: "Email" } };
    const sheet = draw({ kind: "artboard-node", el: { id: "a" }, ast: { nodes: { i: node } }, hash: "x", node, locked: false }, { onApplyText: v => texts.push(v) });
    const field = find(sheet, e => e.attrs?.["data-mobile-design-text"] === "1");
    expect([field.value, field.attrs["aria-label"]]).toEqual(["Email", "Input label"]);
    field.value = "Work email"; field.fire("change", { target: field });
    expect(texts).toEqual(["Work email"]);
  });
});
