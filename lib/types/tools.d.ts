/**
 * dsh-ticktick — model-facing tools.
 *
 * Mounted via ctx.tools.register. Covers the full sync surface: status,
 * config, OAuth start/finish, list/tasks pull, create/update/complete/
 * delete, and one-shot dedupe sync (pull summary or push-with-dedupe).
 * Every tool resolves to { ok, message, ... } and never throws for
 * API-level outcomes.
 */
import { defineTool } from '@deepseek-ai/dsh-tools';
import type { TickTickApi } from './api.ts';
import type { TickTickStore } from './store.ts';
import { localTimeZone, normalizePriority } from './tasks.ts';
/** OAuth flow state holder shared by tools and routes. */
export declare class OAuthFlow {
    private state;
    /** Begin a fresh authorization: returns the state + authorize URL. */
    begin(store: TickTickStore): Promise<{
        state: string;
        authorizeUrl: string;
    }>;
    /** Whether the returned state matches the pending flow (then clear it). */
    consume(state: string | null): boolean;
    /** Drop any pending flow. */
    clear(): void;
}
/** Shared tool dependencies. */
export interface ToolContext {
    store: TickTickStore;
    api: TickTickApi;
    flow: OAuthFlow;
}
/** Local JsonValue-compatible alias (matches the tools SDK contract). */
type JsonSafe = null | boolean | number | string | JsonSafe[] | {
    [key: string]: JsonSafe;
};
/** One created/updated task reference (JsonValue-safe). */
export interface TaskRef extends Record<string, JsonSafe> {
    id: string;
    title: string;
    projectId: string;
}
/** One failed item (JsonValue-safe). */
export interface TaskFail extends Record<string, JsonSafe> {
    title: string;
    error: string;
}
/** One pulled task (JsonValue-safe; null for missing optional fields). */
export interface PulledTask extends Record<string, JsonSafe> {
    id: string;
    projectId: string;
    projectName: string;
    title: string;
    dueDate: string | null;
    priority: number | null;
    tags: string[] | null;
    status: number | null;
}
/** Tool: connection status. */
export declare function ticktickStatusTool(ctx: ToolContext): import("@deepseek-ai/dsh-tools").ToolDefinition;
/** Tool: configure app credentials. */
export declare function ticktickConfigTool(ctx: ToolContext): import("@deepseek-ai/dsh-tools").ToolDefinition;
/** Tool: start OAuth. */
export declare function ticktickOAuthStartTool(ctx: ToolContext): import("@deepseek-ai/dsh-tools").ToolDefinition;
/** Tool: finish OAuth with a pasted code or redirect URL. */
export declare function ticktickOAuthFinishTool(ctx: ToolContext): import("@deepseek-ai/dsh-tools").ToolDefinition;
/** Tool: list lists (projects). */
export declare function ticktickListsTool(ctx: ToolContext): import("@deepseek-ai/dsh-tools").ToolDefinition;
/** Tool: pull tasks. */
export declare function ticktickTasksTool(ctx: ToolContext): import("@deepseek-ai/dsh-tools").ToolDefinition;
/** Tool: create tasks. */
export declare function ticktickAddTool(ctx: ToolContext): import("@deepseek-ai/dsh-tools").ToolDefinition;
/** Tool: update a task. */
export declare function ticktickUpdateTool(ctx: ToolContext): import("@deepseek-ai/dsh-tools").ToolDefinition;
/** Tool: complete a task. */
export declare function ticktickCompleteTool(ctx: ToolContext): import("@deepseek-ai/dsh-tools").ToolDefinition;
/** Tool: delete a task. */
export declare function ticktickDeleteTool(ctx: ToolContext): import("@deepseek-ai/dsh-tools").ToolDefinition;
/** Tool: one-shot sync (pull summary or push with dedupe). */
export declare function ticktickSyncTool(ctx: ToolContext): import("@deepseek-ai/dsh-tools").ToolDefinition;
/** Build every tool bound to the shared context. */
export declare function buildTools(ctx: ToolContext): ReturnType<typeof defineTool>[];
/** Re-exported helpers used by the routes layer. */
export { localTimeZone, normalizePriority };
