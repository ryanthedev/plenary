// @ts-check
// Integrations port: a person's API tokens, a Workspace's service tokens, and its outgoing webhooks.
// Pure JSDoc contract: imports nothing at runtime (checked by test/web/architecture.test.js).
// Production adapter: web/adapters/integrations/http.js (Bearer-authenticated over fetch).
//
// Every call names its tenant. Calls reject with an IntegrationsErrorShape.
// `token` (createToken) and `secret` (createWebhook) are plaintext and come back once: never store or log them.

/**
 * @typedef {{ status: number, code: string, message: string, retryAfterSec?: number | null }} IntegrationsErrorShape
 * @typedef {{ id: string, name: string, user: string, tenant: string, boardScope: string | null, scopes: string[], createdAt: number, lastUsedAt: number | null, revokedAt: number | null }} ApiTokenInfo
 * @typedef {ApiTokenInfo & { token: string }} IssuedApiToken
 * @typedef {{ tenant: string, name: string, scopes: string[], boardScope?: string | null, botId?: string | null }} NewApiToken
 * @typedef {{ id: string, url: string, events: string[], active: boolean, createdAt: number }} WebhookInfo
 * @typedef {WebhookInfo & { secret: string }} IssuedWebhook
 * @typedef {{ ok: boolean, status: number | null, durationMs: number, attempts: number, error: string | null }} WebhookTestResult
 * @typedef {{ id: string, webhookId: string, event: string, status: number | null, ok: boolean, error: string | null, durationMs: number, createdAt: number }} WebhookDelivery
 *
 * @typedef {object} IntegrationsPort
 * @property {(o: { tenant: string, user?: string | null }) => Promise<ApiTokenInfo[]>} listTokens   without `user`, an admin gets every token of the tenant
 * @property {(o: NewApiToken) => Promise<IssuedApiToken>} createToken   `botId` (admins only) issues a service token for `bot:<botId>`
 * @property {(o: { tenant: string, id: string }) => Promise<void>} revokeToken
 * @property {(o: { tenant: string }) => Promise<WebhookInfo[]>} listWebhooks
 * @property {(o: { tenant: string, url: string, events: string[], active: boolean }) => Promise<IssuedWebhook>} createWebhook
 * @property {(o: { tenant: string, id: string, url?: string, events?: string[], active?: boolean }) => Promise<WebhookInfo>} updateWebhook
 * @property {(o: { tenant: string, id: string }) => Promise<void>} deleteWebhook
 * @property {(o: { tenant: string, id: string }) => Promise<WebhookTestResult>} testWebhook
 * @property {(o: { tenant: string, id: string, limit?: number }) => Promise<WebhookDelivery[]>} listDeliveries
 *
 * What the board page injects for User Settings: the port, who is signed in, and which Workspaces they can mint tokens in.
 * @typedef {{ tenants: Array<{ id: string, name: string }>, selected: string | null }} TokenWorkspaces
 * @typedef {{ api: IntegrationsPort, user: string, board?: string | null, loadWorkspaces: () => Promise<TokenWorkspaces> }} UserIntegrations
 */
export {};
