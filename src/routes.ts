/**
 * dsh-ticktick — loopback HTTP routes for the web settings panel.
 *
 * Route family: /api/dsh-ticktick/*. All routes are loopback-only
 * (127.0.0.1/localhost, same-origin) except the OAuth callback, which must
 * accept the browser landing from dida365.com / ticktick.com — it still
 * requires a loopback client and verifies the OAuth `state`.
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { TickTickStore } from './store.ts'
import type { TickTickApi } from './api.ts'
import { TickTickApiError, INBOX_PROJECT } from './api.ts'
import type { OAuthFlow } from './tools.ts'
import { exchangeCode, refreshTokens } from './oauth.ts'
import { buildTaskPayload } from './tasks.ts'
import type { TickTickProject } from './api.ts'

/** Route paths. */
export const TICKTICK_API = {
  config: '/api/dsh-ticktick/config',
  oauthStart: '/api/dsh-ticktick/oauth/start',
  oauthCallback: '/api/dsh-ticktick/oauth/callback',
  oauthFinish: '/api/dsh-ticktick/oauth/finish',
  oauthRefresh: '/api/dsh-ticktick/oauth/refresh',
  lists: '/api/dsh-ticktick/lists',
  tasks: '/api/dsh-ticktick/tasks',
  tasksComplete: '/api/dsh-ticktick/tasks/complete',
} as const

/** Cap on JSON request bodies. */
const MAX_JSON_BODY_BYTES = 256 * 1024

/** Strict loopback fence for the non-callback routes. */
function isLoopbackRequest(request: IncomingMessage): boolean {
  const address = request.socket.remoteAddress
  if (address !== '127.0.0.1' && address !== '::1' && address !== '::ffff:127.0.0.1') return false
  const host = request.headers.host
  if (typeof host !== 'string') return false
  let hostUrl: URL
  try {
    hostUrl = new URL(`http://${host}`)
  } catch {
    return false
  }
  if (hostUrl.hostname !== '127.0.0.1' && hostUrl.hostname !== 'localhost' && hostUrl.hostname !== '[::1]') return false
  if (request.headers['sec-fetch-site'] === 'cross-site') return false
  const origin = request.headers.origin
  if (origin === undefined) return true
  try {
    return new URL(origin).host === hostUrl.host
  } catch {
    return false
  }
}

/** Callback route fence: loopback client + host header, any origin (cross-site navigation from the OAuth provider is expected). */
function isLoopbackCallbackRequest(request: IncomingMessage): boolean {
  const address = request.socket.remoteAddress
  if (address !== '127.0.0.1' && address !== '::1' && address !== '::ffff:127.0.0.1') return false
  const host = request.headers.host
  if (typeof host !== 'string') return false
  try {
    const hostUrl = new URL(`http://${host}`)
    return hostUrl.hostname === '127.0.0.1' || hostUrl.hostname === 'localhost' || hostUrl.hostname === '[::1]'
  } catch {
    return false
  }
}

/** One JSON response. */
function writeJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'referrer-policy': 'no-referrer' })
  res.end(payload)
}

/** One HTML response (used only by the OAuth callback page). */
function writeHtml(res: ServerResponse, status: number, title: string, body: string): void {
  const html =
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
    '<title>' + title + '</title><style>body{font-family:system-ui,-apple-system,sans-serif;display:flex;' +
    'align-items:center;justify-content:center;min-height:90vh;margin:0;background:#f6f7f9;color:#1f2328}' +
    '.card{background:#fff;border:1px solid #e2e5e9;border-radius:12px;padding:32px 40px;max-width:520px;' +
    'box-shadow:0 1px 3px rgba(0,0,0,.08)}h1{font-size:18px;margin:0 0 12px}p{font-size:14px;line-height:1.7;margin:0}</style>' +
    '</head><body><div class="card"><h1>' + title + '</h1><p>' + body + '</p></div></body></html>'
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'referrer-policy': 'no-referrer' })
  res.end(html)
}

/** Read a JSON request body (undefined when too large or unparseable). */
async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown> | undefined> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = chunk as Buffer
    size += buffer.length
    if (size > MAX_JSON_BODY_BYTES) return undefined
    chunks.push(buffer)
  }
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    return typeof parsed === 'object' && parsed !== null ? parsed as Record<string, unknown> : undefined
  } catch {
    return undefined
  }
}

/** Extract a string query parameter. */
function queryParam(req: IncomingMessage, name: string): string {
  try {
    const url = new URL(req.url ?? '', 'http://localhost')
    return url.searchParams.get(name) ?? ''
  } catch {
    return ''
  }
}

/** Error message for API failures. */
function apiError(err: unknown): string {
  if (err instanceof TickTickApiError) return err.message
  return String(err instanceof Error ? err.message : err)
}

/** Route handler context. */
export interface RouteContext {
  store: TickTickStore
  api: TickTickApi
  flow: OAuthFlow
}

/**
 * Build every /api/dsh-ticktick route (exact paths).
 * @param deps - store, api client, and OAuth flow.
 * @returns the route list.
 */
export function makeRoutes(deps: RouteContext) {
  const { store, api, flow } = deps

  const guard = (req: IncomingMessage, res: ServerResponse, method: string): boolean => {
    if (!isLoopbackRequest(req)) {
      writeJson(res, 403, { error: 'forbidden: loopback-only' })
      return false
    }
    if (req.method !== method) {
      writeJson(res, 405, { error: `method not allowed: ${req.method}` })
      return false
    }
    return true
  }

  return [
    {
      kind: 'exact' as const,
      path: TICKTICK_API.config,
      handler: async (req: IncomingMessage, res: ServerResponse) => {
        const method = req.method ?? 'GET'
        if (method === 'GET') {
          if (!guard(req, res, 'GET')) return
          writeJson(res, 200, await store.view())
          return
        }
        if (method === 'POST') {
          if (!guard(req, res, 'POST')) return
          const body = await readJsonBody(req)
          if (body === undefined) {
            writeJson(res, 400, { error: 'invalid JSON body' })
            return
          }
          writeJson(res, 200, await store.patch(body))
          return
        }
        writeJson(res, 405, { error: `method not allowed: ${method}` })
      },
    },
    {
      kind: 'exact' as const,
      path: TICKTICK_API.oauthStart,
      handler: async (req: IncomingMessage, res: ServerResponse) => {
        if (!guard(req, res, 'POST')) return
        const view = await store.view()
        if (!view.configured) {
          writeJson(res, 400, { error: '未配置 client_id / client_secret：请先在设置面板填写开放平台凭据。' })
          return
        }
        const { authorizeUrl } = await flow.begin(store)
        writeJson(res, 200, { authorizeUrl, redirectUri: view.redirectUri, region: view.region })
      },
    },
    {
      kind: 'exact' as const,
      path: TICKTICK_API.oauthCallback,
      handler: async (req: IncomingMessage, res: ServerResponse) => {
        if (!isLoopbackCallbackRequest(req)) {
          writeHtml(res, 403, '授权失败', '回调请求来自非本机地址，已拒绝。')
          return
        }
        const code = queryParam(req, 'code')
        const state = queryParam(req, 'state')
        const error = queryParam(req, 'error')
        if (error !== '') {
          writeHtml(res, 400, '授权失败', '滴答清单返回错误：' + error + '。请重试或使用手动粘贴 code 的方式。')
          return
        }
        if (!flow.consume(state)) {
          writeHtml(res, 400, '授权失败', 'state 校验未通过（授权流程可能已过期或重复）。请重新点击「开始授权」。')
          return
        }
        if (code === '') {
          writeHtml(res, 400, '授权失败', '回调中没有 code 参数。')
          return
        }
        const result = await exchangeCode(store, code)
        if (!result.ok) {
          writeHtml(res, 400, '授权失败', '令牌交换失败：' + result.message)
          return
        }
        writeHtml(res, 200, '授权成功', '滴答清单授权已完成，令牌已保存。现在可以关闭此页面，回到 DSH 设置面板或继续对话。')
      },
    },
    {
      kind: 'exact' as const,
      path: TICKTICK_API.oauthFinish,
      handler: async (req: IncomingMessage, res: ServerResponse) => {
        if (!guard(req, res, 'POST')) return
        const body = await readJsonBody(req)
        if (body === undefined) {
          writeJson(res, 400, { error: 'invalid JSON body' })
          return
        }
        let code = typeof body.code === 'string' ? body.code.trim() : ''
        if (code === '' && typeof body.redirectUrl === 'string') {
          try {
            code = new URL(body.redirectUrl).searchParams.get('code') ?? ''
          } catch {
            code = ''
          }
        }
        if (code === '') {
          writeJson(res, 400, { error: '缺少 code（或无法从 redirectUrl 提取 code）' })
          return
        }
        const result = await exchangeCode(store, code)
        const view = await store.view()
        if (!result.ok) {
          writeJson(res, 200, { ok: false, message: result.message, view })
          return
        }
        writeJson(res, 200, { ok: true, message: result.message, view })
      },
    },
    {
      kind: 'exact' as const,
      path: TICKTICK_API.oauthRefresh,
      handler: async (req: IncomingMessage, res: ServerResponse) => {
        if (!guard(req, res, 'POST')) return
        const result = await refreshTokens(store)
        const view = await store.view()
        writeJson(res, 200, { ok: result.ok, message: result.message, view })
      },
    },
    {
      kind: 'exact' as const,
      path: TICKTICK_API.lists,
      handler: async (req: IncomingMessage, res: ServerResponse) => {
        if (!guard(req, res, 'GET')) return
        try {
          const projects: TickTickProject[] = await api.getProjects()
          // The Inbox never appears in GET /project; pin it first, then the
          // open lists, and return archived lists separately so the panel can
          // offer them (e.g. inside an optgroup) without spamming the default
          // selection.
          const open = projects.filter((p) => p.closed !== true).map((p) => ({ id: p.id, name: p.name }))
          const archived = projects.filter((p) => p.closed === true).map((p) => ({ id: p.id, name: p.name }))
          writeJson(res, 200, {
            ok: true,
            lists: [{ id: INBOX_PROJECT.id, name: INBOX_PROJECT.name }, ...open],
            archivedLists: archived,
          })
        } catch (err) {
          writeJson(res, 200, { ok: false, error: apiError(err), authRequired: err instanceof TickTickApiError && err.authRequired })
        }
      },
    },
    {
      kind: 'exact' as const,
      path: TICKTICK_API.tasks,
      handler: async (req: IncomingMessage, res: ServerResponse) => {
        const method = req.method ?? 'GET'
        if (method === 'GET') {
          if (!guard(req, res, 'GET')) return
          const projectId = queryParam(req, 'projectId')
          const completed = queryParam(req, 'completed') === 'true'
          try {
            const projects: TickTickProject[] = await api.getProjects()
            const open = projects.filter((p) => p.closed !== true)
            // "All lists" = Inbox + open lists; projectId=inbox targets the
            // Inbox specifically (it is not part of GET /project).
            const targets: Array<{ id: string; name: string }> = []
            if (projectId !== '') {
              if (projectId === INBOX_PROJECT.id) targets.push(INBOX_PROJECT)
              else targets.push(...open.filter((p) => p.id === projectId))
            } else {
              targets.push(INBOX_PROJECT, ...open)
            }
            const tasks = []
            for (const project of targets) {
              const raw = completed
                ? await api.getCompletedTasks(project.id)
                : ((await api.getProjectData(project.id)).tasks ?? [])
              for (const task of raw) {
                tasks.push({
                  id: task.id,
                  projectId: task.projectId,
                  projectName: project.name,
                  title: task.title,
                  dueDate: task.dueDate,
                  priority: task.priority,
                  isCompleted: completed,
                })
              }
            }
            tasks.sort((a: { dueDate?: string }, b: { dueDate?: string }) => {
              const da = a.dueDate !== undefined ? new Date(a.dueDate).getTime() : Number.MAX_SAFE_INTEGER
              const db = b.dueDate !== undefined ? new Date(b.dueDate).getTime() : Number.MAX_SAFE_INTEGER
              return da - db
            })
            writeJson(res, 200, { ok: true, tasks: tasks.slice(0, 200) })
          } catch (err) {
            writeJson(res, 200, { ok: false, error: apiError(err), authRequired: err instanceof TickTickApiError && err.authRequired })
          }
          return
        }
        if (method === 'POST') {
          if (!guard(req, res, 'POST')) return
          const body = await readJsonBody(req)
          if (body === undefined) {
            writeJson(res, 400, { error: 'invalid JSON body' })
            return
          }
          try {
            const projects: TickTickProject[] = await api.getProjects()
            const { payload, error } = buildTaskPayload(body, projects)
            if (error !== undefined) {
              writeJson(res, 200, { ok: false, error })
              return
            }
            const task = await api.createTask(payload)
            writeJson(res, 200, { ok: true, message: '已创建任务：' + String(task.title), task: { id: task.id, title: task.title, projectId: task.projectId } })
          } catch (err) {
            writeJson(res, 200, { ok: false, error: apiError(err), authRequired: err instanceof TickTickApiError && err.authRequired })
          }
          return
        }
        writeJson(res, 405, { error: `method not allowed: ${method}` })
      },
    },
    {
      kind: 'exact' as const,
      path: TICKTICK_API.tasksComplete,
      handler: async (req: IncomingMessage, res: ServerResponse) => {
        if (!guard(req, res, 'POST')) return
        const body = await readJsonBody(req)
        if (body === undefined) {
          writeJson(res, 400, { error: 'invalid JSON body' })
          return
        }
        const taskId = typeof body.taskId === 'string' ? body.taskId.trim() : ''
        let projectId = typeof body.projectId === 'string' ? body.projectId.trim() : ''
        if (taskId === '') {
          writeJson(res, 400, { error: '缺少 taskId' })
          return
        }
        try {
          if (projectId === '') {
            const projects: TickTickProject[] = await api.getProjects()
            // Auto-find scans the Inbox too (again: absent from GET /project).
            const targets: Array<{ id: string }> = [INBOX_PROJECT, ...projects.filter((p) => p.closed !== true)]
            for (const project of targets) {
              const data = await api.getProjectData(project.id)
              if ((data.tasks ?? []).some((t) => t.id === taskId)) {
                projectId = project.id
                break
              }
            }
          }
          if (projectId === '') {
            writeJson(res, 200, { ok: false, error: '找不到任务 ' + taskId })
            return
          }
          await api.completeTask(projectId, taskId)
          writeJson(res, 200, { ok: true, message: '已完成任务：' + taskId })
        } catch (err) {
          writeJson(res, 200, { ok: false, error: apiError(err), authRequired: err instanceof TickTickApiError && err.authRequired })
        }
      },
    },
  ]
}
