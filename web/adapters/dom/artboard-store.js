// @ts-check
import { decodeAst } from "./artboard-blob.js";

/** @typedef {import("../../../packages/core/ui-ast.js").UiAstDocument} Ast */

/**
 * The page's verified designs by hash, shared by the overlay, the writer, the posters and the design panels.
 * Blobs are immutable, so a cached AST never goes stale; callers must not change one in place.
 *
 * A hash that failed is not asked for again until the link comes back (it may have been the link), or until a person's
 * own action insists (`retry`). Each failure is reported once.
 * @param {any} session  web/core/session.js's handle: fetchAstBytes(hash) and onStatus(fn)
 * @param {{ limit?: number, failedLimit?: number, inUse?: () => ReadonlySet<string>, onChange?: () => void, onError?: (hash: string, error: Error) => void }} [opts]
 *   inUse: the hashes the board points at now. `admits` and eviction go by it.
 */
export function createAstStore(session, { limit = 64, failedLimit = 128, inUse = () => new Set(), onChange = () => {}, onError = () => {} } = {}) {
  /** @type {Map<string, Ast>} */
  const asts = new Map();
  /** @type {Map<string, Error>} */
  const failed = new Map();
  /** @type {Map<string, Promise<Ast>>} */
  const pending = new Map();
  /** @type {Map<string, Promise<Ast>>} reads that nothing keeps */
  const reading = new Map();
  let revision = 0;

  function keep(map, key, value, max) {
    map.delete(key);
    map.set(key, value);
    if (map.size <= max) return;
    // The one used longest ago goes, those the board no longer points at first.
    const used = map === asts ? inUse() : null;
    let victim = map.keys().next().value;
    if (used) for (const old of map.keys()) if (old !== key && !used.has(old)) { victim = old; break; }
    map.delete(victim);
  }
  /**
   * Is there room to load one more design without dropping one the board uses? Whoever lists every artboard asks this
   * first: on a board with more designs than `limit`, each load would otherwise drop the next one the list needs, forever.
   */
  function admits() {
    const used = inUse();
    let taken = pending.size;
    for (const hash of asts.keys()) if (used.has(hash)) taken++;
    return taken < limit;
  }
  /** @param {string} hash @returns {Ast | null} */
  function get(hash) {
    const ast = asts.get(hash);
    if (!ast) return null;
    keep(asts, hash, ast, limit);
    return ast;
  }
  /** @param {string} hash @param {Ast} ast */
  function set(hash, ast) {
    failed.delete(hash);
    if (asts.get(hash) === ast) return;
    keep(asts, hash, ast, limit);
    revision++;
    onChange();
  }
  /** @param {string} hash @param {Error} error */
  function fail(hash, error) {
    const known = failed.has(hash);
    keep(failed, hash, error, failedLimit);
    if (known) return;
    onError(hash, error);
    onChange();
  }
  /** @param {string} hash @returns {Promise<Ast>} */
  const fetchAst = hash => Promise.resolve().then(() => session.fetchAstBytes(hash)).then(bytes => decodeAst(hash, bytes));
  /** @param {string} hash @param {{ retry?: boolean }} [opts] @returns {Promise<Ast>} */
  function load(hash, { retry = false } = {}) {
    const ast = get(hash);
    if (ast) return Promise.resolve(ast);
    const running = pending.get(hash);
    if (running) return running;
    if (failed.has(hash) && !retry) return Promise.reject(failed.get(hash));
    const job = fetchAst(hash).then(
      ast => { pending.delete(hash); set(hash, ast); return ast; },
      error => { pending.delete(hash); fail(hash, error); throw error; },
    );
    pending.set(hash, job);
    return job;
  }
  /**
   * A design to read once. It is kept only while there is room, so reading through a board with more designs than
   * `limit` never pushes out one that is being shown or edited.
   * @param {string} hash @param {{ retry?: boolean }} [opts] @returns {Promise<Ast>}
   */
  function read(hash, { retry = false } = {}) {
    if (asts.has(hash) || pending.has(hash) || admits()) return load(hash, { retry });
    const running = reading.get(hash);
    if (running) return running;
    if (failed.has(hash) && !retry) return Promise.reject(failed.get(hash));
    const job = fetchAst(hash).then(ast => { failed.delete(hash); return ast; }, error => { fail(hash, error); throw error; })
      .finally(() => reading.delete(hash));
    reading.set(hash, job);
    return job;
  }
  const stop = session.onStatus?.(status => {
    if (status !== "live" || !failed.size) return;
    failed.clear();
    onChange();
  });
  return {
    get, set, fail, load, read, admits,
    /** @param {string} hash */
    has: hash => asts.has(hash),
    failed: /** @type {ReadonlyMap<string, Error>} */ (failed),
    get size() { return asts.size; },
    /** Changes with every AST stored: a render key (the size stops moving once the store is full). */
    get revision() { return revision; },
    destroy() {
      stop?.();
      asts.clear();
      failed.clear();
    },
  };
}
/** @typedef {ReturnType<typeof createAstStore>} AstStore */
