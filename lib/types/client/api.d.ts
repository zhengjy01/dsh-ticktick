/**
 * Browser-side API client for the /api/dsh-ticktick route family. The only
 * data access path the settings panel uses — plain fetch, same origin.
 */
/** Public config view (mirrors the host contract). */
export interface TickTickConfigView {
    configured: boolean;
    authorized: boolean;
    region: string;
    clientIdMasked: string;
    redirectUri: string;
    scope: string;
    tokenUpdatedAt: string;
    configPath: string;
}
/** One list. */
export interface TickTickList {
    id: string;
    name: string;
}
/** One task (panel view). */
export interface TickTickPanelTask {
    id: string;
    projectId: string;
    projectName: string;
    title: string;
    dueDate?: string;
    priority?: number;
    isCompleted: boolean;
}
/** Error carrying the route's JSON error message. */
export declare class TickTickApiError extends Error {
    constructor(message: string);
}
/** The ticktick panel API. */
export declare class TickTickApi {
    getConfig(): Promise<TickTickConfigView>;
    setConfig(patch: Record<string, unknown>): Promise<TickTickConfigView>;
    oauthStart(): Promise<{
        authorizeUrl: string;
        redirectUri: string;
        region: string;
    }>;
    oauthFinish(code: string, redirectUrl: string): Promise<{
        ok: boolean;
        message: string;
        view: TickTickConfigView;
    }>;
    oauthRefresh(): Promise<{
        ok: boolean;
        message: string;
        view: TickTickConfigView;
    }>;
    lists(): Promise<{
        ok: boolean;
        lists?: TickTickList[];
        archivedLists?: TickTickList[];
        error?: string;
    }>;
    tasks(projectId: string, completed: boolean): Promise<{
        ok: boolean;
        tasks?: TickTickPanelTask[];
        error?: string;
    }>;
    addTask(input: Record<string, unknown>): Promise<{
        ok: boolean;
        message?: string;
        error?: string;
    }>;
    completeTask(taskId: string, projectId: string): Promise<{
        ok: boolean;
        message?: string;
        error?: string;
    }>;
}
