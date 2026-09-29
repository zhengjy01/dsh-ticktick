/**
 * dsh-ticktick — task payload builders: date normalization, priority
 * mapping, and project-name resolution. Pure helpers shared by the tools
 * and the HTTP routes.
 */
import type { TickTickTask, TickTickTaskPayload } from './api.ts';
/** Priority aliases accepted from the agent (TickTick numeric scale 0-5). */
export declare const PRIORITY_MAP: Record<string, number>;
/** Map an input priority (number 0-5 or alias string) to a TickTick number. */
export declare function normalizePriority(value: unknown): number | undefined;
/**
 * Normalize a due/start date into TickTick's `yyyy-MM-dd'T'HH:mm:ssZ` shape.
 * Accepts full ISO 8601 (with or without offset; no offset means local),
 * or a bare `YYYY-MM-DD` (interpreted as an all-day date at local
 * midnight). Returns '' when unparseable.
 */
export declare function normalizeDate(value: string | undefined): string;
/** Format a Date into `yyyy-MM-dd'T'HH:mm:ss±HHMM` (TickTick style). */
export declare function formatTickTick(date: Date): string;
/** Local IANA time zone of the host (used as the task default). */
export declare function localTimeZone(): string;
/**
 * Build the POST /task payload from loose agent input.
 * @param input - accepted keys: title, content, projectId, projectName,
 * dueDate, startDate, isAllDay, priority, tags, timeZone.
 * @param projects - current project list (for projectName resolution).
 * @returns the payload plus any resolution error message.
 */
export declare function buildTaskPayload(input: Record<string, unknown>, projects: {
    id: string;
    name: string;
}[], allowedTags?: readonly string[]): {
    payload: TickTickTaskPayload;
    error?: string;
    warnings?: string[];
};
/** Flatten an aggregate response's task list (may be missing entirely). */
export declare function tasksFromAggregate(data: {
    tasks?: TickTickTask[];
}): TickTickTask[];
