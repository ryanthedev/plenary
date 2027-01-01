// @ts-check
// Pooled Protocol v1.1 WebSocket sessions: transport, live presence, the op queue, blob requests, and turns per artboard.

import { Replica } from "../../packages/protocol/replica.js";
import { jsonCodec } from "../../packages/protocol/codec.js";
import { ELEMENT_STREAMS } from "../../packages/protocol/envelope.js";
import {
  MAX_PREVIEW_CHARS,
  MAX_PREVIEW_ELEMENTS,
  MAX_SELECT_IDS,
  presenceLimiter,
  presenceProblem,
} from "../../packages/protocol/presence.js";
import { wins } from "../../packages/core/doc.js";
import { bounds, center, unionBox } from "../../packages/core/geometry.js";
import { canonicalJson } from "../../packages/core/ui-ast.js";
import { PlenaryError } from "./errors.js";
import { normalizeBaseUrl, redactUrl, toWsUrl } from "./urls.js";
import { abortable } from "./abort.js";
import { assertBoardId } from "./validate.js";
import { chunkElementsForOps } from "./elements.js";

export const DEFAULT_TIMEOUT_MS = 15_000;
export const DEFAULT_IDLE_MS = 60_000;
export const DEFAULT_PRESENCE_REPEAT_MS = 8_000;
const MAX_ENTRY_LOG = 2_000;
/** PROTOCOL.md § Blobs: 10 `blob` requests per second per connection; the window is a little longer, for network jitter. */
const BLOB_REQUESTS_PER_WINDOW = 10;
const BLOB_WINDOW_MS = 1_100;

/**
 * An element op whose outcome in the room is followed, element by element.
 * @typedef {{
 *   stream: string,
 *   opId: string,
 *   sent: (id: string) => any,
 *   elements: Map<string, { room: any, roomOpId: string | null, landed: boolean }>,
 * }} TrackedWrite
 */

/**
 * Persistent per-board WebSocket session pool (Protocol v1.1).
 * Reuses one WebSocket per board across concurrent calls, has no overall session deadline,
 * reconnects after drops, closes idle sessions after `idleMs`, isolates per-sha1 blob errors,
 * and emits live presence (`cursor`, `select`, `preview`) with <=10s keepalive repeats.
 */
export class BoardSessionPool {
  /**
   * @param {{
   *   url: string,
   *   token: string,
   *   timeoutMs?: number,
   *   idleMs?: number,
   *   presenceRepeatMs?: number,
   *   clientName?: string,
   *   tab?: string,
   * }} opts
   */
  constructor({
    url,
    token,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    idleMs = DEFAULT_IDLE_MS,
    presenceRepeatMs = DEFAULT_PRESENCE_REPEAT_MS,
    clientName = "plenary-agent",
    tab = "agent",
  }) {
    this.baseUrl = normalizeBaseUrl(url);
    if (typeof token !== "string" || !token.trim()) {
      throw new PlenaryError("PLENARY_TOKEN (or --token) is required", { code: "config-error" });
    }
    this.authToken = token.trim();
    this.wsUrl = toWsUrl(this.baseUrl);
    this.safeWsUrl = redactUrl(this.wsUrl);
    this.timeoutMs = timeoutMs;
    this.idleMs = idleMs;
    this.presenceRepeatMs = Math.min(presenceRepeatMs, 10_000);
    this.clientName = clientName;
    this.tab = tab;
    this.closed = false;
    /** @type {Map<string, any>} */
    this.sessions = new Map();
    /** @type {Map<string, Promise<void>>} "board\nelement id" → settles when every turn taken so far is over */
    this.turns = new Map();
  }

  /**
   * Run `fn` once every earlier turn on any of these board elements is over, so overlapping artboard mutations on
   * this pool go one at a time. A turn ends when `fn` settles, whether it succeeded or not. Turns on all the ids are
   * taken at once, so two calls can never wait for each other.
   * @template T
   * @param {string} board
   * @param {string[]} ids
   * @param {() => Promise<T>} fn
   * @param {{ signal?: AbortSignal }} [opts]
   * @returns {Promise<T>}
   */
  async withTurn(board, ids, fn, { signal } = {}) {
    const keys = [...new Set(ids)].map(id => `${board}\n${id}`);
    const earlier = Promise.all(keys.map(k => this.turns.get(k)));
    /** @type {() => void} */
    let release = () => {};
    const released = new Promise(resolve => { release = () => resolve(undefined); });
    // A caller that gives up while waiting still holds its place until the earlier turns are over.
    const turn = Promise.all([earlier, released]).then(() => {
      for (const k of keys) if (this.turns.get(k) === turn) this.turns.delete(k);
    });
    for (const k of keys) this.turns.set(k, turn);
    try {
      await abortable(earlier, signal);
      return await fn();
    } finally {
      release();
    }
  }

  /** Number of currently tracked board sessions. */
  get size() {
    return this.sessions.size;
  }

  /** Get an existing session record for a board (or null). */
  getSession(board) {
    return this.sessions.get(assertBoardId(board)) ?? null;
  }

  /**
   * Acquire (or create) the persistent pooled session for `board`, wait until synced,
   * run `fn(session)`, and release (starting the idle timer when no calls or watchers remain).
   * @param {string} board
   * @param {(session: any) => Promise<any>} fn
   * @param {{ signal?: AbortSignal }} [opts]
   */
  async withSession(board, fn, { signal } = {}) {
    if (this.closed) {
      throw new PlenaryError("session pool is closed", { code: "closed" });
    }
    const boardId = assertBoardId(board);
    if (signal?.aborted) {
      throw new PlenaryError("request cancelled", { code: "cancelled" });
    }
    let session = this.sessions.get(boardId);
    if (!session || session.destroyed) {
      session = this._createSession(boardId);
      this.sessions.set(boardId, session);
    }
    session.activeOps++;
    session.clearIdleTimer();
    try {
      await session.ensureReady({ signal });
      return await fn(session);
    } finally {
      session.activeOps = Math.max(0, session.activeOps - 1);
      session.maybeStartIdleTimer();
    }
  }

  /**
   * Close one board session (if `board` given) or all sessions and mark the pool closed.
   * @param {string} [board]
   */
  close(board) {
    if (board !== undefined) {
      const boardId = assertBoardId(board);
      const s = this.sessions.get(boardId);
      if (s) {
        this.sessions.delete(boardId);
        s.destroy("closed");
      }
      return;
    }
    this.closed = true;
    for (const [id, s] of this.sessions) {
      this.sessions.delete(id);
      s.destroy("pool-closed");
    }
  }

  _createSession(boardId) {
    const pool = this;
    const replica = new Replica({ client: pool.clientName, tab: pool.tab });
    const limiter = presenceLimiter(Date.now);

    /** @type {WebSocket | null} */
    let ws = null;
    let pumpTimer = null;
    let idleTimer = null;
    let reconnectTimer = null;
    let presenceTimer = null;
    let connectTimer = null;
    let readyPromise = null;
    let resolveReady = null;
    let rejectReady = null;
    let destroyed = false;
    let connected = false;
    let hasSyncedOnce = false;
    let lastPresence = null;

    /** @type {Map<string, { resolve: Function, reject: Function, ackSeq: number | null, timer: any }>} */
    const opWaiters = new Map();
    /** @type {Map<string, Array<{ resolve: Function, reject: Function, timer: any }>>} */
    const blobWaiters = new Map();
    /** @type {Set<{ onEntries: (entries: any[]) => void, onClose?: (err: Error) => void }>} */
    const watchers = new Set();
    /** @type {any[]} */
    const entryLog = [];
    let entryLogFloor = 0;
    /** @type {Set<() => void>} callers of `whenSettled` waiting for this copy to change */
    const changeWaiters = new Set();
    /** @type {Set<TrackedWrite>} */
    const tracked = new Set();
    /** @type {any} the last snapshot message, whose elements are the room's own copy */
    let lastSnapshot = null;

    const notifyChange = () => {
      for (const wake of [...changeWaiters]) wake();
    };

    /**
     * Follow the room's own copy of every tracked element. The replica can't tell: after a version tie between two
     * YIELD_NONCE writes each replica keeps showing its own, while the room keeps the one it sequenced first.
     * @param {{ entries: any[], snapshot: boolean, reset: boolean }} did
     */
    const followTracked = did => {
      for (const write of tracked) {
        if (did.snapshot && lastSnapshot) {
          for (const el of lastSnapshot.streams?.[write.stream]?.elements ?? []) {
            const t = write.elements.get(el.id);
            if (t) { t.room = el; t.roomOpId = null; }
          }
        }
        for (const entry of did.entries) {
          if (entry.stream !== write.stream || (did.snapshot && lastSnapshot && entry.seq <= lastSnapshot.seq)) continue;
          for (const el of entry.op?.elements ?? []) {
            const t = write.elements.get(el.id);
            if (!t || !wins(el, t.room)) continue;
            // A later version was made on top of this write; the same version replaced it.
            if (t.roomOpId === write.opId && el.version === t.room.version) t.landed = false;
            t.room = el;
            t.roomOpId = entry.id;
            if (entry.id === write.opId) t.landed = true;
          }
        }
        if (replica.pending.has(write.opId)) {
          // The copy is loaded again from the start, so its story is too.
          if (did.reset) for (const t of write.elements.values()) { t.room = null; t.roomOpId = null; t.landed = false; }
          continue;
        }
        tracked.delete(write);
        const doc = replica.streams[write.stream];
        for (const [id, t] of write.elements) {
          // No entry to go by when a snapshot covered the write: then the room's copy must be the element as sent.
          if (!t.landed && t.roomOpId === null && t.room) t.landed = canonicalJson(t.room) === canonicalJson(write.sent(id));
          // Show what the room has, so the next write never builds on an update the room refused.
          if (!did.reset && !t.landed && t.room && !replica.hasPending(write.stream, id)) doc.apply({ elements: [t.room] }, { force: true });
        }
      }
    };

    const clearPumpTimer = () => {
      if (pumpTimer) { clearTimeout(pumpTimer); pumpTimer = null; }
    };
    const clearConnectTimer = () => {
      if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; }
    };
    const clearReconnectTimer = () => {
      if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    };
    const clearPresenceTimer = () => {
      if (presenceTimer) { clearInterval(presenceTimer); presenceTimer = null; }
    };
    const clearIdleTimer = () => {
      if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
    };

    const rejectAllBlobs = err => {
      for (const [sha, list] of blobWaiters) {
        blobWaiters.delete(sha);
        for (const w of list) {
          if (w.timer) clearTimeout(w.timer);
          w.reject(err);
        }
      }
    };

    const rejectAllOps = err => {
      for (const [id, w] of opWaiters) {
        opWaiters.delete(id);
        if (w.timer) clearTimeout(w.timer);
        w.reject(err);
      }
    };

    const sendFrame = msg => {
      if (destroyed || !ws || ws.readyState !== WebSocket.OPEN) return false;
      ws.send(/** @type {string | ArrayBufferView<ArrayBuffer>} */ (jsonCodec.encode(msg)));
      return true;
    };

    const sendPresence = msg => {
      if (destroyed || !ws || ws.readyState !== WebSocket.OPEN) return false;
      if (!replica.welcomed || !replica.role || replica.role === "viewer") return false;
      if (presenceProblem(msg, replica.role) !== null) return false;
      if (!limiter.allow(msg.k)) return false;
      return sendFrame({ t: "presence", ...msg });
    };

    const sendCursor = (x, y) => sendPresence({ k: "cursor", x, y });

    const sendSelect = (stream, ids) => {
      const sliced = Array.isArray(ids) ? ids.slice(0, MAX_SELECT_IDS) : [];
      return sendPresence({ k: "select", stream, ids: sliced });
    };

    const sendPreview = (stream, elements) => {
      if (!Array.isArray(elements) || elements.length === 0) return false;
      const sliced = elements.slice(0, MAX_PREVIEW_ELEMENTS);
      if (JSON.stringify(sliced).length > MAX_PREVIEW_CHARS) return false;
      return sendPresence({ k: "preview", stream, elements: sliced });
    };

    const startPresenceRepeat = () => {
      if (presenceTimer || !lastPresence || pool.presenceRepeatMs <= 0) return;
      presenceTimer = setInterval(() => {
        if (destroyed || !ws || ws.readyState !== WebSocket.OPEN || !replica.welcomed || !lastPresence) return;
        sendSelect(lastPresence.stream, lastPresence.ids);
        sendCursor(lastPresence.x, lastPresence.y);
      }, pool.presenceRepeatMs);
      presenceTimer.unref?.();
    };

    const announceWrite = (stream, ids) => {
      if (!replica.welcomed || !replica.role || replica.role === "viewer") return;
      if (!ELEMENT_STREAMS.includes(stream) || !Array.isArray(ids) || ids.length === 0) return;
      const doc = replica.streams[stream];
      const boxes = [];
      for (const id of ids) {
        const el = doc.getAny(id);
        if (el) boxes.push(bounds(el, doc));
      }
      const u = unionBox(boxes);
      const pt = u ? center(u) : { x: 0, y: 0 };
      const cappedIds = ids.slice(0, MAX_SELECT_IDS);
      lastPresence = { stream, ids: cappedIds, x: pt.x, y: pt.y };
      sendSelect(stream, cappedIds);
      sendCursor(pt.x, pt.y);
      startPresenceRepeat();
    };

    const closeSocket = (code = 1000, reason = "done") => {
      clearPumpTimer();
      clearConnectTimer();
      connected = false;
      const old = ws;
      ws = null;
      if (old) {
        old.onopen = null;
        old.onmessage = null;
        old.onerror = null;
        old.onclose = null;
        try {
          if (old.readyState === WebSocket.OPEN || old.readyState === WebSocket.CONNECTING) {
            old.close(code, reason);
          }
        } catch { /* already closed */ }
      }
    };

    const scheduleReconnect = () => {
      if (destroyed || pool.closed || reconnectTimer) return;
      if (session.activeOps === 0 && watchers.size === 0) return;
      const delay = Math.min(Math.max(50, replica.reconnectWait()), 2_000);
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        if (!destroyed && !pool.closed && (session.activeOps > 0 || watchers.size > 0)) {
          openSocket();
        }
      }, delay);
      reconnectTimer.unref?.();
    };

    const settleReadyFail = err => {
      clearConnectTimer();
      if (rejectReady) {
        const r = rejectReady;
        resolveReady = null;
        rejectReady = null;
        readyPromise = null;
        r(err);
      }
    };

    const checkReady = () => {
      if (replica.welcomed && !replica.awaitingSnapshot && replica.applied >= replica.target) {
        clearConnectTimer();
        connected = true;
        if (!hasSyncedOnce) {
          hasSyncedOnce = true;
          entryLogFloor = replica.applied;
        }
        if (resolveReady) {
          const r = resolveReady;
          resolveReady = null;
          rejectReady = null;
          r();
        }
        if (lastPresence) {
          sendSelect(lastPresence.stream, lastPresence.ids);
          sendCursor(lastPresence.x, lastPresence.y);
          startPresenceRepeat();
        }
      }
    };

    const pump = () => {
      clearPumpTimer();
      if (destroyed) return;
      if (replica.stopped) {
        const err = new PlenaryError(`protocol stopped: ${replica.stopped}`, { code: replica.stopped });
        settleReadyFail(err);
        rejectAllOps(err);
        rejectAllBlobs(err);
        closeSocket(1000, "stopped");
        return;
      }
      if (replica.needAuth) {
        const err = new PlenaryError("authentication failed", { code: "auth" });
        settleReadyFail(err);
        rejectAllOps(err);
        rejectAllBlobs(err);
        closeSocket(1000, "auth");
        return;
      }
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      for (const m of replica.outgoing()) sendFrame(m);
      if (replica.resync) {
        closeSocket(1000, "resync");
        if (session.activeOps > 0 || watchers.size > 0) {
          scheduleReconnect();
        }
        return;
      }
      const w = replica.wait();
      if (w !== null) {
        pumpTimer = setTimeout(pump, Math.max(1, w));
        pumpTimer.unref?.();
      }
    };

    const openSocket = () => {
      if (destroyed || pool.closed) return;
      clearReconnectTimer();
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;

      readyPromise = new Promise((res, rej) => {
        resolveReady = res;
        rejectReady = rej;
      });
      // Prevent unhandled rejection if connection fails while no caller is awaiting readyPromise directly
      readyPromise.catch(() => {});

      const sock = new WebSocket(pool.wsUrl);
      ws = sock;

      clearConnectTimer();
      connectTimer = setTimeout(() => {
        if (ws !== sock) return;
        const err = new PlenaryError(`timed out after ${pool.timeoutMs}ms waiting for board ${boardId}`, { code: "timeout" });
        replica.connectionFailed();
        closeSocket(1000, "connect-timeout");
        settleReadyFail(err);
        rejectAllOps(err);
        rejectAllBlobs(err);
        if (watchers.size > 0 && !replica.stopped && !replica.needAuth) {
          scheduleReconnect();
        }
      }, pool.timeoutMs);
      connectTimer.unref?.();

      sock.onopen = () => {
        if (ws !== sock || destroyed) return;
        for (const m of replica.connectMessages(pool.authToken, boardId)) sendFrame(m);
        pump();
      };

      sock.onerror = () => {
        if (ws !== sock) return;
        // onclose follows; keep error handling unified there unless ready hasn't settled
      };

      sock.onclose = e => {
        if (ws !== sock) return;
        clearPumpTimer();
        clearConnectTimer();
        clearPresenceTimer();
        connected = false;
        ws = null;
        if (destroyed) return;
        replica.connectionFailed();
        const closeErr = new PlenaryError(
          `WebSocket closed (${e.code}${e.reason ? `: ${e.reason}` : ""})`,
          { code: "ws-closed" },
        );
        rejectAllBlobs(closeErr);
        const wasConnecting = Boolean(resolveReady);
        if (wasConnecting) {
          // Failed before welcome/catch-up finished
          settleReadyFail(closeErr);
          rejectAllOps(closeErr);
        } else {
          // Dropped after being connected
          readyPromise = null;
        }
        // Keep reconnecting for active watchers (even if a reconnect attempt fails before welcome)
        // or for in-flight ops after an unexpected drop, unless protocol stopped or auth failed.
        if (!replica.stopped && !replica.needAuth && (watchers.size > 0 || (!wasConnecting && session.activeOps > 0))) {
          scheduleReconnect();
        }
        notifyChange();
      };

      sock.onmessage = e => {
        if (ws !== sock || destroyed) return;
        let msg;
        try { msg = jsonCodec.decode(e.data); }
        catch { return; }

        if (msg.t === "blob" && typeof msg.sha1 === "string") {
          const list = blobWaiters.get(msg.sha1);
          if (list && list.length > 0) {
            const w = list.shift();
            if (list.length === 0) blobWaiters.delete(msg.sha1);
            if (w.timer) clearTimeout(w.timer);
            w.resolve(msg.url);
          }
          return;
        }

        if (msg.t === "error") {
          const err = new PlenaryError(msg.message ?? msg.code ?? "server error", { code: msg.code ?? "server-error" });
          // Blob error reply rejects ONLY the request with that sha1; other pending work continues.
          if (typeof msg.sha1 === "string") {
            const list = blobWaiters.get(msg.sha1);
            if (list && list.length > 0) {
              const w = list.shift();
              if (list.length === 0) blobWaiters.delete(msg.sha1);
              if (w.timer) clearTimeout(w.timer);
              w.reject(err);
            }
            return;
          }
          if (msg.id && opWaiters.has(msg.id)) {
            const w = opWaiters.get(msg.id);
            opWaiters.delete(msg.id);
            if (w.timer) clearTimeout(w.timer);
            followTracked(replica.receive(msg));
            w.reject(err);
            pump();
            notifyChange();
            return;
          }
          followTracked(replica.receive(msg));
          notifyChange();
          settleReadyFail(err);
          if (msg.code === "auth" || msg.code === "version" || msg.code === "forbidden") {
            rejectAllOps(err);
            rejectAllBlobs(err);
            closeSocket(1000, msg.code);
          }
          pump();
          return;
        }

        if (msg.t === "ack" && msg.id && opWaiters.has(msg.id)) {
          opWaiters.get(msg.id).ackSeq = msg.seq;
        }

        if (msg.t === "snapshot") lastSnapshot = msg;
        const did = replica.receive(msg);
        followTracked(did);
        if (did.snapshot) lastSnapshot = null;
        if (did.snapshot) {
          entryLog.length = 0;
          entryLogFloor = replica.applied;
        }
        if (did.entries.length > 0) {
          for (const entry of did.entries) {
            entryLog.push(entry);
            if (entryLog.length > MAX_ENTRY_LOG) {
              const dropped = entryLog.shift();
              if (dropped && dropped.seq > entryLogFloor) entryLogFloor = dropped.seq;
            }
          }
          for (const entry of watchers) {
            try { entry.onEntries(did.entries); } catch { /* isolate watcher error */ }
          }
        }

        checkReady();

        for (const settledId of did.settled) {
          const w = opWaiters.get(settledId);
          if (w) {
            opWaiters.delete(settledId);
            if (w.timer) clearTimeout(w.timer);
            const entrySeq = did.entries.find(entry => entry.id === settledId)?.seq;
            w.resolve({ opId: settledId, seq: entrySeq ?? w.ackSeq ?? replica.applied });
          }
        }
        for (const droppedId of did.dropped) {
          const w = opWaiters.get(droppedId);
          if (w) {
            opWaiters.delete(droppedId);
            if (w.timer) clearTimeout(w.timer);
            w.reject(new PlenaryError(`op ${droppedId} was dropped by server`, { code: "op-dropped" }));
          }
        }
        pump();
        notifyChange();
      };
    };

    /** @param {{ signal?: AbortSignal }} [opts] */
    const ensureReady = async ({ signal } = {}) => {
      if (destroyed) throw new PlenaryError("session is closed", { code: "closed" });
      if (signal?.aborted) throw new PlenaryError("request cancelled", { code: "cancelled" });
      if (connected && ws && ws.readyState === WebSocket.OPEN && replica.welcomed && !replica.awaitingSnapshot && replica.applied >= replica.target) {
        return;
      }
      if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
        openSocket();
      }
      const p = readyPromise;
      if (!p) return;
      if (!signal) return await p;
      return await new Promise((resolve, reject) => {
        const onAbort = () => reject(new PlenaryError("request cancelled", { code: "cancelled" }));
        if (signal.aborted) { onAbort(); return; }
        signal.addEventListener("abort", onAbort, { once: true });
        p.then(
          val => { signal.removeEventListener("abort", onAbort); resolve(val); },
          err => { signal.removeEventListener("abort", onAbort); reject(err); },
        );
      });
    };

    /**
     * @param {string} stream
     * @param {any} op
     * @param {{ signal?: AbortSignal, onQueued?: (msg: any) => void }} [opts] `onQueued` gets the op's message before it is sent
     */
    const commitOp = (stream, op, { signal, onQueued } = {}) => new Promise((resolve, reject) => {
      if (destroyed) { reject(new PlenaryError("session is closed", { code: "closed" })); return; }
      if (signal?.aborted) { reject(new PlenaryError("request cancelled", { code: "cancelled" })); return; }
      let msg;
      try { msg = replica.local(stream, op); }
      catch (err) { reject(new PlenaryError(err?.message ?? String(err), { code: "bad-op" })); return; }
      if (!msg?.id) {
        reject(new PlenaryError("op was held instead of queued", { code: "op-held" }));
        return;
      }
      onQueued?.(msg);
      const onAbort = () => {
        const w = opWaiters.get(msg.id);
        if (w) {
          opWaiters.delete(msg.id);
          if (w.timer) clearTimeout(w.timer);
          reject(new PlenaryError("request cancelled", { code: "cancelled" }));
        }
      };
      if (signal) signal.addEventListener("abort", onAbort, { once: true });
      const timer = setTimeout(() => {
        if (opWaiters.has(msg.id)) {
          opWaiters.delete(msg.id);
          if (signal) signal.removeEventListener("abort", onAbort);
          reject(new PlenaryError(`op ${msg.id} timed out after ${pool.timeoutMs}ms`, { code: "timeout" }));
        }
      }, pool.timeoutMs);
      timer.unref?.();
      opWaiters.set(msg.id, {
        resolve: res => {
          if (signal) signal.removeEventListener("abort", onAbort);
          if (ELEMENT_STREAMS.includes(stream) && Array.isArray(op?.elements) && op.elements.length) {
            announceWrite(stream, op.elements.map(e => e.id));
          }
          resolve(res);
        },
        reject: err => {
          if (signal) signal.removeEventListener("abort", onAbort);
          reject(err);
        },
        ackSeq: null,
        timer,
      });
      pump();
    });

    /**
     * Run `fn` at a moment when this copy is synced and holds no unanswered write to these elements, so what `fn`
     * reads (and any op it commits before its first `await`) is based on what the room confirmed.
     * @template T
     * @param {string} stream
     * @param {string[]} ids
     * @param {() => T | Promise<T>} fn
     * @param {{ signal?: AbortSignal }} [opts]
     * @returns {Promise<T>}
     */
    const whenSettled = async (stream, ids, fn, { signal } = {}) => {
      const deadline = Date.now() + pool.timeoutMs;
      for (;;) {
        await ensureReady({ signal });
        if (!ids.some(id => replica.hasPending(stream, id))) return await fn();
        const left = deadline - Date.now();
        if (left <= 0) {
          throw new PlenaryError(`timed out after ${pool.timeoutMs}ms waiting for an earlier write to settle`, { code: "timeout", details: { ids } });
        }
        /** @type {() => void} */
        let wake = () => {};
        const changed = new Promise(resolve => { wake = () => resolve(undefined); });
        const timer = setTimeout(wake, left);
        changeWaiters.add(wake);
        try {
          await abortable(changed, signal);
        } finally {
          clearTimeout(timer);
          changeWaiters.delete(wake);
        }
      }
    };

    /**
     * Commit one element op and learn which of `ids` the room kept. Call it inside `whenSettled` for those ids.
     * `sent` are the elements as they went out; `lost` lists the tracked ones another write beat.
     * @param {string} stream
     * @param {any[]} elements
     * @param {string[]} ids
     * @param {{ signal?: AbortSignal }} [opts]
     * @returns {Promise<{ opId: string, seq: number, sent: any[], lost: Array<{ id: string, sent: any, room: any }> }>}
     */
    const commitConfirmed = async (stream, elements, ids, { signal } = {}) => {
      // Read before the op is shown: nothing is pending for these ids, so this is the room's copy.
      const bases = new Map(ids.map(id => [id, replica.streams[stream].getAny(id)]));
      /** @type {TrackedWrite | null} */
      let write = null;
      const res = await commitOp(stream, { elements }, {
        signal,
        onQueued: msg => {
          write = {
            stream,
            opId: msg.id,
            sent: id => msg.op.elements.find(el => el.id === id),
            elements: new Map(ids.map(id => [id, { room: bases.get(id) ?? null, roomOpId: null, landed: false }])),
          };
          tracked.add(write);
        },
      });
      const sent = elements.map(el => write.sent(el.id));
      const lost = [];
      for (const [id, t] of write.elements) if (!t.landed) lost.push({ id, sent: write.sent(id), room: t.room });
      return { opId: res.opId, seq: res.seq, sent, lost };
    };

    /**
     * @param {string} stream
     * @param {any[]} elements
     * @param {{ signal?: AbortSignal }} [opts]
     */
    const commitElements = async (stream, elements, { signal } = {}) => {
      const chunks = chunkElementsForOps(elements);
      /** @type {string[]} */
      const opIds = [];
      /** @type {string[]} */
      const committedIds = [];
      let lastSeq = replica.applied;
      for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i];
        try {
          const res = await commitOp(stream, { elements: chunk }, { signal });
          opIds.push(res.opId);
          for (const el of chunk) committedIds.push(el.id);
          lastSeq = res.seq;
        } catch (err) {
          if (opIds.length > 0) {
            const prevDetails = err?.details && typeof err.details === "object" ? err.details : {};
            throw new PlenaryError(
              `chunk ${i + 1}/${chunks.length} failed after ${opIds.length} committed op(s): ${err?.message ?? err}`,
              {
                code: err?.code ?? "partial-write",
                status: err?.status,
                details: {
                  ...prevDetails,
                  committedOpIds: opIds,
                  committedIds,
                  failedChunkIndex: i,
                  totalChunks: chunks.length,
                },
              },
            );
          }
          throw err;
        }
      }
      if (committedIds.length > 0) {
        announceWrite(stream, committedIds);
      }
      return {
        opId: opIds[opIds.length - 1],
        opIds,
        seq: lastSeq,
        chunks: chunks.length,
      };
    };

    /** When each recent blob request goes out. @type {number[]} */
    let blobTimes = [];
    /**
     * Wait for a place under the server's limit of blob requests per connection, which refuses any over it.
     * @param {AbortSignal} [signal]
     */
    const blobTurn = async signal => {
      const now = Date.now();
      const at = blobTimes.length < BLOB_REQUESTS_PER_WINDOW ? now : Math.max(now, blobTimes[0] + BLOB_WINDOW_MS);
      blobTimes = [...blobTimes, at].slice(-BLOB_REQUESTS_PER_WINDOW);
      if (at <= now) return;
      /** @type {ReturnType<typeof setTimeout> | undefined} */
      let timer;
      try {
        await abortable(new Promise(resolve => { timer = setTimeout(() => resolve(undefined), at - now); }), signal);
      } finally {
        clearTimeout(timer);
      }
    };

    /**
     * @param {string} sha1
     * @param {{ put?: boolean, signal?: AbortSignal }} [opts]
     */
    const requestBlobUrl = async (sha1, opts = {}) => {
      await blobTurn(opts.signal);
      return sendBlobRequest(sha1, opts);
    };

    /**
     * @param {string} sha1
     * @param {{ put?: boolean, signal?: AbortSignal }} opts
     */
    const sendBlobRequest = (sha1, { put = false, signal } = {}) => new Promise((resolve, reject) => {
      if (destroyed || !ws || ws.readyState !== WebSocket.OPEN) {
        reject(new PlenaryError("session is not connected", { code: "ws-closed" }));
        return;
      }
      if (signal?.aborted) {
        reject(new PlenaryError("request cancelled", { code: "cancelled" }));
        return;
      }
      const entry = {
        resolve: url => {
          if (signal) signal.removeEventListener("abort", onAbort);
          resolve(url);
        },
        reject: err => {
          if (signal) signal.removeEventListener("abort", onAbort);
          reject(err);
        },
        timer: null,
      };
      const removeEntry = () => {
        const list = blobWaiters.get(sha1);
        if (!list) return;
        const idx = list.indexOf(entry);
        if (idx >= 0) list.splice(idx, 1);
        if (list.length === 0) blobWaiters.delete(sha1);
      };
      const onAbort = () => {
        removeEntry();
        if (entry.timer) clearTimeout(entry.timer);
        reject(new PlenaryError("request cancelled", { code: "cancelled" }));
      };
      if (signal) signal.addEventListener("abort", onAbort, { once: true });
      entry.timer = setTimeout(() => {
        removeEntry();
        if (signal) signal.removeEventListener("abort", onAbort);
        reject(new PlenaryError(`blob URL request for ${sha1} timed out`, { code: "timeout" }));
      }, pool.timeoutMs);
      entry.timer.unref?.();

      const list = blobWaiters.get(sha1) ?? [];
      list.push(entry);
      blobWaiters.set(sha1, list);
      sendFrame({ t: "blob", sha1, ...(put ? { put: true } : {}) });
    });

    const addWatcher = (onEntries, onClose) => {
      const w = { onEntries, onClose };
      watchers.add(w);
      clearIdleTimer();
      return () => {
        watchers.delete(w);
        session.maybeStartIdleTimer();
      };
    };

    const maybeStartIdleTimer = () => {
      if (destroyed || session.activeOps > 0 || watchers.size > 0) return;
      if (pool.idleMs < 0 || !Number.isFinite(pool.idleMs)) return;
      clearIdleTimer();
      if (pool.idleMs === 0) {
        pool.sessions.delete(boardId);
        destroy("idle");
        return;
      }
      idleTimer = setTimeout(() => {
        idleTimer = null;
        if (!destroyed && session.activeOps === 0 && watchers.size === 0) {
          pool.sessions.delete(boardId);
          destroy("idle");
        }
      }, pool.idleMs);
      idleTimer.unref?.();
    };

    const destroy = (reason = "closed") => {
      if (destroyed) return;
      destroyed = true;
      clearIdleTimer();
      clearReconnectTimer();
      clearPresenceTimer();
      const err = new PlenaryError(`board session closed (${reason})`, { code: "ws-closed" });
      settleReadyFail(err);
      rejectAllOps(err);
      rejectAllBlobs(err);
      for (const w of [...watchers]) {
        try { w.onClose?.(err); } catch { /* isolate watcher error */ }
      }
      watchers.clear();
      closeSocket(1000, reason);
      notifyChange();
    };

    const session = {
      board: boardId,
      replica,
      activeOps: 0,
      get destroyed() { return destroyed; },
      get connected() { return connected && ws !== null && ws.readyState === WebSocket.OPEN; },
      get ws() { return ws; },
      get entryLog() { return entryLog; },
      get entryLogFloor() { return entryLogFloor; },
      ensureReady,
      commitOp,
      commitElements,
      commitConfirmed,
      whenSettled,
      requestBlobUrl,
      sendCursor,
      sendSelect,
      sendPreview,
      announceWrite,
      addWatcher,
      clearIdleTimer,
      maybeStartIdleTimer,
      destroy,
    };
    return session;
  }
}
