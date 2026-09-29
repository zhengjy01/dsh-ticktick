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

import type { TickTickCredentials, TickTickStore } from './store.ts'
import { ENDPOINTS, refreshTokens } from './oauth.ts'
import { escapeHashes, guardTags } from './sanitize.ts'

/** Request timeout for API calls. */
const REQUEST_TIMEOUT_MS = 20000

/**
 * 写入前最后一道净化（create/update 共用）：
 *   1. title / content 里的任何井号 → 全角 ＃ + 一个空格（滴答会解析 `#词` 成标签）；
 *   2. tags 只保留允许的 `ai`，其余丢弃并记日志（绝不静默写入非 ai 标签）。
 * 上层 buildTaskPayload 已做一次并产出 warning；这里是防「绕过 builder」的兜底。
 */
function sanitizePayload<T extends TickTickTaskPayload>(payload: T): T {
  const next: TickTickTaskPayload = { ...payload }
  if (typeof next.title === 'string') next.title = escapeHashes(next.title).trim()
  if (typeof next.content === 'string') next.content = escapeHashes(next.content)
  if (Array.isArray(next.tags)) {
    const guarded = guardTags(next.tags)
    if (guarded.dropped.length > 0) {
      console.warn('[dsh-ticktick] 已丢弃非 ai 标签（写入护栏）：' + guarded.dropped.join('、'))
    }
    next.tags = guarded.tags ?? []
  }
  return next as T
}

/** API error carrying the HTTP status and server message. */
export class TickTickApiError extends Error {
  status: number
  /** True when the call failed because auth is missing/expired. */
  authRequired: boolean
  constructor(status: number, message: string, authRequired = false) {
    super(message)
    this.name = 'TickTickApiError'
    this.status = status
    this.authRequired = authRequired
  }
}

/** One TickTick project (清单). */
export interface TickTickProject {
  id: string
  name: string
  color?: string
  closed?: boolean
  kind?: string
  permission?: string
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
export const INBOX_PROJECT: Readonly<{ id: string; name: string }> = Object.freeze({
  id: 'inbox',
  name: '收集箱',
})

/** One TickTick task. */
export interface TickTickTask {
  id: string
  projectId: string
  title: string
  content?: string
  isAllDay?: boolean
  startDate?: string
  dueDate?: string
  timeZone?: string
  priority?: number
  status?: number
  tags?: string[]
  completedTime?: string
  sortOrder?: number
  repeatFlag?: string
  [key: string]: unknown
}

/** Payload accepted by POST /task and POST /task/{taskId}. */
export interface TickTickTaskPayload {
  title?: string
  projectId?: string
  content?: string
  isAllDay?: boolean
  startDate?: string
  dueDate?: string
  timeZone?: string
  priority?: number
  tags?: string[]
  [key: string]: unknown
}

/** Minimal fetch-compatible response contract used by tests. */
export interface FetchLikeResponse {
  ok: boolean
  status: number
  text(): Promise<string>
}

/** Minimal fetch-compatible global (Node 22+ global fetch already matches). */
export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<FetchLikeResponse>

/**
 * Thin API client bound to one credential store. Stateless besides the
 * store; every call reads the freshest tokens before sending.
 */
export class TickTickApi {
  constructor(
    private readonly store: TickTickStore,
    private readonly fetchImpl: FetchLike = fetch as unknown as FetchLike,
  ) {}

  /** Base URL for the stored region. */
  private async baseUrl(): Promise<string> {
    const cfg = await this.store.load()
    return ENDPOINTS[cfg.region].api
  }

  /**
   * One authenticated request with a single 401-driven refresh-and-retry.
   * @param method - HTTP method.
   * @param path - API path below /open/v1 (e.g. '/project').
   * @param body - optional JSON body.
   * @param allowRetry - set false for the retry attempt itself.
   */
  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
    allowRetry = true,
  ): Promise<T> {
    const cfg = await this.store.load()
    if (cfg.accessToken.trim() === '') {
      throw new TickTickApiError(401, '尚未授权滴答清单：请先完成 OAuth 授权（ticktick_oauth_start + ticktick_oauth_finish，或在设置面板点「授权」）', true)
    }
    const init: RequestInit = {
      method,
      headers: {
        'Authorization': 'Bearer ' + cfg.accessToken,
        'Content-Type': 'application/json',
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }
    if (body !== undefined) init.body = JSON.stringify(body)
    const base = await this.baseUrl()
    let res: FetchLikeResponse
    try {
      res = await this.fetchImpl(base + path, init)
    } catch (err) {
      throw new TickTickApiError(0, '网络请求失败: ' + String(err instanceof Error ? err.message : err))
    }
    if (res.status === 401 && allowRetry) {
      const refreshed = await refreshTokens(this.store)
      if (refreshed.ok) return this.request<T>(method, path, body, false)
      throw new TickTickApiError(401, '滴答清单访问令牌已失效且刷新失败：' + refreshed.message + '。请重新授权（ticktick_oauth_start）', true)
    }
    const text = await res.text()
    if (!res.ok) {
      const detail = extractError(text)
      throw new TickTickApiError(res.status, `滴答清单 API 请求失败（HTTP ${res.status}）: ${detail}`, res.status === 401)
    }
    if (text === '') return undefined as T
    try {
      return JSON.parse(text) as T
    } catch {
      throw new TickTickApiError(res.status, '滴答清单返回了无法解析的响应: ' + text.slice(0, 200))
    }
  }

  /** List all projects (清单). */
  async getProjects(): Promise<TickTickProject[]> {
    return this.request<TickTickProject[]>('GET', '/project')
  }

  /** Aggregate data of one project (contains its incomplete tasks). */
  async getProjectData(projectId: string): Promise<{ tasks?: TickTickTask[]; [key: string]: unknown }> {
    const data: unknown = await this.request('GET', '/project/' + encodeURIComponent(projectId) + '/data')
    if (typeof data === 'object' && data !== null) return data as Record<string, unknown>
    // Empty body / non-object response: treat as an empty aggregate.
    return {}
  }

  /** Completed tasks of one project (never throws on odd shapes). */
  async getCompletedTasks(projectId: string): Promise<TickTickTask[]> {
    const data: unknown = await this.request('GET', '/project/' + encodeURIComponent(projectId) + '/task/completed')
    return normalizeTaskList(data)
  }

  /** One task. */
  async getTask(projectId: string, taskId: string): Promise<TickTickTask> {
    return this.request<TickTickTask>('GET', '/project/' + encodeURIComponent(projectId) + '/task/' + encodeURIComponent(taskId))
  }

  /** Create a task (POST /task). 写入前的最后一道净化/护栏。 */
  async createTask(payload: TickTickTaskPayload): Promise<TickTickTask> {
    return this.request<TickTickTask>('POST', '/task', sanitizePayload(payload))
  }

  /** Update a task (POST /task/{taskId}); the payload must carry id + projectId. */
  async updateTask(payload: TickTickTaskPayload & { id: string }): Promise<TickTickTask> {
    return this.request<TickTickTask>('POST', '/task/' + encodeURIComponent(payload.id), sanitizePayload(payload))
  }

  /** Complete a task. */
  async completeTask(projectId: string, taskId: string): Promise<void> {
    await this.request('POST', '/project/' + encodeURIComponent(projectId) + '/task/' + encodeURIComponent(taskId) + '/complete')
  }

  /** Delete a task. */
  async deleteTask(projectId: string, taskId: string): Promise<void> {
    await this.request('DELETE', '/project/' + encodeURIComponent(projectId) + '/task/' + encodeURIComponent(taskId))
  }
}

/**
 * Normalize a task-list response into an array. The TickTick open API
 * returns a bare array, an object wrapping a `tasks`/`data` array, or an
 * empty body (HTTP 200 with 0 bytes, observed on /task/completed for lists
 * without completed tasks) — never assume a single shape.
 */
export function normalizeTaskList(data: unknown): TickTickTask[] {
  if (Array.isArray(data)) return data as TickTickTask[]
  if (typeof data === 'object' && data !== null) {
    const record = data as Record<string, unknown>
    if (Array.isArray(record.tasks)) return record.tasks as TickTickTask[]
    if (Array.isArray(record.data)) return record.data as TickTickTask[]
    if (Array.isArray(record.items)) return record.items as TickTickTask[]
  }
  return []
}

/** Pull a human-readable error snippet from an API error body. */
function extractError(text: string): string {
  if (text === '') return '空响应'
  try {
    const parsed: unknown = JSON.parse(text)
    const record = typeof parsed === 'object' && parsed !== null ? parsed as Record<string, unknown> : {}
    const msg = typeof record.error === 'string' ? record.error
      : (typeof record.message === 'string' ? record.message : '')
    if (msg !== '') return msg
    const first = Object.entries(record)[0]
    if (first !== undefined && typeof first[1] === 'string') return first[1]
  } catch {
    // Fall through to the raw snippet.
  }
  return text.slice(0, 300)
}
