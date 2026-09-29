/**
 * dsh-ticktick — TickTick / Dida365 Open API client (/open/v1).
 *
 * Covers the documented surface used by this plugin:
 *   GET    /project                          list lists
 *   GET    /project/{id}/data                aggregate (incomplete tasks)
 *   GET    /project/{id}/task/completed      completed tasks
 *   GET    /project/{id}/task/{taskId}       one task
 *   POST   /task                             create task
 *   POST   /task/{taskId}                    update task
 *   POST   /project/{id}/task/{taskId}/complete
 *   DELETE /project/{id}/task/{taskId}
 *
 * All calls carry `Authorization: Bearer <access_token>`; a 401 triggers
 * exactly one automatic refresh (refresh_token) and a retry, then fails
 * with TickTickApiError so tools can tell the agent to re-authorize.
 */
import type { TickTickStore } from './store.ts';
/** API error carrying the HTTP status and server message. */
export declare class TickTickApiError extends Error {
    status: number;
    /** True when the call failed because auth is missing/expired. */
    authRequired: boolean;
    constructor(status: number, message: string, authRequired?: boolean);
}
/** One TickTick project (清单). */
export interface TickTickProject {
    id: string;
    name: string;
    color?: string;
    closed?: boolean;
    kind?: string;
    permission?: string;
}
/**
 * The Inbox (收集箱). TickTick's Open API omits the Inbox from `GET /project`
 * (verified on Dida365: the project list never contains it), so every list
 * surface derived from `getProjects()` structurally misses it. The Inbox
 * stays addressable on every project-scoped endpoint through the canonical id
 * `inbox` (real inbox ids are account-specific, e.g. `inbox1023746239`, but
 * the API accepts the `inbox` alias for reads and writes alike — verified:
 * `/project/inbox/data`, `/project/inbox/task/completed`).
 */
export declare const INBOX_PROJECT: Readonly<{
    id: string;
    name: string;
}>;
/** One TickTick task. */
export interface TickTickTask {
    id: string;
    projectId: string;
    title: string;
    content?: string;
    isAllDay?: boolean;
    startDate?: string;
    dueDate?: string;
    timeZone?: string;
    priority?: number;
    status?: number;
    tags?: string[];
    completedTime?: string;
    sortOrder?: number;
    repeatFlag?: string;
    [key: string]: unknown;
}
/** Payload accepted by POST /task and POST /task/{taskId}. */
export interface TickTickTaskPayload {
    title?: string;
    projectId?: string;
    content?: string;
    isAllDay?: boolean;
    startDate?: string;
    dueDate?: string;
    timeZone?: string;
    priority?: number;
    tags?: string[];
    [key: string]: unknown;
}
/** Minimal fetch-compatible response contract used by tests. */
export interface FetchLikeResponse {
    ok: boolean;
    status: number;
    text(): Promise<string>;
}
/** Minimal fetch-compatible global (Node 22+ global fetch already matches). */
export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<FetchLikeResponse>;
/**
 * Thin API client bound to one credential store. Stateless besides the
 * store; every call reads the freshest tokens before sending.
 */
export declare class TickTickApi {
    private readonly store;
    private readonly fetchImpl;
    constructor(store: TickTickStore, fetchImpl?: FetchLike);
    /** Base URL for the stored region. */
    private baseUrl;
    /**
     * One authenticated request with a single 401-driven refresh-and-retry.
     * @param method - HTTP method.
     * @param path - API path below /open/v1 (e.g. '/project').
     * @param body - optional JSON body.
     * @param allowRetry - set false for the retry attempt itself.
     */
    private request;
    /** List all projects (清单). */
    getProjects(): Promise<TickTickProject[]>;
    /** Aggregate data of one project (contains its incomplete tasks). */
    getProjectData(projectId: string): Promise<{
        tasks?: TickTickTask[];
        [key: string]: unknown;
    }>;
    /** Completed tasks of one project (never throws on odd shapes). */
    getCompletedTasks(projectId: string): Promise<TickTickTask[]>;
    /** One task. */
    getTask(projectId: string, taskId: string): Promise<TickTickTask>;
    /** Create a task (POST /task). 写入前的最后一道净化/护栏。 */
    createTask(payload: TickTickTaskPayload): Promise<TickTickTask>;
    /** Update a task (POST /task/{taskId}); the payload must carry id + projectId. */
    updateTask(payload: TickTickTaskPayload & {
        id: string;
    }): Promise<TickTickTask>;
    /** Complete a task. */
    completeTask(projectId: string, taskId: string): Promise<void>;
    /** Delete a task. */
    deleteTask(projectId: string, taskId: string): Promise<void>;
}
/**
 * Normalize a task-list response into an array. The TickTick open API
 * returns a bare array, an object wrapping a `tasks`/`data` array, or an
 * empty body (HTTP 200 with 0 bytes, observed on /task/completed for lists
 * without completed tasks) — never assume a single shape.
 */
export declare function normalizeTaskList(data: unknown): TickTickTask[];
