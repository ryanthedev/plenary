# Integrations and design: what waits on the server or core

The browser does all it can with today's APIs. Each item below needs a server or `packages/core` change, and a separate
approval before anyone makes it.

| Item | Today | What it needs |
| --- | --- | --- |
| **`@ai` for people who aren't Workspace Admins, when only a bot token is set up** | `GET /api/v1/tokens` tells a non-admin about their own tokens only, so the page can't know. `@ai` is still offered to them when a webhook listens to `comment.added` (`aiAvailable`), or while a `bot:` peer is on the board. Admins are also offered it for any unrevoked service token that reaches the board, whatever its scopes (`web/core/collab/ai-signal.js`). | `aiAvailable` in `GET /api/v1/boards/:id/ai-runs` also counting usable `bot:` tokens (`server/core/public-api.js`, `runs.aiAvailable`). It is one yes or no, so no token detail leaks. |
| **Expired tokens** | `listApiTokens` (`server/adapters/support/registry/public.js`) doesn't select `expires_at`, and neither does the create answer carry it. The token lists therefore say that an expired token is still listed and can't be told apart, and an expired bot token still counts for `@ai`. Tokens made in the UI never expire; only a direct API call sets `expiresAt`. | `expiresAt` in both answers. Then the lists can mark expired tokens and the `@ai` check can leave them out. |
| **Italic text in designs** | `ALLOWED_TYPOGRAPHY_KEYS` (`packages/core/ui-ast.js`) has no italic key and the emitter writes none. The Design Inspector offers no italic control and never writes one. | A `typography.style` key in core, its validation, and the emitter's `font-style`. |
