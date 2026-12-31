import { test, expect } from "bun:test";
import { localRoom } from "../../web/adapters/transport/local.js";
import { createSession } from "../../web/core/session.js";
import { browserClock } from "../../web/adapters/clock/browser.js";

test("rapid prototype jumps restore intended cameras, filters and frames with bounded local history", () => {
  const net = localRoom({ users: { a: { user: "a", role: "viewer" } } });
  const s = createSession({
    join: () => net.join(),
    token: "a",
    user: "a",
    board: "b1",
    client: "a",
    clock: browserClock(),
  });
  net.settle();
  const ed = s.eds.board,
    initial = { ...ed.view };
  let local = { soloLayerId: "base" },
    ops = 0;
  ed.onOp = () => ops++;
  const jumpToFrame = (id) => {
    if (id === "missing") return false;
    ed.frameAt = id;
    ed.animateViewTo({ x: Number(id), y: 10, scale: 2 });
    return true;
  };
  const navigate = (kind, id) =>
    s.navigatePrototype({ kind, id }, s.navigationState(local), {
      jumpToFrame,
      activateView: (id) => {
        local = { activeViewId: id };
        return jumpToFrame(id);
      },
      restoreFilter: (f) => (local = f),
    });
  expect(navigate("frame", "missing")).toBe(false);
  expect(navigate("back")).toBe(false);
  navigate("frame", "10");
  navigate("view", "20");
  navigate("back");
  expect(ed.camAnim.to.x).toBe(10);
  expect(ed.frameAt).toBe("10");
  expect(local.soloLayerId).toBe("base");
  navigate("back");
  expect(ed.camAnim.to).toEqual(initial);
  for (let i = 0; i < 101; i++) navigate("frame", String(i));
  for (let i = 0; i < 100; i++) expect(navigate("back")).toBe(true);
  expect(navigate("back")).toBe(false);
  expect(ed.frameAt).toBe("0");
  expect(ops).toBe(0);
});
