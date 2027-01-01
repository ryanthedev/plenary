// @ts-check
// Is a bot set up for this board? Worked out from the service tokens a Workspace Admin may already list. Only
// yes or no leaves here: no token, name or count reaches the comments.

/** @typedef {import("../../ports/integrations.js").ApiTokenInfo} ApiTokenInfo */

/**
 * A service token that is not revoked and reaches the board. Its scopes don't matter: a token made with the default
 * `boards:read` is a configured bot too. The server's list doesn't say when a token expires
 * (docs/integrations-dependencies.md), so an expired one still counts.
 * @param {ApiTokenInfo} token @param {string} board
 */
export const answersOn = (token, board) => token.revokedAt == null && token.user.startsWith("bot:")
  && (token.boardScope == null || token.boardScope === board);

/**
 * The question, for whoever may ask it. Someone who isn't an Admin of the board's Workspace is never asked for: the server
 * would only tell them about their own tokens. Resolves to false when the answer is refused or out of reach.
 * @param {object} o
 * @param {string} o.board
 * @param {() => Promise<{ tenants: { id: string, isAdmin?: boolean }[], selected: string | null }>} o.loadWorkspaces
 * @param {(o: { tenant: string }) => Promise<ApiTokenInfo[]>} o.listTokens
 * @returns {() => Promise<boolean>}
 */
export function botSignal({ board, loadWorkspaces, listTokens }) {
  return async () => {
    try {
      const { tenants, selected } = await loadWorkspaces();
      if (!selected || tenants.find(t => t.id === selected)?.isAdmin !== true) return false;
      return (await listTokens({ tenant: selected })).some(token => answersOn(token, board));
    } catch { return false; }
  };
}
