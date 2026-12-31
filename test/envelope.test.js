// The checks every op passes before a room looks at the board (PROTOCOL.md § Limits, § The element op).
import { test, expect } from "bun:test";
import { direct } from "./world.js";
import { opProblem, appStateProblem, parseOpId, isSha1, isSha256, blobRefsOf, canWrite, recordProblem, deeperThan, utf8Bytes, STREAMS, ELEMENT_STREAMS, PROTOCOL_VERSION, RULES_VERSION, MAX_OP_DEPTH, MAX_TOKENS_BYTES, MAX_TOKENS_DEPTH, OP_RATE, CAPS, isTab, TAB_RE, MAX_WRITER_CONNS, MAX_TAB_CONNS } from "../packages/protocol/envelope.js";
import { makeElement } from "../packages/core/model.js";

const rect = (id, extra = {}) => makeElement("rectangle", { id, ...extra });
const op = (over = {}) => ({ t: "op", id: "c:1", sentAt: 0, stream: "board", op: { elements: [rect("x")] }, ...over });
// An element whose customData nests `levels` objects deep; the op around it adds three levels (op, elements, element).
const nested = levels => { const el = rect("deep"); let at = el.customData = {}; for (let i = 1; i < levels; i++) at = at.inner = {}; return el; };

test("streams, writers and versions as published", () => {
  expect([PROTOCOL_VERSION, RULES_VERSION, STREAMS, ELEMENT_STREAMS, OP_RATE]).toEqual([1, 1, ["board", "notes", "records"], ["board", "notes"], { perSecond: 20, burst: 100 }]);
  const table = role => STREAMS.filter(s => canWrite(role, s));
  expect(table("owner")).toEqual(["board", "notes", "records"]);
  expect(table("editor")).toEqual(["board", "notes", "records"]);
  expect(table("annotator")).toEqual(["notes", "records"]);
  expect(table("commenter")).toEqual(["records"]);            // v1: comments and reactions only, not notes
  expect(table("viewer")).toEqual([]);
  expect(CAPS.notes.ids).toBe(200_000);
});

test("op ids are client:counter with a positive integer counter; sentAt is an integer ≥ 0", () => {
  expect(parseOpId("web.abc:12")).toEqual({ client: "web.abc", counter: 12 });
  for (const id of ["c:0", "c:-1", "c:1.5", "c:01", "c:x", "c:", ":1", "c", "a:b:1", "c:1e3", "c:99999999999999999", 7, null])
    expect([id, parseOpId(id)]).toEqual([id, null]);
  expect(opProblem(op())).toBe(null);
  expect(opProblem(op({ id: "c:x" })).code).toBe("bad-op");
  for (const sentAt of [undefined, -1, 1.5, "3", null]) expect([sentAt, opProblem(op({ sentAt }))?.code]).toEqual([sentAt, "bad-op"]);
});

test("shape is checked before the id, so a bad id never hides a shape error", () => {
  expect(opProblem(op({ id: "nope", op: { files: { a: {} } } })).code).toBe("no-files");
  expect(opProblem(op({ id: "nope", stream: "secret" })).message).toContain("unknown stream");
  expect(opProblem(op({ id: "nope", op: { elements: [rect("big", { text: "x".repeat(1_000_001) })] } })).code).toBe("too-large");
  expect(opProblem(op({ op: {} })).message).toBe("empty op");
  expect(opProblem(op({ stream: "records", op: { elements: [rect("x")] } })).code).toBe("bad-op");   // element ops don't go in records
});

test("an image's fileId is 40 lowercase hex characters", () => {
  const image = fileId => op({ op: { elements: [makeElement("image", { id: "i", fileId })] } });
  expect(opProblem(image("a".repeat(40)))).toBe(null);
  expect(opProblem(image(null))).toBe(null);                  // not uploaded yet
  expect([isSha1("0123456789abcdef0123456789abcdef01234567"), isSha1("../other-tenant/x"), isSha1(undefined)]).toEqual([true, false, false]);
  for (const fileId of ["../t-other/x", "A".repeat(40), "a".repeat(39), 5]) expect([fileId, opProblem(image(fileId))?.code]).toEqual([fileId, "bad-op"]);
});

test("an op nested deeper than 62 levels is refused; a 30,000-deep one with no crash (no recursion to overflow) and nothing logged", () => {
  expect(MAX_OP_DEPTH).toBe(62);
  expect(opProblem(op({ op: { elements: [nested(59)] } }))).toBe(null);            // 3 + 59 = 62 levels pass
  expect(opProblem(op({ op: { elements: [nested(60)] } })).code).toBe("bad-op");
  const deep = nested(30_000);
  expect(deeperThan(deep, 62)).toBe(true);
  expect(opProblem(op({ op: { elements: [deep] } }))).toMatchObject({ code: "bad-op", message: "an op nests at most 62 levels deep" });
  let arrays = []; for (let i = 0; i < 30_000; i++) arrays = [arrays];
  expect(opProblem(op({ op: { elements: arrays } })).code).toBe("bad-op");
  expect(opProblem(op({ stream: "records", op: { do: "thread", id: "t", text: "x", anchor: { point: deep } } })).code).toBe("bad-op");
  const d = direct(), a = d.join("ua", "editor", "a");
  expect(() => a.op(1, "board", { elements: [deep] })).not.toThrow();
  expect(a.inbox.at(-1)).toMatchObject({ t: "error", id: "a:1", code: "bad-op" });
  expect(d.log.entries.length).toBe(0);
});

test("deeperThan never recurses: a value nested past this engine's own stack limit is walked to the end without throwing", () => {
  // The stack limit is measured here, not assumed (30,000 levels proves nothing at max 62: a recursive walk would stop
  // at level 63 too). A recursive deeperThan overflows at about this depth with a full walk (max = Infinity).
  let limit = 0;
  const probe = n => { limit = n; probe(n + 1); };
  try { probe(1); } catch { /* RangeError: the stack is full */ }
  const levels = limit * 2, deep = nested(levels);                       // rect → customData → inner … : levels + 1 objects
  expect(() => deeperThan(deep, Infinity)).not.toThrow();
  expect(deeperThan(deep, Infinity)).toBe(false);
  expect(deeperThan(deep, levels + 1)).toBe(false);                       // the deepest object is at depth levels + 1
  expect(deeperThan(deep, levels)).toBe(true);
});

test("a first write counts from version 0: no exemption from the jump cap", () => {
  const d = direct(), a = d.join("ua", "editor", "a");
  a.op(1, "board", { elements: [rect("high", { version: 1001 })] });
  expect(a.inbox.at(-1)).toMatchObject({ code: "bad-op", id: "a:1" });
  a.op(2, "board", { elements: [rect("ok", { version: 1000 })] });
  expect(a.inbox.at(-2)).toEqual({ t: "ack", id: "a:2", seq: 1 });
});

test("the role is checked before the op-id table: a resend after the role was lowered gets forbidden, not its old ack", () => {
  const d = direct(), a = d.join("ua", "editor", "a");
  a.op(1, "board", { elements: [rect("x")] });
  const lowered = d.join("ua", "viewer", "a");
  lowered.op(1, "board", { elements: [rect("x")] });
  expect(lowered.inbox.at(-1)).toMatchObject({ code: "forbidden", id: "a:1" });
  expect(d.log.entries.length).toBe(1);
});

test("record actions are checked for shape", () => {
  const point = { point: { x: 1, y: 2 } };
  expect(recordProblem({ do: "thread", id: "t", anchor: point, text: "hi" })).toBe(null);
  expect(recordProblem({ do: "thread", id: "t", anchor: { stream: "notes", element: "n1", x: 0, y: 0 }, text: "hi" })).toBe(null);
  expect(recordProblem({ do: "react", id: "t", emoji: "👍", on: false })).toBe(null);
  for (const bad of [{ do: "like", id: "t" }, { do: "thread", id: "t", anchor: point, text: "" }, { do: "thread", id: "t", anchor: { point: { x: "1", y: 2 } }, text: "a" },
    { do: "thread", id: "t", anchor: { stream: "records", element: "e", x: 0, y: 0 }, text: "a" }, { do: "thread", id: "x".repeat(65), anchor: point, text: "a" },
    { do: "reply", id: "r", text: "a" }, { do: "react", id: "t", emoji: "👍" }, { do: "react", id: "t", emoji: "x".repeat(33), on: true }, { do: "move", id: "t" }, null])
    expect([bad, recordProblem(bad)?.code]).toEqual([bad, "bad-op"]);
  expect(recordProblem({ do: "edit", id: "c", text: "x".repeat(10_001) }).code).toBe("limit");
});

test("an element anchor's spot: { x, y } from 0 to 1 and nothing else, on thread and move alike; never on a point anchor", () => {
  const on = spot => ({ stream: "board", element: "e", x: 5, y: 6, spot });
  const both = anchor => [recordProblem({ do: "thread", id: "t", anchor, text: "hi" })?.code ?? "ok", recordProblem({ do: "move", id: "t", anchor })?.code ?? "ok"];
  for (const ok of [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 0.25, y: 0.75 }, undefined]) expect([ok, both(on(ok))]).toEqual([ok, ["ok", "ok"]]);
  for (const bad of [null, 1, "0.5", [0.5, 0.5], {}, { x: 0.5 }, { x: "0.5", y: 0.5 }, { x: NaN, y: 0 }, { x: Infinity, y: 0 }, { x: -0.01, y: 0 }, { x: 0, y: 1.01 }, { x: 0, y: 0, z: 0 }])
    expect([bad, both(on(bad))]).toEqual([bad, ["bad-op", "bad-op"]]);
  expect(both({ point: { x: 1, y: 2 }, spot: { x: 0, y: 0 } })).toEqual(["bad-op", "bad-op"]);
});

test("hello.tab format (§ Messages, hello.tab): 1-32 of [A-Za-z0-9_-]; caps 8 tabs, 2 connections per tab", () => {
  for (const ok of ["a", "Z", "0123456789abcdef", "a_b-C", "x".repeat(32)]) expect(isTab(ok)).toBe(true);
  for (const bad of ["", "x".repeat(33), "a b", "a:b", "a.b", "a|b", "é", 1, null, undefined, ["a"], {}]) expect(isTab(bad)).toBe(false);
  expect(TAB_RE.source).toBe("^[A-Za-z0-9_-]{1,32}$");
  expect([MAX_WRITER_CONNS, MAX_TAB_CONNS]).toEqual([8, 2]);
});

test("blobRefsOf (§ Blobs, References): the distinct SHA-1 fileIds of image/video elements and 64-hex artboard astSha256 across entries, deleted ones included; nothing else", () => {
  const A = "a".repeat(40), B = "b".repeat(40), V = "c".repeat(40);
  const AST1 = "1".repeat(64), AST2 = "2".repeat(64);
  const img = (id, fileId, extra = {}) => makeElement("image", { id, fileId, ...extra });
  const vid = (id, fileId, extra = {}) => makeElement("video", { id, fileId, ...extra });
  const art = (id, astSha256, extra = {}) => rect(id, { customData: { artboard: { astSha256 } }, ...extra });
  const entries = [
    { seq: 1, op: { elements: [img("i1", A), img("i2", A), vid("v1", V), rect("r"), img("i3", B, { isDeleted: true }), art("a1", AST1), art("a2", AST1), art("a3", AST2, { isDeleted: true })] } },
    { seq: 2, op: { appState: { grid: 1 } } },                                           // no elements
    { seq: 3, op: { do: "thread", id: "t" } },                                           // a records action
    { seq: 4, op: { elements: [img("i4", null), img("i5", "nope"), img("i6", A.toUpperCase()), { id: "x", type: "text", fileId: A }, art("a4", AST1.toUpperCase()), art("a5", "short"), art("a6", null), rect("a7", { customData: { artboard: null } })] } },   // not references
    { seq: 5 }, null,                                                                    // malformed entries are skipped, never thrown on
  ];
  expect(blobRefsOf(entries).sort()).toEqual([AST1, AST2, A, B, V].sort());
  expect(blobRefsOf([])).toEqual([]);
  // Malformed astSha256 does not refuse the op; fileId stays 40-hex SHA-1 only.
  expect(opProblem(op({ op: { elements: [art("bad-ast", "not-64-hex")] } }))).toBe(null);
  expect(opProblem(op({ op: { elements: [img("bad-fid", AST1)] } }))?.code).toBe("bad-op");
  expect(isSha1(AST1)).toBe(false);
  expect(isSha256(AST1)).toBe(true);
});

test("appState.tokens validates plain objects, JSON-only leaves, optional designMd, depth <= 4, <= 16384 UTF-8 bytes, and rejects prototype keys", () => {
  expect([MAX_TOKENS_BYTES, MAX_TOKENS_DEPTH]).toEqual([16_384, 4]);
  const tok = tokens => op({ op: { appState: { tokens }, appBase: { tokens: 0 } } });
  // Valid shapes: empty, JSON leaves, optional designMd string, exact depth 4 (tokens=1 -> a=2 -> b=3 -> c=4)
  expect(opProblem(tok({}))).toBeNull();
  expect(opProblem(tok({ designMd: "# Brand", colors: { primary: "#112233", count: 4, dark: true, none: null }, scale: [1, 2, 4] }))).toBeNull();
  expect(opProblem(tok({ a: { b: { c: { leaf: "ok" } } } }))).toBeNull();
  expect(opProblem(tok({ a: { b: [{ leaf: 1 }] } }))).toBeNull();
  // Exact 16,384 UTF-8 bytes passes; 16,385 fails (including multibyte UTF-8)
  const prefix = '{"s":"', suffix = '"}';
  const asciiExact = { s: "a".repeat(16_384 - prefix.length - suffix.length) };
  expect(utf8Bytes(JSON.stringify(asciiExact))).toBe(16_384);
  expect(opProblem(tok(asciiExact))).toBeNull();
  const asciiOver = { s: "a".repeat(16_385 - prefix.length - suffix.length) };
  expect(utf8Bytes(JSON.stringify(asciiOver))).toBe(16_385);
  expect(appStateProblem({ tokens: asciiOver })).toBeTruthy();
  expect(opProblem(tok(asciiOver))?.code).toBe("bad-op");
  // Multibyte UTF-8: each "é" is 2 bytes
  const utf8Over = { s: "é".repeat(8190) };
  expect(utf8Bytes(JSON.stringify(utf8Over))).toBeGreaterThan(16_384);
  expect(opProblem(tok(utf8Over))?.code).toBe("bad-op");
  // Depth 5 fails (checked before stringifying — even a huge deep object returns bad-op without crashing)
  expect(appStateProblem({ tokens: { a: { b: { c: { d: { e: 1 } } } } } })).toBeTruthy();
  expect(opProblem(tok({ a: { b: { c: { d: { e: 1 } } } } }))?.code).toBe("bad-op");
  expect(opProblem(tok({ a: { b: { c: [[]] } } }))?.code).toBe("bad-op");
  // Arrays, null, primitives, non-plain objects, non-string designMd, non-JSON leaves
  for (const bad of [
    null, [], "str", 42, true, new Date(),
    { designMd: null }, { designMd: 123 }, { designMd: {} },
    { n: NaN }, { n: Infinity }, { u: undefined }, { fn: () => {} },
    { arr: [NaN] }, { nested: { d: new Date() } },
  ]) {
    expect(appStateProblem({ tokens: bad })).toBeTruthy();
    expect(opProblem(tok(bad))?.code).toBe("bad-op");
  }
  // Prototype-polluting keys at top level and nested levels
  const protoTop = JSON.parse('{"__proto__":{"polluted":true}}');
  const protoNested = JSON.parse('{"a":{"__proto__":{"polluted":true}}}');
  const ctorTop = { constructor: { x: 1 } };
  const ctorNested = { a: { constructor: "x" } };
  const prototypeTop = { prototype: {} };
  const prototypeNested = { a: { b: { prototype: 1 } } };
  for (const bad of [protoTop, protoNested, ctorTop, ctorNested, prototypeTop, prototypeNested]) {
    expect(appStateProblem({ tokens: bad })).toBeTruthy();
    expect(opProblem(tok(bad))?.code).toBe("bad-op");
  }
});

test("appState.timeline validates optional bounded cues without breaking duration-only ops", () => {
  const tl = timeline => op({ op: { appState: { timeline }, appBase: { timeline: 0 } } });
  expect(opProblem(tl({ duration: 5000 }))).toBeNull();
  expect(opProblem(tl({ duration: 5000, cues: [] }))).toBeNull();
  expect(opProblem(tl({ duration: 5000, cues: [{ id: "c1", at: 0, label: "" }, { id: "c2", at: 2500, label: "Point 2" }] }))).toBeNull();
  // Exactly 50 cues passes; 51 fails
  const fifty = Array.from({ length: 50 }, (_, i) => ({ id: `c${i}`, at: i * 100, label: "x".repeat(80) }));
  expect(opProblem(tl({ duration: 10_000, cues: fifty }))).toBeNull();
  expect(opProblem(tl({ duration: 10_000, cues: [...fifty, { id: "c50", at: 5000, label: "" }] }))?.code).toBe("bad-op");
  // Invalid cue shapes, duplicate ids, out-of-range at, overlong labels, unknown keys
  for (const bad of [
    { duration: 5000, cues: "nope" },
    { duration: 5000, cues: [null] },
    { duration: 5000, cues: [{ id: "", at: 0, label: "" }] },
    { duration: 5000, cues: [{ id: "x".repeat(65), at: 0, label: "" }] },
    { duration: 5000, cues: [{ id: "dup", at: 100, label: "A" }, { id: "dup", at: 200, label: "B" }] },
    { duration: 5000, cues: [{ id: "c1", at: -1, label: "" }] },
    { duration: 5000, cues: [{ id: "c1", at: Infinity, label: "" }] },
    { duration: 5000, cues: [{ id: "c1", at: 3_600_001, label: "" }] },
    { duration: 5000, cues: [{ id: "c1", at: 100, label: 123 }] },
    { duration: 5000, cues: [{ id: "c1", at: 100, label: "x".repeat(81) }] },
    { duration: 5000, cues: [{ id: "c1", at: 100, label: "ok", extra: 1 }] },
    { duration: 5000, extra: true },
  ]) {
    expect([bad, opProblem(tl(bad))?.code]).toEqual([bad, "bad-op"]);
  }
});

test("nodeId belongs only to board element anchors", () => {
  const base = { stream: "board", element: "host", x: 1, y: 2 };
  for (const action of ["thread", "move"]) {
    const check = anchor => recordProblem({ do: action, id: "t", text: "ok", anchor });
    for (const nodeId of ["x", "x".repeat(64)]) expect(check({ ...base, nodeId })).toBeNull();
    for (const nodeId of ["", "x".repeat(65), 42, null]) expect(check({ ...base, nodeId }).code).toBe("bad-op");
    expect(check({ ...base, stream: "notes", nodeId: "n" }).code).toBe("bad-op");
    expect(check({ point: { x: 1, y: 2 }, nodeId: "n" }).code).toBe("bad-op");
  }
});
