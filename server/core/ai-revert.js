// @ts-check
import { subjects } from "../ports/bus.js";
import { PROTOCOL_VERSION, OP_TIMEOUT_MS, W } from "../../packages/protocol/envelope.js";
import { jsonCodec } from "../../packages/protocol/codec.js";

/**
 * Short-lived writer using the same numbered inbox as a gateway. Split long
 * journals at the room's deduplication window so retries can replay each id.
 * @param {import("../ports/bus.js").Bus} bus
 * @param {(tenant:string,board:string)=>Promise<unknown>} open
 * @param {import("../ports/registry.js").AiRun} run
 * @param {string} user
 * @param {()=>Promise<string>} editorRole
 * @param {AbortSignal} signal
 */
export async function submitInverse(bus, open, run, user, editorRole, signal) {
  const { tenant, board, id, inverseOps } = run;
  await open(tenant, board);
  const inbox = subjects.inbox(tenant, board);
  for (let start = 0; start < inverseOps.length; start += W) {
    const client = `revert-${id}-${start}`;
    const gateway = crypto.randomUUID(),
      conn = crypto.randomUUID();
    let n = 0;
    /** @type {((data:Record<string,unknown>)=>void)|undefined} */
    let receive;
    const unsubscribe = bus.subscribe(subjects.gateway(tenant, board, gateway), (m) => {
      if (m.conn === conn && receive) receive(m.data ? jsonCodec.decode(m.data) : {});
    });
    /** @param {Record<string,unknown>} msg @returns {Promise<number>} */
    async function send(msg) {
      const role = await editorRole();
      signal.throwIfAborted();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(fail, OP_TIMEOUT_MS);
        function clear() {
          clearTimeout(timer);
          signal.removeEventListener("abort", fail);
          receive = undefined;
        }
        function fail() {
          clear();
          reject(Error("room did not acknowledge revert"));
        }
        signal.addEventListener("abort", fail, { once: true });
        receive = (data) => {
          if (data.t === "ack" && data.id !== msg.id) return;
          if (data.t !== (msg.t === "hello" ? "welcome" : "ack") || typeof data.seq !== "number") return fail();
          clear();
          resolve(data.seq);
        };
        bus.publish(inbox, { gateway, conn, client, user, name: user, role, n: ++n, msg }).catch(fail);
      });
    }
    try {
      const sentAt = await send({ t: "hello", v: PROTOCOL_VERSION, board, client });
      for (let i = start; i < Math.min(start + W, inverseOps.length); i++) {
        const { stream, op } = inverseOps[i];
        await send({ t: "op", id: `${client}:${i + 1}`, sentAt, stream, op });
      }
    } finally {
      unsubscribe();
      bus.publish(inbox, { gateway, conn, closed: true, n: ++n }).catch(() => {});
    }
  }
}
