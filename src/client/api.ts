/**
 * Browser-side API client for the /api/dsh-ticktick route family. The only
 * data access path the settings panel uses — plain fetch, same origin.
 */

/** Public config view (mirrors the host contract). */
export interface TickTickConfigView {
  configured: boolean
  authorized: boolean
  region: string
  clientIdMasked: string
  redirectUri: string
  scope: string
  tokenUpdatedAt: string
  configPath: string
}

/** One list. */
export interface TickTickList {
  id: string
  name: string
}

/** One task (panel view). */
export interface TickTickPanelTask {
  id: string
  projectId: string
  projectName: string
  title: string
  dueDate?: string
  priority?: number
  isCompleted: boolean
}

/** Error carrying the route's JSON error message. */
export class TickTickApiError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TickTickApiError'
  }
}

/** Parse a JSON response or throw a TickTickApiError. */
async function readJson<T>(response: Response): Promise<T> {
  let body: unknown
  try {
    body = await response.json()
  } catch {
    throw new TickTickApiError(`HTTP ${response.status}: invalid JSON response`)
  }
  if (!response.ok) {
    const message = typeof body === 'object' && body !== null && typeof (body as { error?: unknown }).error === 'string'
      ? (body as { error: string }).error
      : `HTTP ${response.status}`
    throw new TickTickApiError(message)
  }
  return body as T
}

/** Plain fetch helper with an error wrapper. */
async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response
  try {
    response = await fetch(path, init)
  } catch (error) {
    throw new TickTickApiError('网络请求失败: ' + String(error instanceof Error ? error.message : error))
  }
  return readJson<T>(response)
}

/** The ticktick panel API. */
export class TickTickApi {
  async getConfig(): Promise<TickTickConfigView> {
    return request<TickTickConfigView>('/api/dsh-ticktick/config')
  }

  async setConfig(patch: Record<string, unknown>): Promise<TickTickConfigView> {
    return request<TickTickConfigView>('/api/dsh-ticktick/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    })
  }

  async oauthStart(): Promise<{ authorizeUrl: string; redirectUri: string; region: string }> {
    return request('/api/dsh-ticktick/oauth/start', { method: 'POST' })
  }

  async oauthFinish(code: string, redirectUrl: string): Promise<{ ok: boolean; message: string; view: TickTickConfigView }> {
    return request('/api/dsh-ticktick/oauth/finish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, redirectUrl }),
    })
  }

  async oauthRefresh(): Promise<{ ok: boolean; message: string; view: TickTickConfigView }> {
    return request('/api/dsh-ticktick/oauth/refresh', { method: 'POST' })
  }

  async lists(): Promise<{ ok: boolean; lists?: TickTickList[]; archivedLists?: TickTickList[]; error?: string }> {
    return request('/api/dsh-ticktick/lists')
  }

  async tasks(projectId: string, completed: boolean): Promise<{ ok: boolean; tasks?: TickTickPanelTask[]; error?: string }> {
    const params = new URLSearchParams()
    if (projectId !== '') params.set('projectId', projectId)
    if (completed) params.set('completed', 'true')
    const suffix = params.toString()
    return request('/api/dsh-ticktick/tasks' + (suffix !== '' ? '?' + suffix : ''))
  }

  async addTask(input: Record<string, unknown>): Promise<{ ok: boolean; message?: string; error?: string }> {
    return request('/api/dsh-ticktick/tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    })
  }

  async completeTask(taskId: string, projectId: string): Promise<{ ok: boolean; message?: string; error?: string }> {
    return request('/api/dsh-ticktick/tasks/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ taskId, projectId }),
    })
  }
}
