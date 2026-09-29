/**
 * dsh-ticktick — TickTick / Dida365 (滴答清单) sync for DeepSeek Harness.
 * Host half.
 *
 * Mounts the ticktick tools (status / config / oauth_start / oauth_finish /
 * lists / tasks / add / update / complete / delete / sync), the
 * /api/dsh-ticktick route family the settings panel talks to, and a
 * system-prompt announcement. App credentials and OAuth tokens live in
 * ~/.dsh/dsh-ticktick.json (mode 0600). Everything rides official NPM SDK
 * packages — no dsh source changes.
 *
 * Auth is the official OAuth 2.0 authorization-code flow against the
 * TickTick / Dida365 open platform (/open/v1). Region defaults to cn
 * (Dida365); intl switches to ticktick.com. See src/oauth.ts.
 */
import type { Context } from '@deepseek-ai/cordis';
import { defineTool } from '@deepseek-ai/dsh-tools';
/** Stable cordis plugin name. */
export declare const name = "ticktick";
/** Services required before the ticktick surfaces can mount. */
export declare const inject: string[];
/** Model-facing announcement: plugin presence, capabilities, and limits. */
export declare const TICKTICK_GUIDANCE: string;
/** Plugin config, read from the composition row. */
export interface Config {
    /** When true (default), a system-prompt section announces the plugin. */
    announceToAgent?: boolean;
    /** Master switch for the plugin (routes, tools, prompt section). */
    enabled?: boolean;
}
/**
 * Mount the ticktick tools, routes, and announcement.
 * @param ctx - host plugin context carrying tools/systemPrompt/webServer.
 * @param config - plugin config from the composition row.
 */
export declare function apply(ctx: Context, config?: Config): void;
/** Re-exports for host consumers and the smoke tests. */
export { TickTickStore, mask, configPath, type TickTickConfigView, type TickTickCredentials } from './store.ts';
export { TickTickApi, TickTickApiError, INBOX_PROJECT, type TickTickProject, type TickTickTask } from './api.ts';
export { OAuthFlow, ticktickStatusTool, ticktickListsTool, ticktickTasksTool, ticktickAddTool, ticktickSyncTool, type ToolContext } from './tools.ts';
export { exchangeCode, refreshTokens, newOAuthState, buildAuthorizeUrl, ENDPOINTS, OAUTH_SCOPE } from './oauth.ts';
export { buildTaskPayload, normalizeDate, normalizePriority, localTimeZone } from './tasks.ts';
export { ALLOWED_TAGS, escapeHashes, guardTags, hasTightHash, sanitizeTask, type SanitizedTask, type TagGuardResult, } from './sanitize.ts';
export { makeRoutes, TICKTICK_API } from './routes.ts';
export { defineTool };
