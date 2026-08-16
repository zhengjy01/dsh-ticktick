/**
 * dsh-ticktick — credential/token store.
 *
 * Persists the TickTick / Dida365 OAuth app credentials and tokens to
 * ~/.dsh/dsh-ticktick.json (mode 0600). The file can hold a client_id /
 * client_secret pair plus the OAuth access/refresh tokens. Reads are lazy
 * and cached; the public view() never exposes secrets. The config path can
 * be overridden with DSH_TICKTICK_CONFIG (used by the smoke tests).
 */
/** Default machine-wide config location (mode 0600). */
export declare const DEFAULT_CONFIG_FILE: string;
/** Test override for the config location. */
export declare function configPath(): string;
/** TickTick regions: Dida365 (CN) and TickTick (international). */
export type TickTickRegion = 'cn' | 'intl';
export declare const REGION_LABEL: Record<TickTickRegion, string>;
/** Persisted credential shape. Secrets never leave this module. */
export interface TickTickCredentials {
    region: TickTickRegion;
    clientId: string;
    clientSecret: string;
    /** Exact redirect URI registered in the developer console. */
    redirectUri: string;
    accessToken: string;
    refreshToken: string;
    scope: string;
    /** ISO timestamp of the last successful token exchange/refresh. */
    tokenUpdatedAt: string;
}
/** Public, secret-free status view. */
export interface TickTickConfigView {
    configured: boolean;
    authorized: boolean;
    region: TickTickRegion;
    clientIdMasked: string;
    redirectUri: string;
    scope: string;
    tokenUpdatedAt: string;
    configPath: string;
}
/** Mask a credential for display, keeping only the head and tail. */
export declare function mask(value: string): string;
/** Default redirect URI for the loopback OAuth callback. */
export declare const DEFAULT_REDIRECT_URI = "http://127.0.0.1:3080/api/dsh-ticktick/oauth/callback";
/**
 * Small credential store backed by ~/.dsh/dsh-ticktick.json.
 * Reads are lazy and cached; writes use mode 0600 so OAuth tokens never
 * leak to other local users.
 */
export declare class TickTickStore {
    config: TickTickCredentials | null;
    load(): Promise<TickTickCredentials>;
    save(next: TickTickCredentials): Promise<void>;
    /** Public, secret-free view. */
    view(): Promise<TickTickConfigView>;
    /** Apply a config patch: strings replace, reset clears, undefined keeps. */
    patch(args: Record<string, unknown> | undefined): Promise<TickTickConfigView>;
}
