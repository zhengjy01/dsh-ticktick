/**
 * dsh-ticktick — credential/token store.
 *
 * Persists the TickTick / Dida365 OAuth app credentials and tokens to
 * ~/.dsh/dsh-ticktick.json (mode 0600). The file can hold a client_id /
 * client_secret pair plus the OAuth access/refresh tokens. Reads are lazy
 * and cached; the public view() never exposes secrets. The config path can
 * be overridden with DSH_TICKTICK_CONFIG (used by the smoke tests).
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'

/** Default machine-wide config location (mode 0600). */
export const DEFAULT_CONFIG_FILE = path.join(homedir(), '.dsh', 'dsh-ticktick.json')

/** Test override for the config location. */
export function configPath(): string {
  const override = process.env.DSH_TICKTICK_CONFIG
  return override !== undefined && override !== '' ? override : DEFAULT_CONFIG_FILE
}

/** TickTick regions: Dida365 (CN) and TickTick (international). */
export type TickTickRegion = 'cn' | 'intl'

export const REGION_LABEL: Record<TickTickRegion, string> = {
  cn: 'Dida365（滴答清单，国内）',
  intl: 'TickTick（国际版）',
}

/** Persisted credential shape. Secrets never leave this module. */
export interface TickTickCredentials {
  region: TickTickRegion
  clientId: string
  clientSecret: string
  /** Exact redirect URI registered in the developer console. */
  redirectUri: string
  accessToken: string
  refreshToken: string
  scope: string
  /** ISO timestamp of the last successful token exchange/refresh. */
  tokenUpdatedAt: string
}

/** Public, secret-free status view. */
export interface TickTickConfigView {
  configured: boolean
  authorized: boolean
  region: TickTickRegion
  clientIdMasked: string
  redirectUri: string
  scope: string
  tokenUpdatedAt: string
  configPath: string
}

/** Mask a credential for display, keeping only the head and tail. */
export function mask(value: string): string {
  if (!value) return ''
  if (value.length <= 8) return value.slice(0, 2) + '****'
  return value.slice(0, 4) + '****' + value.slice(-4)
}

/** Default redirect URI for the loopback OAuth callback. */
export const DEFAULT_REDIRECT_URI = 'http://127.0.0.1:3080/api/dsh-ticktick/oauth/callback'

/** Empty credentials record. */
function empty(): TickTickCredentials {
  return {
    region: 'cn',
    clientId: '',
    clientSecret: '',
    redirectUri: DEFAULT_REDIRECT_URI,
    accessToken: '',
    refreshToken: '',
    scope: '',
    tokenUpdatedAt: '',
  }
}

/** Parse an unknown JSON record into credentials (tolerates missing keys). */
function parse(raw: unknown): TickTickCredentials {
  const record = typeof raw === 'object' && raw !== null ? raw as Record<string, unknown> : {}
  const region = record.region === 'intl' ? 'intl' : 'cn'
  const str = (value: unknown): string => (typeof value === 'string' ? value : '')
  return {
    region,
    clientId: str(record.clientId),
    clientSecret: str(record.clientSecret),
    redirectUri: str(record.redirectUri) || DEFAULT_REDIRECT_URI,
    accessToken: str(record.accessToken),
    refreshToken: str(record.refreshToken),
    scope: str(record.scope),
    tokenUpdatedAt: str(record.tokenUpdatedAt),
  }
}

/**
 * Small credential store backed by ~/.dsh/dsh-ticktick.json.
 * Reads are lazy and cached; writes use mode 0600 so OAuth tokens never
 * leak to other local users.
 */
export class TickTickStore {
  config: TickTickCredentials | null = null

  async load(): Promise<TickTickCredentials> {
    if (this.config !== null) return this.config
    try {
      const raw = await readFile(configPath(), 'utf8')
      this.config = parse(JSON.parse(raw))
    } catch {
      // Missing or unreadable config file: treat as unconfigured.
      this.config = empty()
    }
    return this.config
  }

  async save(next: TickTickCredentials): Promise<void> {
    this.config = next
    await mkdir(path.dirname(configPath()), { recursive: true })
    await writeFile(configPath(), JSON.stringify(next, null, 2), { mode: 0o600 })
  }

  /** Public, secret-free view. */
  async view(): Promise<TickTickConfigView> {
    const cfg = await this.load()
    return {
      configured: cfg.clientId.trim() !== '' && cfg.clientSecret.trim() !== '',
      authorized: cfg.accessToken.trim() !== '',
      region: cfg.region,
      clientIdMasked: cfg.clientId.trim() !== '' ? mask(cfg.clientId) : '',
      redirectUri: cfg.redirectUri,
      scope: cfg.scope,
      tokenUpdatedAt: cfg.tokenUpdatedAt,
      configPath: configPath(),
    }
  }

  /** Apply a config patch: strings replace, reset clears, undefined keeps. */
  async patch(args: Record<string, unknown> | undefined): Promise<TickTickConfigView> {
    const cfg = await this.load()
    const next: TickTickCredentials = { ...cfg }
    if (args !== undefined && args.reset === true) {
      const region = cfg.region
      Object.assign(next, empty(), { region })
    }
    if (args !== undefined && typeof args.region === 'string') {
      next.region = args.region === 'intl' ? 'intl' : 'cn'
    }
    if (args !== undefined && typeof args.clientId === 'string') next.clientId = args.clientId.trim()
    if (args !== undefined && typeof args.clientSecret === 'string') next.clientSecret = args.clientSecret.trim()
    if (args !== undefined && typeof args.redirectUri === 'string') next.redirectUri = args.redirectUri.trim()
    // Re-saving tokens keeps them in place while the app credentials change.
    await this.save(next)
    return this.view()
  }
}
