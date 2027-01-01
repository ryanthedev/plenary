import { test, expect } from "bun:test";
import * as codec from "../../packages/core/artboard.js";
import * as emit from "../../packages/core/ui-ast-emit.js";
import { encodeAst } from "../../web/adapters/dom/artboard-blob.js";
import { normalizeTokens } from "../../web/adapters/dom/artboard-overlay.js";
import { encodeAstBlob } from "../../scripts/plenary-client.js";

test("artboard metadata requires a complete, valid image pointer", () => {
  const valid = { kind: "ui-ast-v1", astSha256: "a".repeat(64), rev: 0, width: 1, height: 1 };
  const image = artboard => ({ type: "image", customData: { artboard } });
  expect(codec.artboardOf(image(valid))).toEqual(valid);
  expect(codec.artboardOf({ ...image(valid), type: "video" })).toBeNull();
  for (const patch of [{kind:"x"}, {title:null}, {rev:-1}, {rev:0.1}, {rev:2**53},
    {width:0}, {width:Infinity}, {height:-1}, {height:NaN}, {astSha256:"A".repeat(64)}, {astSha256:"a".repeat(40)}])
    expect(codec.artboardOf(image({...valid, ...patch}))).toBeNull();
});

test("canonical PLAST1 bytes round-trip and match both existing writers", () => {
  const ast = { schema: "ui-ast-v1", width: 640, height: 360, rootId: "root", components: {}, nodes: {
    root: { id: "root", type: "artboard", parentId: null, orderKey: "a0" },
    label: { id: "label", type: "text", parentId: "root", orderKey: "a0", text: "Hello café 世界 🚀" },
  } };
  const bytes = codec.encodeAstBytes(ast);
  expect(codec.PLAST1_PREFIX).toEqual(new TextEncoder().encode("PLAST1\0"));
  expect(codec.decodeAstBytes(bytes)).toEqual(ast);
  expect(bytes).toEqual(codec.encodeAstBytes(Object.fromEntries(Object.entries(ast).reverse())));
  expect(bytes).toEqual(codec.encodeAstBytes({ ...ast, tokensRef: undefined }));
  expect(bytes).toEqual(encodeAst(ast));
  expect(bytes).toEqual(encodeAstBlob(ast).bytes);
  expect(() => codec.encodeAstBytes({})).toThrow(/Invalid UI-AST/);
});

test("PLAST1 decoding rejects invalid framing, UTF-8, JSON and documents separately", () => {
  const prefix = new TextEncoder().encode("PLAST1\0");
  const decode = body => codec.decodeAstBytes(new Uint8Array([...prefix, ...body]));
  expect(() => codec.decodeAstBytes([])).toThrow(/Uint8Array/);
  for (const bad of [prefix.slice(0, 6), new Uint8Array(8)]) {
    expect(() => codec.decodeAstBytes(bad)).toThrow(/prefix/);
  }
  for (const bad of [[0xe2, 0x82], [0xc0, 0xaf], [0xe0, 0x80, 0xaf], [0xed, 0xa0, 0x80],
    [0xf4, 0x90, 0x80, 0x80], [0x80], [0xc2, 0x20]]) {
    expect(() => decode(bad)).toThrow(/UTF-8/);
  }
  expect(() => decode([123])).toThrow(/JSON/);
  expect(() => decode([123, 125])).toThrow(/Invalid UI-AST/);
});

test("core token extraction matches the overlay for groups, invalid leaves and reserved names", () => {
  const raw = JSON.parse('{"__proto__":"red","constructor":"blue","palette":{"prototype":"green","Ink dark":" #123 "},"designMd":"red","--accent":" blue ","bad":"url(x)","list":["red"],"count":1}');
  expect(emit.extractDesignTokens(raw)).toEqual({ "--palette-Ink-dark": "#123", "--accent": "blue" });
  for (const input of [raw, null, "red", ["red"], { bad: "url(x)" }, { group: { designMd: "red" } }]) {
    expect(emit.extractDesignTokens(input)).toEqual(normalizeTokens(input).tokens);
  }
});
