/**
 * dsh-ticktick — OAuth 2.0 (authorization-code flow) against the official
 * TickTick / Dida365 open platform.
 *
 *   authorize: https://dida365.com/oauth/authorize   (CN)
 *              https://ticktick.com/oauth/authorize   (intl)
 *   token:     https://dida365.com/oauth/token
 *              https://ticktick.com/oauth/token
 *   api:       https://api.dida365.com/open/v1
 *              https://api.ticktick.com/open/v1
 *
 * The flow: user creates an app in the developer console
 * (https://developer.dida365.com/docs#/openapi), registers the loopback
 * redirect URI (default http://127.0.0.1:3080/api/dsh-ticktick/oauth/callback),
 * then either lets the browser land on the plugin's own callback route or
 * pastes the authorization code manually. Tokens are exchanged with the
 * token endpoint and stored by the TickTickStore.
 */
import type { TickTickCredentials, TickTickRegion, TickTickStore } from './store.ts';
/** Per-region endpoint tables. */
export interface TickTickEndpoints {
    authorize: string;
    token: string;
    api: string;
}
export declare const ENDPOINTS: Record<TickTickRegion, TickTickEndpoints>;
/** Scopes requested at authorization time. */
export declare const OAUTH_SCOPE = "tasks:read tasks:write";
/** One token-exchange outcome. */
export interface TokenResult {
    ok: boolean;
    message: string;
    accessToken: string;
    refreshToken: string;
    scope: string;
}
/** OAuth transport error (HTTP-level). */
export declare class OAuthError extends Error {
    status: number;
    constructor(status: number, message: string);
}
/** Build the authorization URL for a fresh authorize start. */
export declare function buildAuthorizeUrl(store: TickTickStore, state: string): Promise<string>;
/** Random opaque OAuth state (16 bytes hex). */
export declare function newOAuthState(): string;
/**
 * Exchange an authorization code for tokens and persist them.
 * @param store - the credential store (clientId/clientSecret must be set).
 * @param code - the authorization code from the callback / manual paste.
 * @returns the exchange outcome.
 */
export declare function exchangeCode(store: TickTickStore, code: string): Promise<TokenResult>;
/**
 * Refresh the access token with the stored refresh token and persist.
 * @param store - the credential store (must hold a refresh token).
 * @returns the refresh outcome.
 */
export declare function refreshTokens(store: TickTickStore): Promise<TokenResult>;
/** Force-load credentials so `cfg` is fresh (exported for route handlers). */
export declare function loadedCredentials(store: TickTickStore): Promise<TickTickCredentials>;
