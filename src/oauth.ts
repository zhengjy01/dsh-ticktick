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

import { randomBytes } from 'node:crypto'
import type { TickTickCredentials, TickTickRegion, TickTickStore } from './store.ts'

/** Per-region endpoint tables. */
export interface TickTickEndpoints {
  authorize: string
  token: string
  api: string
}

export const ENDPOINTS: Record<TickTickRegion, TickTickEndpoints> = {
  cn: {
    authorize: 'https://dida365.com/oauth/authorize',
    token: 'https://dida365.com/oauth/token',
    api: 'https://api.dida365.com/open/v1',
  },
  intl: {
    authorize: 'https://ticktick.com/oauth/authorize',
    token: 'https://ticktick.com/oauth/token',
    api: 'https://api.ticktick.com/open/v1',
  },
}

/** Scopes requested at authorization time. */
export const OAUTH_SCOPE = 'tasks:read tasks:write'

/** Request timeout for OAuth endpoints. */
const REQUEST_TIMEOUT_MS = 20000

/** One token-exchange outcome. */
export interface TokenResult {
  ok: boolean
  message: string
  accessToken: string
  refreshToken: string
  scope: string
}

/** OAuth transport error (HTTP-level). */
export class OAuthError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.name = 'OAuthError'
    this.status = status
  }
}

/** Parse the token endpoint response; throws OAuthError on failure. */
function parseTokenResponse(res: Response, body: string): { accessToken: string; refreshToken: string; scope: string } {
  let parsed: unknown = null
  try {
    parsed = JSON.parse(body)
  } catch {
    parsed = null
  }
  const record = typeof parsed === 'object' && parsed !== null ? parsed as Record<string, unknown> : {}
  const accessToken = typeof record.access_token === 'string' ? record.access_token : ''
  if (!res.ok || accessToken === '') {
    const detail = typeof record.error_description === 'string'
      ? record.error_description
      : (typeof record.error === 'string' ? record.error : body.slice(0, 300))
    throw new OAuthError(res.status, '滴答清单令牌端点返回错误: ' + detail)
  }
  const refreshToken = typeof record.refresh_token === 'string' ? record.refresh_token : ''
  const scope = typeof record.scope === 'string' ? record.scope : ''
  return { accessToken, refreshToken, scope }
}

/** Build the authorization URL for a fresh authorize start. */
export async function buildAuthorizeUrl(store: TickTickStore, state: string): Promise<string> {
  const cfg = await store.load()
  const endpoints = ENDPOINTS[cfg.region]
  const url = new URL(endpoints.authorize)
  url.searchParams.set('client_id', cfg.clientId)
  url.searchParams.set('scope', OAUTH_SCOPE)
  url.searchParams.set('state', state)
  url.searchParams.set('redirect_uri', cfg.redirectUri || DEFAULT_CALLBACK_PLACEHOLDER)
  url.searchParams.set('response_type', 'code')
  return url.toString()
}

/** Placeholder used when no redirect URI is configured yet. */
const DEFAULT_CALLBACK_PLACEHOLDER = 'http://127.0.0.1:3080/api/dsh-ticktick/oauth/callback'

/** Random opaque OAuth state (16 bytes hex). */
export function newOAuthState(): string {
  return randomBytes(16).toString('hex')
}

/** POST a form body to the token endpoint. */
async function postForm(url: string, form: Record<string, string>): Promise<Response> {
  const body = new URLSearchParams(form).toString()
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
}

/**
 * Exchange an authorization code for tokens and persist them.
 * @param store - the credential store (clientId/clientSecret must be set).
 * @param code - the authorization code from the callback / manual paste.
 * @returns the exchange outcome.
 */
export async function exchangeCode(store: TickTickStore, code: string): Promise<TokenResult> {
  const cfg = await store.load()
  if (cfg.clientId.trim() === '' || cfg.clientSecret.trim() === '') {
    return { ok: false, message: '尚未配置 client_id / client_secret，无法换取令牌', accessToken: '', refreshToken: '', scope: '' }
  }
  const endpoints = ENDPOINTS[cfg.region]
  try {
    const res = await postForm(endpoints.token, {
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      code,
      grant_type: 'authorization_code',
      redirect_uri: cfg.redirectUri || DEFAULT_CALLBACK_PLACEHOLDER,
      scope: OAUTH_SCOPE,
    })
    const body = await res.text()
    const { accessToken, refreshToken, scope } = parseTokenResponse(res, body)
    await store.save({ ...cfg, accessToken, refreshToken, scope, tokenUpdatedAt: new Date().toISOString() })
    return { ok: true, message: '授权成功，令牌已保存', accessToken, refreshToken, scope }
  } catch (err) {
    if (err instanceof OAuthError) return { ok: false, message: err.message, accessToken: '', refreshToken: '', scope: '' }
    return { ok: false, message: '令牌交换请求失败: ' + String(err instanceof Error ? err.message : err), accessToken: '', refreshToken: '', scope: '' }
  }
}

/**
 * Refresh the access token with the stored refresh token and persist.
 * @param store - the credential store (must hold a refresh token).
 * @returns the refresh outcome.
 */
export async function refreshTokens(store: TickTickStore): Promise<TokenResult> {
  const cfg = await store.load()
  if (cfg.refreshToken.trim() === '') {
    return { ok: false, message: '没有可用的 refresh_token，请重新授权', accessToken: '', refreshToken: '', scope: '' }
  }
  const endpoints = ENDPOINTS[cfg.region]
  try {
    const res = await postForm(endpoints.token, {
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      refresh_token: cfg.refreshToken,
      grant_type: 'refresh_token',
      scope: cfg.scope || OAUTH_SCOPE,
    })
    const body = await res.text()
    const { accessToken, refreshToken, scope } = parseTokenResponse(res, body)
    await store.save({ ...cfg, accessToken, refreshToken: refreshToken || cfg.refreshToken, scope, tokenUpdatedAt: new Date().toISOString() })
    return { ok: true, message: '令牌已刷新', accessToken, refreshToken: refreshToken || cfg.refreshToken, scope }
  } catch (err) {
    if (err instanceof OAuthError) return { ok: false, message: err.message, accessToken: '', refreshToken: '', scope: '' }
    return { ok: false, message: '令牌刷新请求失败: ' + String(err instanceof Error ? err.message : err), accessToken: '', refreshToken: '', scope: '' }
  }
}

/** Force-load credentials so `cfg` is fresh (exported for route handlers). */
export async function loadedCredentials(store: TickTickStore): Promise<TickTickCredentials> {
  return store.load()
}
