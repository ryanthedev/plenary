import { test, expect } from "bun:test";
import { Editor } from "../../packages/core/editor.js";
import { makeElement } from "../../packages/core/model.js";
import {
  parsePrototypeLink,
  elementLinkUrl,
  textLinkUrl,
  shapeLinkUrl,
  safeHttpUrl,
  linkAfterTextEdit,
} from "../../packages/core/link-card.js";
import { exportToExcalidraw, parseExcalidraw } from "../../packages/core/excalidraw.js";
import { normalizeElement } from "../../scripts/plenary-client.js";

test("exact board fragments are distinct from external URLs", () => {
  for (const link of [
    "#view=",
    "#frame=ab/c",
    "#frame=a&view=b",
    "#view=" + "x".repeat(129),
    " #back",
    "#back\n",
    "#el=a",
    "javascript:alert(1)",
  ]) {
    expect(parsePrototypeLink(link)).toBeNull();
    expect(() => normalizeElement({ id: "t", type: "text", text: "go", link })).toThrow();
  }
  for (const link of ["#frame=a.b:c-1_2", "#view=V", "#back"]) {
    expect(parsePrototypeLink(link)).toBeTruthy();
    expect(safeHttpUrl(link)).toBeNull();
    for (const type of ["rectangle", "frame", "text"]) {
      const e = makeElement(type, { text: "Go", link, width: 100, height: 40, backgroundColor: "#abcdef" });
      expect(elementLinkUrl(e)).toBeNull();
      expect(shapeLinkUrl(e)).toBeNull();
      expect(textLinkUrl(e)).toBeNull();
      expect(normalizeElement({ type, id: "a", text: "Go", link }).link).toBe(link);
      if (type === "text") expect(linkAfterTextEdit(e, "New label")).toBe(link);
      const ed = new Editor({ scene: { elements: [e] } });
      expect(ed.elementLinkAt({ x: 48, y: 51 })?.url).toBe(link);
      expect(parseExcalidraw(exportToExcalidraw(ed.doc)).elements[0].link).toBe(link);
    }
  }
});
