/**
 * dsh-ticktick — loopback HTTP routes for the web settings panel.
 *
 * Route family: /api/dsh-ticktick/*. All routes are loopback-only
 * (127.0.0.1/localhost, same-origin) except the OAuth callback, which must
 * accept the browser landing from dida365.com / ticktick.com — it still
 * requires a loopback client and verifies the OAuth `state`.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { TickTickStore } from './store.ts';
import type { TickTickApi } from './api.ts';
import type { OAuthFlow } from './tools.ts';
/** Route paths. */
export declare const TICKTICK_API: {
    readonly config: "/api/dsh-ticktick/config";
    readonly oauthStart: "/api/dsh-ticktick/oauth/start";
    readonly oauthCallback: "/api/dsh-ticktick/oauth/callback";
    readonly oauthFinish: "/api/dsh-ticktick/oauth/finish";
    readonly oauthRefresh: "/api/dsh-ticktick/oauth/refresh";
    readonly lists: "/api/dsh-ticktick/lists";
    readonly tasks: "/api/dsh-ticktick/tasks";
    readonly tasksComplete: "/api/dsh-ticktick/tasks/complete";
};
/** Route handler context. */
export interface RouteContext {
    store: TickTickStore;
    api: TickTickApi;
    flow: OAuthFlow;
}
/**
 * Build every /api/dsh-ticktick route (exact paths).
 * @param deps - store, api client, and OAuth flow.
 * @returns the route list.
 */
export declare function makeRoutes(deps: RouteContext): ({
    kind: "exact";
    path: "/api/dsh-ticktick/config";
    handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
} | {
    kind: "exact";
    path: "/api/dsh-ticktick/oauth/start";
    handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
} | {
    kind: "exact";
    path: "/api/dsh-ticktick/oauth/callback";
    handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
} | {
    kind: "exact";
    path: "/api/dsh-ticktick/oauth/finish";
    handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
} | {
    kind: "exact";
    path: "/api/dsh-ticktick/oauth/refresh";
    handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
} | {
    kind: "exact";
    path: "/api/dsh-ticktick/lists";
    handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
} | {
    kind: "exact";
    path: "/api/dsh-ticktick/tasks";
    handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
} | {
    kind: "exact";
    path: "/api/dsh-ticktick/tasks/complete";
    handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
})[];
