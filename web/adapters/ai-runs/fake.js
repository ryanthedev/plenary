// @ts-check
// An AiRunsPort with no server (web/ports/ai-runs.js), for the dev pages and tests. The in-browser rooms run no AI, so
// it says there is none unless the page asks for another state.
/** @typedef {"off" | "on" | "forbidden"} AiState */
/** @type {readonly AiState[]} */
export const AI_STATES = Object.freeze(["off", "on", "forbidden"]);

/**
 * @param {{ state?: string | null, runs?: import("../../ports/ai-runs.js").AiRun[], now?: () => number }} [o]
 *   state: "on": an AI answers comments. "forbidden": the server refuses this person. Anything else: no AI.
 * @returns {import("../../ports/ai-runs.js").AiRunsPort}
 */
export function fakeAiRuns({ state = "off", runs = [], now = () => Date.now() } = {}) {
  const rows = runs.map(run => ({ ...run }));
  const refused = { error: "forbidden" };
  return {
    async list() { return state === "forbidden" ? refused : { runs: rows.map(run => ({ ...run })), aiAvailable: state === "on" }; },
    async revert(_board, id) {
      if (state === "forbidden") return refused;
      const run = rows.find(r => r.id === id);
      if (!run) return { error: "not found" };
      run.revertedAt ??= now();
      return { revertedAt: run.revertedAt };
    },
  };
}
