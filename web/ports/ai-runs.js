// @ts-check
// Browser journal. Only the server holds and applies inverse operations.
// Both calls resolve to a result or a displayable error.
/**
 * @typedef {{ id: string, revertedAt: number | null }} AiRun
 * @typedef {object} AiRunsPort
 * @property {(board: string) => Promise<{ runs: AiRun[], aiAvailable: boolean } | { error: string }>} list
 * @property {(board: string, runId: string) => Promise<{ revertedAt: number } | { error: string }>} revert
 */
export {};
