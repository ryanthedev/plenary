// @ts-check
// What the component library and the Design Inspector can do with components: one list, one set of writes.
import { artboardOf } from "../../../packages/core/artboard.js";
import { deleteComponentVariant, upsertComponentVariant } from "../../../packages/core/ui-ast.js";
import { listPrototypeTargets } from "../../../packages/core/views.js";
import { insertComponent, pasteTarget, resetInstance } from "./artboard-author.js";

/** @typedef {import("../../../packages/core/ui-ast.js").UiAstDocument} Ast */
/** @typedef {{ status: "ready", ast: Ast, hash: string } | { status: "loading" | "failed", ast: null, hash: string | null }} AstState */
/**
 * @typedef {object} ComponentSource  one artboard of the board, and the components its design defines
 * @property {string} artboardId
 * @property {string} title
 * @property {"ready" | "loading" | "failed"} status
 * @property {{ id: string, name: string, variants: string[], defaultVariant: string }[]} components
 */

/** How many designs are read at once for the library. */
const READS = 4;
const message = error => (error instanceof Error ? error.message : String(error));

/**
 * @param {object} deps
 * @param {any} deps.session
 * @param {(id: string) => AstState} deps.getAstState  asks for the design when it isn't loaded
 * @param {(edit: any, transform: (base: any, peer: string) => any) => Promise<any>} deps.writeAst
 * @param {() => any} deps.getNodeSelection
 * @param {(text: string, ms?: number) => void} deps.toast
 * @param {((hash: string, o?: { retry?: boolean }) => Promise<Ast>) | null} [deps.readAst]  a design by its hash, also one
 *   the page has no room to keep: the library lists every artboard of the board, however many there are
 * @param {() => void} [deps.onChange]
 * @param {() => boolean} [deps.canEdit]
 */
export function createComponentActions({ session, getAstState, writeAst, getNodeSelection, toast, readAst = null, onChange = () => {}, canEdit = () => session.canWriteStream("board") && !session.readOnly }) {
  const doc = () => session.eds.board.doc;

  /** What designs the page doesn't keep define, by hash. Only the components stay, not the designs. @type {Map<string, Ast["components"]>} */
  const defined = new Map();
  /** @type {Map<string, Promise<void>>} */
  const reading = new Map();
  /** @type {Set<string>} */
  const waiting = new Set();
  let revision = 0;

  /** Read the designs still missing, a few at a time. */
  function readOn() {
    for (const hash of waiting) {
      if (reading.size >= READS || !readAst) return;
      waiting.delete(hash);
      reading.set(hash, readAst(hash).then(ast => { defined.set(hash, ast.components); }, () => {})   // the store reports a failure and remembers it
        .then(() => { reading.delete(hash); revision++; onChange(); readOn(); }));
    }
  }
  /** @param {string} id @returns {{ status: AstState["status"], components: Ast["components"] | null, hash: string | null }} */
  function definitions(id) {
    const { status, ast, hash } = getAstState(id);
    if (ast) return { status, components: ast.components, hash };
    const components = (hash && defined.get(hash)) || null;
    return { status: components ? "ready" : status, components, hash };
  }
  /** The variant an instance without one shows. @param {{ defaultVariant?: string }} component */
  const defaultOf = component => component.defaultVariant ?? "default";

  /** @returns {ComponentSource[]} */
  function list() {
    /** @type {Set<string>} */
    const current = new Set();
    waiting.clear();
    const sources = listPrototypeTargets(doc()).filter(t => t.kind === "artboard").map(({ id, name }) => {
      const { status, components, hash } = definitions(id);
      if (hash) current.add(hash);
      if (hash && status === "loading" && !reading.has(hash)) waiting.add(hash);
      return {
        artboardId: id, title: name, status,
        components: Object.values(components ?? {}).map(c => {
          const defaultVariant = defaultOf(c);
          return { id: c.id, name: c.name, defaultVariant, variants: [...new Set([defaultVariant, ...Object.keys(c.variants ?? {})])] };
        }),
      };
    });
    for (const hash of defined.keys()) if (!current.has(hash)) defined.delete(hash);
    readOn();
    return sources;
  }

  /** An artboard's design for an edit or an insertion: the loaded one, else read now. @param {string} id @returns {Promise<{ ast: Ast, hash: string }>} */
  async function designOf(id) {
    const { status, ast, hash } = getAstState(id);
    if (ast) return { ast, hash };
    if (hash && readAst) return { ast: await readAst(hash, { retry: true }), hash };
    throw new Error(status === "failed" ? "This artboard's design could not be loaded" : "This artboard is still loading");
  }

  /** The artboard an insertion goes into: the one worked in, or the one selected. @returns {string | null} */
  function activeArtboard() {
    const selected = getNodeSelection()?.el?.id;
    if (selected) return selected;
    const artboards = session.eds.board.selected().filter(el => artboardOf(el));
    return artboards.length === 1 ? artboards[0].id : null;
  }

  /** Save one edit of an artboard's design. Resolves to whether it was saved; a refusal is shown, never thrown. */
  async function write(id, nodeId, transform) {
    try {
      if (!canEdit()) throw new Error("You can't edit this board");
      const check = () => {
        const el = doc().get(id);
        if (!el || el.isDeleted) throw new Error("This artboard is gone");
        if (el.locked) throw new Error("This artboard is locked");
      };
      check();
      const { ast, hash } = await designOf(id);
      check();
      if (!canEdit()) throw new Error("You can't edit this board");
      await writeAst({ id, base: ast, hash, nodeId: nodeId ?? ast.rootId, refused: () => {} }, transform);
      return true;
    } catch (error) {
      toast(message(error), 4000);
      return false;
    } finally { onChange(); }
  }

  return {
    list,
    activeArtboard,
    /** Changes when a design the page doesn't keep was read, or couldn't be: a render key. */
    get revision() { return revision; },
    /** A component as its artboard defines it; null while that isn't loaded, or when it is gone. @param {string} artboardId @param {string} componentId */
    definition: (artboardId, componentId) => {
      const { components } = definitions(artboardId);
      return components && Object.hasOwn(components, componentId) ? components[componentId] : null;
    },
    /** Insert an instance into the active artboard, in or after its selected layer. @param {string} sourceId @param {string} componentId @param {string} [variant] */
    async insert(sourceId, componentId, variant) {
      const id = activeArtboard();
      if (!id) { toast("Select the artboard to insert into", 3000); return false; }
      const nodeId = getNodeSelection()?.el?.id === id ? getNodeSelection().row.nodeId : null;
      /** @type {Ast} */
      let source;
      try { source = (await designOf(sourceId)).ast; } catch (error) { toast(message(error), 4000); return false; }
      return write(id, nodeId, (base, peer) => {
        const { parent, index } = pasteTarget(base, nodeId), from = sourceId === id ? base : source, component = from.components[componentId];
        if (component && variant !== undefined && variant !== defaultOf(component) && !Object.hasOwn(component.variants ?? {}, variant)) throw new Error(`The variant "${variant}" is gone`);
        return insertComponent(base, from, componentId, { parent, index, variant }, peer);
      });
    },
    /**
     * Create a variant, or change what an existing one overrides: `patch` maps a node of the definition to its overrides.
     * The default variant is protected: every instance without a variant of its own shows it.
     * `instance`: also show that instance as the variant, its own overrides gone into it: one save, so one undo.
     * @param {string} artboardId @param {string} componentId @param {string} name @param {Record<string, any>} [patch]
     * @param {{ create?: boolean, instance?: string | null }} [o]
     */
    saveVariant(artboardId, componentId, name, patch = {}, { create = false, instance = null } = {}) {
      const key = name.trim();
      return write(artboardId, instance, (base, peer) => {
        const component = base.components[componentId];
        if (!component) throw new Error("This component is gone");
        if (!key) throw new Error("Name the variant");
        if (create && (key === defaultOf(component) || Object.hasOwn(component.variants ?? {}, key))) throw new Error(`There is already a variant "${key}"`);
        if (!create && key === defaultOf(component)) throw new Error("The default variant is protected");
        if (!create && !Object.hasOwn(component.variants ?? {}, key)) throw new Error(`The variant "${key}" is gone`);
        const next = upsertComponentVariant(base, componentId, key, patch);
        return instance === null ? next : resetInstance(next, instance, key, peer);
      });
    },
    /** Delete a variant; its instances go back to the default one. @param {string} artboardId @param {string} componentId @param {string} name */
    deleteVariant(artboardId, componentId, name) {
      return write(artboardId, null, base => deleteComponentVariant(base, componentId, name));
    },
  };
}
/** @typedef {ReturnType<typeof createComponentActions>} ComponentActions */
