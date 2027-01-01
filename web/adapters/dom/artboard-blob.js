// @ts-check
import { assertValidUiAst, canonicalJson } from "../../../packages/core/ui-ast.js";

const prefix = "PLAST1\0";

/** @param {Uint8Array} bytes */
export async function astHash(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}

/**
 * The bytes `encodeAstBlob` in scripts/plenary-client.js makes: one design has one hash, whoever wrote it.
 * @param {import("../../../packages/core/ui-ast.js").UiAstDocument} ast
 */
export function encodeAst(ast) {
  assertValidUiAst(ast);
  // canonicalJson has no spelling for a property set to undefined (an edit that clears a value leaves one).
  return new TextEncoder().encode(prefix + canonicalJson(JSON.parse(JSON.stringify(ast))));
}

/** @param {string} hash @param {Uint8Array} bytes */
export async function decodeAst(hash, bytes) {
  if (await astHash(bytes) !== hash) throw new Error("AST hash mismatch");
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  if (!text.startsWith(prefix)) throw new Error("Invalid AST prefix");
  const ast = JSON.parse(text.slice(prefix.length));
  assertValidUiAst(ast);
  return ast;
}
