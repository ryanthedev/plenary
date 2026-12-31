import { test, expect } from "bun:test";
import { localRoom } from "../../web/adapters/transport/local.js";
import { createSession } from "../../web/core/session.js";
import { browserClock } from "../../web/adapters/clock/browser.js";
import { makeElement } from "../../packages/core/model.js";

test("viewer receives the presenter's reflow in the room edit", () => {
  const net = localRoom({ users: { a: { user: "a", role: "owner" }, b: { user: "b", role: "viewer" } } });
  const open = (token) =>
    createSession({
      join: () => net.join(),
      token,
      user: token,
      board: "b1",
      client: token,
      clock: browserClock(),
    });
  const a = open("a"),
    b = open("b");
  net.settle();
  a.eds.board.transact((tx) => {
    tx.add(
      makeElement("frame", {
        id: "f",
        width: 300,
        height: 100,
        customData: { autoLayout: { dir: "row", gap: 7 } },
      }),
    );
    for (const id of ["x", "y"]) tx.add(makeElement("rectangle", { id, width: 50, height: 50, frameId: "f" }));
  });
  net.settle();
  expect(b.eds.board.doc.get("y").x).toBe(57);
  a.eds.board.transact((tx) => {
    tx.get("x").width = 99;
  });
  net.settle();
  expect(b.eds.board.doc.get("y").x).toBe(106);
});
