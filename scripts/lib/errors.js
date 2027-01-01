// @ts-check
// The one error class of the agent tools (CLI, MCP server, client and rasterizer).

export class PlenaryError extends Error {
  /**
   * @param {string} message
   * @param {{ code?: string, status?: number, details?: unknown }} [opts]
   */
  constructor(message, { code = "plenary-error", status, details } = {}) {
    super(message);
    this.name = "PlenaryError";
    this.code = code;
    if (status !== undefined) this.status = status;
    if (details !== undefined) this.details = details;
  }
}
