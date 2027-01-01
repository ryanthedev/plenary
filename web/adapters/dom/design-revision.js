// @ts-check
// Board tokens are replaced, never mutated, so an object's identity is its revision: chrome keys read a number instead of
// serializing the whole token set each time.
/** @type {WeakMap<object, number>} */
const revisions = new WeakMap();
let last = 0;

/** @param {unknown} tokens @returns {number} 0 when the board has no tokens */
export function tokenRevision(tokens) {
  if (!tokens || typeof tokens !== "object") return 0;
  let revision = revisions.get(tokens);
  if (revision === undefined) revisions.set(tokens, revision = ++last);
  return revision;
}
