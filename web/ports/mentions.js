// @ts-check
// Mentions port: what the comment fields and the notification bell ask the server (PROTOCOL.md § Mentions and
// notifications). Imports nothing. Adapter: web/adapters/mentions/http.js. The server decides who is offered and who
// is told; this port only reads its answers. No call throws: each resolves `{ error }` instead
// (auth | forbidden | notfound | invalid | network | unavailable).
//
//   people(board, q)   → { people: [{ user, name }] }     who the @ picker offers on this board for the typed text
//                        (at most 8; empty for a guest or a share-link visitor: they are shown no names)
//   list()             → { notifications: [{ board, boardTitle, thread, comment, by, name, at, read }], unread }
//                        the caller's own mentions, newest first, on boards they can still open
//   markRead(o)        → { ok: true }    o = { items: [{ board, comment }] } or { all: true }; idempotent

/**
 * @typedef {{ user: string, name: string }} MentionPerson
 * @typedef {{ board: string, boardTitle: string, thread: string, comment: string, by: string, name: string, at: number, read: boolean }} MentionNotification
 * @typedef {{ error: string }} MentionError
 * @typedef {object} MentionsPort
 * @property {(board: string, q?: string | null) => Promise<{ people: MentionPerson[] } | MentionError>} people
 * @property {() => Promise<{ notifications: MentionNotification[], unread: number } | MentionError>} list
 * @property {(o: { items?: { board: string, comment: string }[], all?: boolean }) => Promise<{ ok: true } | MentionError>} markRead
 */
export {};
