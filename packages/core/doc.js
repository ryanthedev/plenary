// @ts-check
// The board in memory, and the one way to change it: apply an op.
//
// An op is { elements?: Element[], appState?: object, files?: object } — whole
// elements, each with a bumped version, a shallow patch of appState.herdr, and
// image blobs by file id (add-only: an id is its content's hash, so it never changes). The same op
// goes to the file, to the server and to every other viewer, so local edits,
// undo, agent edits and remote edits are all one code path.

import { clone, layersOf, layerOf, zOf, isLabel, BASE_LAYER } from "./model.js";

// Does `incoming` win over `current`? Higher version wins; a tie goes to the
// lower versionNonce, so every replica picks the same winner.
export function wins(incoming, current) {
  if (!current) return true;
  if ((incoming.version ?? 0) !== (current.version ?? 0)) return (incoming.version ?? 0) > (current.version ?? 0);
  return (incoming.versionNonce ?? 0) < (current.versionNonce ?? 0);
}

const MAX_EDIT_LOG = 256;

export class Doc {
  constructor(scene) {
    /** @type {((layerId: string) => boolean) | null} */
    this._localLayerFilter = null;
    this.hideMarkup = false;
    /** @type {number} */
    this._structRev = 0;
    /** @type {{ rev: number, id: string, idx: number, el: any }[]} */
    this._edits = [];
    this.load(scene);
  }

  load(scene) {
    this.byId = new Map();
    for (const el of scene.elements ?? []) this.byId.set(el.id, el);
    this.appState = { ...(scene.appState ?? {}) };
    this.appState.herdr = { ...(this.appState.herdr ?? {}) };
    this.appState.herdr.layers = layersOf(this.appState);
    this.files = { ...(scene.files ?? {}) };
    this.rev = (this.rev ?? 0) + 1;
    this._structRev++;
    this._sorted = null;
    this._sortedPos = null;
    this._visible = null;
    this._visibleRev = -1;
    this._labels = null;
    this._edits.length = 0;
  }

  get(id) { const el = this.byId.get(id); return el && !el.isDeleted ? el : null; }
  getAny(id) { return this.byId.get(id) ?? null; }
  get layers() { return this.appState.herdr.layers; }
  layer(id) {
    const ls = this.layers;
    if (ls.length === 1) return ls[0];
    for (let i = 0; i < ls.length; i++) if (ls[i].id === id) return ls[i];
    return ls[0];
  }

  // Live elements in paint order: layer order (first is bottom), then z.
  live() {
    if (!this._sorted) {
      const ls = this.layers;
      const singleLayer = ls.length === 1;
      const rank = singleLayer ? null : new Map(ls.map((l, i) => [l.id, i]));
      const arr = [];
      let isSorted = true;
      let prevRank = -Infinity;
      let prevZ = -Infinity;
      for (const e of this.byId.values()) {
        if (!e.isDeleted) {
          arr.push(e);
          if (isSorted) {
            const r = singleLayer ? 0 : (rank.get(layerOf(e)) ?? 0);
            const z = zOf(e);
            if (r < prevRank || (r === prevRank && z < prevZ)) isSorted = false;
            else { prevRank = r; prevZ = z; }
          }
        }
      }
      if (!isSorted) {
        // JS Array.prototype.sort is guaranteed stable since ES2019 (preserves insertion order on ties).
        if (singleLayer) {
          arr.sort((a, b) => zOf(a) - zOf(b));
        } else {
          arr.sort((a, b) => ((rank.get(layerOf(a)) ?? 0) - (rank.get(layerOf(b)) ?? 0)) || (zOf(a) - zOf(b)));
        }
      }
      this._sorted = arr;
      this._sortedPos = null;   // populated lazily on first incremental edit (saves O(N) Map build on read-only/cold paint)
    }
    return this._sorted;
  }

  /**
   * Set or clear a viewer-local layer visibility filter without mutating shared `appState.herdr.layers`.
   * Pass `null` to restore shared board layer visibility.
   * @param {((layerId: string) => boolean) | null} fn
   */
  setLocalLayerFilter(fn) {
    const next = typeof fn === "function" ? fn : null;
    if (this._localLayerFilter === next) return;
    this._localLayerFilter = next;
    this.invalidateVisibility();
  }

  setMarkupVisible(show) {
    if (this.hideMarkup === !show) return;
    this.hideMarkup = !show;
    this.invalidateVisibility();
  }

  shows(el) { return !this.hideMarkup || el?.customData?.markup !== true; }

  invalidateVisibility() {
    this.rev++;
    this._structRev++;
    this._visible = null;
    this._visibleRev = -1;
    this._edits.length = 0;
  }

  /** Effective visibility of a layer for this viewer (respecting any local override without mutating shared state). */
  isLayerVisible(id) {
    if (this._localLayerFilter) return Boolean(this._localLayerFilter(id));
    const l = this.layer(id);
    return Boolean(l?.visible);
  }

  // Elements a person can see and touch (visible, unlocked layers).
  visible() {
    if (this._visible && this._visibleRev === this.rev && this._sorted) return this._visible;
    const live = this.live();
    let vis;
    if (this._localLayerFilter) {
      const fn = this._localLayerFilter;
      vis = live.filter(e => Boolean(fn(layerOf(e))));
    } else {
      const ls = this.layers;
      let anyHidden = false;
      for (let i = 0; i < ls.length; i++) if (!ls[i].visible) { anyHidden = true; break; }
      if (!anyHidden) vis = live;
      else {
        const hidden = new Set();
        for (let i = 0; i < ls.length; i++) if (!ls[i].visible) hidden.add(ls[i].id);
        vis = live.filter(e => !hidden.has(layerOf(e)));
      }
    }
    if (this.hideMarkup) vis = vis.filter(e => this.shows(e));
    this._visible = vis;
    this._visibleRev = this.rev;
    return vis;
  }
  // The ids that picking `el` picks: its whole (outermost) group, but only the members a person can see, or it alone.
  pickedWith(el) {
    const g = el.groupIds?.[el.groupIds.length - 1];
    if (!g) return [el.id];
    if (!this._groups || this._groupsRev !== this.rev) {
      /** @type {Map<string, string[]>} */
      const groups = new Map();
      for (const e of this.visible()) for (const id of e.groupIds ?? []) {
        const ids = groups.get(id);
        if (ids) ids.push(e.id); else groups.set(id, [e.id]);
      }
      this._groups = groups; this._groupsRev = this.rev;
    }
    return this._groups.get(g) ?? [el.id];
  }
  editable(el) { const id = layerOf(el); const l = this.layer(id); return this.shows(el) && this.isLayerVisible(id) && !l.locked && !el.locked; }

  labelOf(shape) {
    if (!this._labels) {
      const m = new Map();
      for (const el of this.byId.values()) {
        if (!el.isDeleted && isLabel(el) && !m.has(el.containerId)) m.set(el.containerId, el);
      }
      this._labels = m;
    }
    return this._labels.get(shape.id) ?? null;
  }

  maxZ(layer = BASE_LAYER) { let z = 0; for (const el of this.byId.values()) if (!el.isDeleted && layerOf(el) === layer) z = Math.max(z, zOf(el)); return z; }
  minZ(layer = BASE_LAYER) { let z = 0; for (const el of this.byId.values()) if (!el.isDeleted && layerOf(el) === layer) z = Math.min(z, zOf(el)); return z; }

  // Applies an op. `force` skips the version check (for a local edit that was
  // just built from the current state). Returns the ids that changed.
  apply(op, { force = false } = {}) {
    const changed = [];
    let canPatch = this._sorted !== null && !op.appState && (!this._visible || this._visible === this._sorted);
    /** @type {{ id: string, idx: number, el: any }[] | null} */
    let patched = canPatch ? [] : null;
    for (const el of op.elements ?? []) {
      const prev = this.byId.get(el.id);
      if (!force && !wins(el, prev)) continue;
      const cloned = clone(el);
      this.byId.set(el.id, cloned);
      changed.push(el.id);

      // Maintain O(1) containerId -> label cache when populated.
      if (this._labels && ((prev && isLabel(prev)) || isLabel(cloned))) {
        if (!cloned.isDeleted && isLabel(cloned) && (!prev || (isLabel(prev) && prev.containerId === cloned.containerId))) {
          const curLbl = this._labels.get(cloned.containerId);
          if (!curLbl || curLbl === prev) this._labels.set(cloned.containerId, cloned);
          else this._labels = null;
        } else {
          this._labels = null;
        }
      }

      if (canPatch) {
        if (
          prev && !prev.isDeleted && !cloned.isDeleted &&
          layerOf(prev) === layerOf(cloned) &&
          zOf(prev) === zOf(cloned) &&
          prev.containerId === cloned.containerId
        ) {
          if (!this._sortedPos) {
            const pos = new Map();
            const s = this._sorted;
            for (let i = 0; i < s.length; i++) pos.set(s[i].id, i);
            this._sortedPos = pos;
          }
          const idx = this._sortedPos.get(el.id);
          if (idx !== undefined) {
            patched.push({ id: el.id, idx, el: cloned });
          } else {
            canPatch = false;
          }
        } else {
          canPatch = false;
        }
      }
    }
    for (const [id, f] of Object.entries(op.files ?? {})) {
      if (this.files[id] || !f || (typeof f.dataURL !== "string" && typeof f.url !== "string" && !(f.bytes instanceof Uint8Array))) continue;
      this.files[id] = { ...f, id };
      changed.push("$file:" + id);
    }
    if (op.appState) {
      this.appState.herdr = { ...this.appState.herdr, ...op.appState };
      changed.push("$appState");
      canPatch = false;
    }
    if (changed.length) {
      this.rev++;
      if (canPatch && patched && (!this._visible || this._visible === this._sorted)) {
        for (let i = 0; i < patched.length; i++) {
          const p = patched[i];
          this._sorted[p.idx] = p.el;
        }
        if (this._visible === this._sorted) this._visibleRev = this.rev;
        if (this._edits.length + patched.length <= MAX_EDIT_LOG) {
          for (let i = 0; i < patched.length; i++) {
            const p = patched[i];
            this._edits.push({ rev: this.rev, id: p.id, idx: p.idx, el: p.el });
          }
        } else {
          this._structRev++;
          this._edits.length = 0;
        }
      } else {
        this._sorted = null;
        this._sortedPos = null;
        this._visible = null;
        this._visibleRev = -1;
        this._structRev++;
        this._edits.length = 0;
      }
    }
    return changed;
  }

  toScene() {
    // Paint order in the array too, so tools that ignore customData.z get it right.
    const live = this.live(), dead = [...this.byId.values()].filter(e => e.isDeleted);
    return { type: "excalidraw", version: 2, source: "herdr-draw", elements: [...live, ...dead], appState: this.appState, files: this.files };
  }
}
