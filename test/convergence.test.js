// M1's gate: every copy that applies the room's log ends in the same state, whatever the network does.
// Several replicas edit at once (elements, deletes, appState, notes, pictures by id); the room's messages
// arrive shuffled and duplicated; clients drop their connection and come back with a resend.
import { test, expect } from "bun:test";
import { world } from "./world.js";
import { canWrite } from "../packages/protocol/envelope.js";
import { makeElement, touch, clone, YIELD_NONCE } from "../packages/core/model.js";
import { spotOf, spotAt, bounds, rotateAbout, centerOf } from "../packages/core/geometry.js";
import { recordsView } from "../web/core/collab/records-model.js";

const roomState = room => { const out = { applied: room.seq }; for (const s of ["board", "notes"]) { const d = room.streams[s]; out[s] = { elements: [...d.byId.values()].sort((a, b) => (a.id < b.id ? -1 : 1)), appState: d.appState.herdr }; } return out; };

// One random edit a client is allowed to make.
function edit(w, c) {
  const stream = canWrite(c.role, "board") && w.rng() < 0.7 ? "board" : "notes";
  if (!canWrite(c.role, stream)) return;
  const doc = c.r.streams[stream], live = [...doc.byId.values()].filter(e => !e.isDeleted), roll = w.rng();
  if (stream === "board" && roll < 0.12) return w.send(c, stream, { appState: { grid: Math.floor(w.rng() * 40), snap: w.rng() < 0.5 } });
  if (!live.length || roll < 0.4) {
    const type = w.rng() < 0.15 ? "image" : "rectangle";
    const el = makeElement(type, { x: Math.floor(w.rng() * 500), y: Math.floor(w.rng() * 500), width: 80, height: 60, ...(type === "image" ? { fileId: "a".repeat(40) } : {}) });
    return w.send(c, stream, { elements: [el] });
  }
  const el = clone(live[Math.floor(w.rng() * live.length)]);
  if (roll < 0.55) el.isDeleted = true; else el.x += Math.floor(w.rng() * 50) - 25;
  w.send(c, stream, { elements: [touch(el)] });
}

// `fold`: a small byte trigger, so the room checkpoints many times (§ Recovery, "When") and clients that come back
// join from a snapshot of some earlier fold plus a short tail: joiners at every point must still end in one state.
const runs = [...[1, 2, 3, 4, 5, 6, 7, 8].map(seed => [seed, undefined]), ...[11, 12, 13, 14].map(seed => [seed, 1_200])];
for (const [seed, fold] of runs) test(`replicas converge under shuffled, duplicated delivery, reconnects and room restarts (seed ${seed}${fold ? `, a checkpoint every ${fold} bytes` : ""})`, () => {
  const w = world(["owner", "editor", "editor", "annotator", "viewer"], seed, fold ? { foldBytes: fold } : {});
  for (let round = 0; round < 400; round++) {
    const c = w.clients[Math.floor(w.rng() * w.clients.length)];
    if (w.rng() < 0.6) edit(w, c);
    if (w.rng() < 0.02 && c.conn) w.drop(c);                    // the phone goes to sleep
    if (!c.conn && w.rng() < 0.3) w.connect(c);                // and wakes up
    for (let k = 0; k < 3; k++) w.step();
    if (round === 120) w.rebuild();                            // the room dies; rebuilt from the whole log
    if (round === 200) w.room.checkpoint();                    // later joiners start from a snapshot
    if (round === 300) w.rebuild();                            // rebuilt again, from the checkpoint + the log after it
  }
  for (const c of w.clients) if (!c.conn) w.connect(c);
  w.settle();
  const want = roomState(w.room), want2 = w.room.state();
  expect(want.applied).toBeGreaterThan(50);
  expect(want.board.elements.length).toBeGreaterThan(5);
  expect(want.notes.elements.length).toBeGreaterThan(0);
  for (const c of w.clients) {
    expect(c.r.pending.size).toBe(0);
    expect(c.r.state()).toEqual(want);
  }
  expect(w.log.entries.length).toBe(w.room.seq);               // every seq logged exactly once
  expect(w.log.entries.map(e => e.seq)).toEqual(w.log.entries.map((_, i) => i + 1));
  expect(new Set(w.log.entries.map(e => `${e.by}|${e.id}`)).size).toBe(w.log.entries.length);   // no op logged twice
  expect(w.rebuild({ keep: true }).state()).toEqual(want2);
  if (fold) expect(w.log.checkpoints.length).toBeGreaterThan(3);   // it did join from folds of many ages
});

test("two editors change the same element at the same version: every copy keeps the same winner", () => {
  const w = world(["editor", "editor", "viewer"], 9);
  const el = makeElement("rectangle", { id: "shared" });
  w.send(w.clients[0], "board", { elements: [el] }); w.settle();
  const a = touch(clone(w.clients[0].r.streams.board.get("shared"))); a.x = 100;
  const b = touch(clone(w.clients[1].r.streams.board.get("shared"))); b.x = 200;
  expect(a.version).toBe(b.version);
  // local() stamps what goes out (one past the copy it knows, fresh nonce): compare the elements as sent.
  const sa = w.send(w.clients[0], "board", { elements: [a] }).op.elements[0], sb = w.send(w.clients[1], "board", { elements: [b] }).op.elements[0];
  expect(sa.version).toBe(sb.version);
  w.settle();
  const x = w.room.streams.board.get("shared").x;
  expect(x).toBe(sa.versionNonce < sb.versionNonce ? 100 : 200);
  for (const c of w.clients) expect(c.r.streams.board.get("shared").x).toBe(x);
});

test("appState keys follow the room's order, not arrival order; a client's own patch shows until acked", () => {
  const w = world(["editor", "editor", "viewer"], 11);
  w.send(w.clients[0], "board", { appState: { grid: 10 } });
  w.send(w.clients[1], "board", { appState: { grid: 20 } });
  expect(w.clients[0].r.streams.board.appState.herdr.grid).toBe(10);   // optimistic
  w.settle();
  const g = w.room.streams.board.appState.herdr.grid;
  for (const c of w.clients) expect(c.r.streams.board.appState.herdr.grid).toBe(g);
});

test("appState.tokens converges across two replicas and a room rebuilt from checkpoint plus log, and refuses stale appBase with stale-setting", () => {
  const w = world(["editor", "editor", "viewer"], 17);
  const [e1, e2, v] = w.clients;
  const t1 = { colors: { brand: "#0055ff" }, designMd: "# Initial" };
  w.send(e1, "board", { appState: { tokens: t1 } });
  w.settle();
  expect(w.room.streams.board.appState.herdr.tokens).toEqual(t1);
  for (const c of [e1, e2, v]) expect(c.r.streams.board.appState.herdr.tokens).toEqual(t1);

  // Checkpoint after t1, then send t2 and t3 concurrently from the same base (seq 1).
  w.room.checkpoint();
  const t2 = { colors: { brand: "#11aa22" }, designMd: "# Updated" };
  const t3 = { colors: { brand: "#ff0000" } };
  let gotStale = false;
  const origRecv = e2.r.receive.bind(e2.r);
  e2.r.receive = msg => { if (msg.t === "error" && msg.code === "stale-setting") gotStale = true; return origRecv(msg); };
  // Both e1 and e2 build ops against the same confirmed appSeq (1); flush e1 to the room first so e2's base is stale.
  w.send(e1, "board", { appState: { tokens: t2 } });
  w.send(e2, "board", { appState: { tokens: t3 } });
  w.flush(e1);
  w.settle();

  expect(gotStale).toBe(true);
  expect(w.room.streams.board.appState.herdr.tokens).toEqual(t2);
  for (const c of [e1, e2, v]) expect(c.r.streams.board.appState.herdr.tokens).toEqual(t2);
  // Room rebuilt from checkpoint + log agrees on tokens.
  const rebuilt = w.rebuild({ keep: true });
  expect(rebuilt.streams.board.appState.herdr.tokens).toEqual(t2);
  expect(rebuilt.state()).toEqual(w.room.state());
});

// Where every pin is on one copy, from that copy's own elements and records, as the page computes it.
function pinsOf(streams, threads) {
  const at = (s, id) => { const el = streams[s].get(id); return el && !el.isDeleted ? el : null; };
  const locator = {
    element: (s, id) => { const el = at(s, id); if (!el) return null; const b = bounds(el, streams[s]); return { x: b.x, y: b.y, width: b.w, height: b.h }; },
    spotAt: (s, id, spot) => { const el = at(s, id); return el && spotAt(el, spot, streams[s]); },
  };
  return recordsView({ threads }, { me: { user: "x", name: "X" }, role: "viewer", ...locator }).threads.map(({ id, x, y, detached }) => ({ id, x, y, detached }));
}

for (const seed of [21, 22, 23, 24]) test(`pins: every copy puts every pin on the same place while elements move, resize, rotate and go (seed ${seed})`, () => {
  const w = world(["owner", "editor", "annotator", "commenter", "viewer"], seed, { foldBytes: 1_200 });
  const shapes = ["image", "rectangle", "arrow", "ellipse"].map((type, i) => makeElement(type, { id: `el${i}`, x: i * 300, y: 50, width: 200, height: 100, ...(type === "arrow" ? { points: [[0, 0], [120, 40], [200, 100]] } : {}), ...(type === "image" ? { fileId: "a".repeat(40) } : {}) }));
  w.send(w.clients[0], "board", { elements: shapes }); w.settle();
  let n = 0;
  for (let round = 0; round < 300; round++) {
    const c = w.clients[Math.floor(w.rng() * w.clients.length)], live = [...c.r.streams.board.byId.values()].filter(e => !e.isDeleted);
    const el = live[Math.floor(w.rng() * live.length)], roll = w.rng();
    if (el && roll < 0.25 && canWrite(c.role, "records")) {
      const p = { x: el.x + w.rng() * 200, y: el.y + w.rng() * 100 }, spot = spotOf(el, p, c.r.streams.board);
      // Every third thread is an older client's: no spot.
      w.send(c, "records", { do: "thread", id: `t${++n}`, anchor: { stream: "board", element: el.id, x: p.x, y: p.y, ...(n % 3 ? { spot } : {}), ...(n % 2 ? { nodeId: "child" } : {}) }, text: "here" });
    } else if (el && roll < 0.7 && canWrite(c.role, "board")) {
      const e = clone(el);
      if (roll < 0.4) { e.x += Math.floor(w.rng() * 80) - 40; e.y += 7; }
      else if (roll < 0.55 && e.type !== "arrow") { e.width = 50 + Math.floor(w.rng() * 300); e.height = 50 + Math.floor(w.rng() * 300); }
      else if (roll < 0.69) rotateAbout(e, el, centerOf(el), w.rng() * 6);
      else if (live.length > 2) e.isDeleted = true;
      w.send(c, "board", { elements: [touch(e)] });
    }
    if (w.rng() < 0.02 && c.conn) w.drop(c);
    if (!c.conn && w.rng() < 0.3) w.connect(c);
    for (let k = 0; k < 3; k++) w.step();
    if (round === 150) w.rebuild();
  }
  for (const c of w.clients) if (!c.conn) w.connect(c);
  w.settle();
  const threads = w.room.records.toJSON().threads, want = pinsOf(w.room.streams, threads);
  expect(want.length).toBe(n);
  expect(n).toBeGreaterThan(20);
  expect(threads.filter(t => t.anchor.nodeId === "child").length).toBeGreaterThan(10);
  w.room.checkpoint();
  expect(threads.filter(t => t.anchor.spot).length).toBeGreaterThan(10);
  for (const c of w.clients) {
    expect(c.r.recordsState().threads).toEqual(threads);
    expect(pinsOf(c.r.streams, c.r.recordsState().threads)).toEqual(want);
  }
  expect(w.rebuild({ keep: true }).records.toJSON().threads).toEqual(threads);
});

test("a derived change loses a version tie to an edit made at the same time, in either order of arrival", () => {
  for (let seed = 1; seed <= 12; seed++) {
    const w = world(["editor", "editor"], seed), [a, b] = w.clients;
    w.settle();
    w.send(a, "board", { elements: [makeElement("image", { id: "art", x: 0, y: 0, width: 10, height: 10, fileId: "a".repeat(40) })] });
    w.settle();
    const derived = { ...touch(clone(a.r.streams.board.get("art"))), fileId: "b".repeat(40), versionNonce: YIELD_NONCE };
    const edited = { ...touch(clone(b.r.streams.board.get("art"))), x: 50 };
    const sends = [() => w.send(a, "board", { elements: [derived] }), () => w.send(b, "board", { elements: [edited] })];
    for (const send of seed % 2 ? sends : sends.reverse()) send();
    w.settle();
    for (const c of w.clients) expect([c.r.streams.board.get("art").x, c.r.streams.board.get("art").fileId]).toEqual([50, "a".repeat(40)]);
  }
});

test("a derived change made offline never overtakes edits the room took meanwhile", () => {
  const w = world(["editor", "editor"], 3), [a, b] = w.clients;
  w.settle();
  w.send(a, "board", { elements: [makeElement("image", { id: "art", x: 0, y: 0, width: 10, height: 10, fileId: "a".repeat(40) })] });
  w.settle();
  const derive = c => ({ ...touch(clone(c.r.streams.board.get("art"))), fileId: "b".repeat(40), versionNonce: YIELD_NONCE });
  const move = (c, x) => w.send(c, "board", { elements: [{ ...touch(clone(c.r.streams.board.get("art"))), x }] });
  // Never sent, then the room moves on by one and by more.
  for (const edits of [1, 3]) {
    w.drop(a);
    a.r.local("board", { elements: [derive(a)] });
    for (let i = 1; i <= edits; i++) { move(b, edits * 100 + i); w.settle(); }
    w.connect(a);
    w.settle();
    for (const c of w.clients) expect([c.r.streams.board.get("art").x, c.r.streams.board.get("art").fileId]).toEqual([edits * 100 + edits, "a".repeat(40)]);
  }
  // With nothing newer it goes in.
  w.drop(a);
  a.r.local("board", { elements: [derive(a)] });
  w.connect(a);
  w.settle();
  for (const c of w.clients) expect(c.r.streams.board.get("art").fileId).toBe("b".repeat(40));
});
