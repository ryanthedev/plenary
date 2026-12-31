import { test, expect } from "bun:test";
import { artboardOf } from "../../packages/core/artboard.js";

test("artboard metadata requires a complete, valid image pointer", () => {
  const valid = { kind: "ui-ast-v1", astSha256: "a".repeat(64), rev: 0, width: 1, height: 1 };
  const image = artboard => ({ type: "image", customData: { artboard } });
  expect(artboardOf(image(valid))).toEqual(valid);
  expect(artboardOf({ ...image(valid), type: "video" })).toBeNull();
  for (const patch of [{kind:"x"}, {title:null}, {rev:-1}, {rev:0.1}, {rev:2**53},
    {width:0}, {width:Infinity}, {height:-1}, {height:NaN}, {astSha256:"A".repeat(64)}, {astSha256:"a".repeat(40)}])
    expect(artboardOf(image({...valid, ...patch}))).toBeNull();
});
