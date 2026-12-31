// @ts-check
// A footer is a reference anyone can write. It never changes attribution or grants access.
/** @param {{by?: string, text?: string}} comment */
export function parseChangelog({ by = "", text = "" }) {
  const footer = /(?:^|\r?\n)\[ai-run:([a-z0-9-]{1,64})\]$/.exec(text);
  return {
    changelog: Boolean(footer) || by.startsWith("bot:"),
    runId: footer?.[1] ?? null,
    text: footer ? text.slice(0, footer.index) : text,
  };
}
