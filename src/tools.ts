/**
 * dsh-ticktick — model-facing tools.
 *
 * Mounted via ctx.tools.register. Covers the full sync surface: status,
 * config, OAuth start/finish, list/tasks pull, create/update/complete/
 * delete, and one-shot dedupe sync (pull summary or push-with-dedupe).
 * Every tool resolves to { ok, message, ... } and never throws for
 * API-level outcomes.
 */

import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { TickTickApi, TickTickProject, TickTickTask } from './api.ts'
import { TickTickApiError, INBOX_PROJECT } from './api.ts'
import type { TickTickStore } from './store.ts'
import { OAUTH_SCOPE, buildAuthorizeUrl, exchangeCode, newOAuthState, refreshTokens } from './oauth.ts'
import { buildTaskPayload, localTimeZone, normalizePriority } from './tasks.ts'

/** One text content block (the only render shape these tools emit). */
function text(value: string): ContentBlock[] {
  return [{ type: 'text', text: value }]
}

/** OAuth flow state holder shared by tools and routes. */
export class OAuthFlow {
  private state: string | null = null

  /** Begin a fresh authorization: returns the state + authorize URL. */
  async begin(store: TickTickStore): Promise<{ state: string; authorizeUrl: string }> {
    const state = newOAuthState()
    this.state = state
    const authorizeUrl = await buildAuthorizeUrl(store, state)
    return { state, authorizeUrl }
  }

  /** Whether the returned state matches the pending flow (then clear it). */
  consume(state: string | null): boolean {
    if (this.state === null || state === null) return false
    const ok = this.state === state
    if (ok) this.state = null
    return ok
  }

  /** Drop any pending flow. */
  clear(): void {
    this.state = null
  }
}

/** Shared tool dependencies. */
export interface ToolContext {
  store: TickTickStore
  api: TickTickApi
  flow: OAuthFlow
}

/** Local JsonValue-compatible alias (matches the tools SDK contract). */
type JsonSafe = null | boolean | number | string | JsonSafe[] | { [key: string]: JsonSafe }

/** One created/updated task reference (JsonValue-safe). */
export interface TaskRef extends Record<string, JsonSafe> {
  id: string
  title: string
  projectId: string
}

/** One failed item (JsonValue-safe). */
export interface TaskFail extends Record<string, JsonSafe> {
  title: string
  error: string
}

/** One pulled task (JsonValue-safe; null for missing optional fields). */
export interface PulledTask extends Record<string, JsonSafe> {
  id: string
  projectId: string
  projectName: string
  title: string
  dueDate: string | null
  priority: number | null
  tags: string[] | null
  status: number | null
}

/** Task title for error records (never undefined). */
function titleOf(item: Record<string, unknown> | undefined): string {
  return typeof item?.title === 'string' ? item.title : '?'
}

/** Priority label helper for readable summaries. */
function priorityLabel(priority: number | undefined): string {
  switch (priority) {
    case 1: return '低优先级'
    case 3: return '中优先级'
    case 5: return '高优先级'
    default: return ''
  }
}

/** Short due-date label for summaries (local time). */
function dueLabel(dueDate: string | undefined): string {
  if (dueDate === undefined || dueDate === '') return '无截止'
  const date = new Date(dueDate)
  if (Number.isNaN(date.getTime())) return dueDate
  const now = Date.now()
  const diff = date.getTime() - now
  const day = 24 * 60 * 60 * 1000
  if (diff < -day) return '已逾期 ' + Math.ceil(-diff / day) + ' 天'
  if (diff < 0) return '今天已过期'
  if (diff < day) return '今天 ' + date.getHours() + ':' + String(date.getMinutes()).padStart(2, '0')
  if (diff < 2 * day) return '明天'
  return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0')
}

/** Fetch every project once (shared by several tools). */
async function fetchProjects(ctx: ToolContext): Promise<TickTickProject[]> {
  return ctx.api.getProjects()
}

/**
 * Pull incomplete (or completed) tasks across all lists, annotated with
 * their list name. Returns { tasks, projectById }. "All lists" always
 * includes the Inbox, which GET /project omits.
 */
async function pullTasks(
  ctx: ToolContext,
  opts: { projectId?: string; completed?: boolean; limit?: number } = {},
): Promise<{ tasks: Array<TickTickTask & { projectName: string }>; projects: TickTickProject[] }> {
  const projects = await fetchProjects(ctx)
  const open = projects.filter((p) => p.closed !== true)
  const targets: Array<{ id: string; name: string }> = []
  if (opts.projectId !== undefined && opts.projectId !== '') {
    if (opts.projectId === INBOX_PROJECT.id) targets.push(INBOX_PROJECT)
    else targets.push(...open.filter((p) => p.id === opts.projectId))
  } else {
    targets.push(INBOX_PROJECT, ...open)
  }
  const tasks: Array<TickTickTask & { projectName: string }> = []
  for (const project of targets) {
    const raw = opts.completed === true
      ? await ctx.api.getCompletedTasks(project.id)
      : ((await ctx.api.getProjectData(project.id)).tasks ?? [])
    for (const task of raw) {
      tasks.push({ ...task, projectName: project.name })
    }
  }
  tasks.sort((a, b) => {
    const da = a.dueDate !== undefined ? new Date(a.dueDate).getTime() : Number.MAX_SAFE_INTEGER
    const db = b.dueDate !== undefined ? new Date(b.dueDate).getTime() : Number.MAX_SAFE_INTEGER
    return da - db
  })
  const limit = opts.limit ?? 200
  return { tasks: tasks.slice(0, limit), projects }
}

/** Find a task's project by scanning list aggregates (bounded by lists). */
async function resolveProjectId(ctx: ToolContext, taskId: string): Promise<{ projectId: string; task: TickTickTask } | null> {
  const projects = await fetchProjects(ctx)
  const targets: Array<{ id: string }> = [INBOX_PROJECT, ...projects.filter((p) => p.closed !== true)]
  for (const project of targets) {
    const data = await ctx.api.getProjectData(project.id)
    const found = (data.tasks ?? []).find((t) => t.id === taskId)
    if (found !== undefined) return { projectId: project.id, task: found }
  }
  return null
}

/** Tool: connection status. */
export function ticktickStatusTool(ctx: ToolContext) {
  return defineTool({
    name: 'ticktick_status',
    description: '查看 dsh-ticktick 插件状态：是否已配置开放平台凭据、是否已 OAuth 授权、令牌最近刷新时间、区域（Dida365 国内 / TickTick 国际版）。不会泄露任何密钥。',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          message: { type: 'string', required: true },
          configured: { type: 'boolean' },
          authorized: { type: 'boolean' },
          region: { type: 'string' },
          clientIdMasked: { type: 'string' },
          redirectUri: { type: 'string' },
          scope: { type: 'string' },
          tokenUpdatedAt: { type: 'string' },
          configPath: { type: 'string' },
        },
      },
      render: (_args: unknown, value: Record<string, unknown>) => text(String(value.message ?? '')),
    },
    async execute() {
      const view = await ctx.store.view()
      const lines = [
        view.configured ? '已配置开放平台凭据（client_id ' + view.clientIdMasked + '）' : '未配置开放平台凭据',
        view.authorized ? '已授权（令牌更新于 ' + view.tokenUpdatedAt + '）' : '未授权',
        '区域：' + view.region,
        '回调地址：' + view.redirectUri,
        '配置路径：' + view.configPath,
      ]
      return {
        ok: true,
        message: 'dsh-ticktick：' + lines.join('；') + '。' + (view.authorized ? '可直接使用 ticktick_tasks / ticktick_add / ticktick_sync。' : '请先用 ticktick_config 配置 client_id/client_secret，再 ticktick_oauth_start 开始授权。'),
        ...view,
      }
    },
  })
}

/** Tool: configure app credentials. */
export function ticktickConfigTool(ctx: ToolContext) {
  return defineTool({
    name: 'ticktick_config',
    description: '配置滴答清单开放平台凭据：clientId 与 clientSecret（在 developer.dida365.com 或 developer.ticktick.com 创建应用获取）；region 可选 cn（Dida365 国内，默认）或 intl（TickTick 国际版）；redirectUri 可选（回调地址，默认 http://127.0.0.1:3080/api/dsh-ticktick/oauth/callback，需与开放平台注册的一致）。传 reset: true 清除凭据与令牌。凭据持久化到 ~/.dsh/dsh-ticktick.json（权限 0600）。',
    parameters: {
      clientId: { type: 'string', description: '开放平台应用 client_id' },
      clientSecret: { type: 'string', description: '开放平台应用 client_secret' },
      region: { type: 'string', description: 'cn（Dida365 国内）或 intl（TickTick 国际版）' },
      redirectUri: { type: 'string', description: 'OAuth 回调地址（需与开放平台注册的完全一致）' },
      reset: { type: 'boolean', description: '设为 true 清除全部凭据与令牌' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          message: { type: 'string', required: true },
          configured: { type: 'boolean' },
          authorized: { type: 'boolean' },
          region: { type: 'string' },
          redirectUri: { type: 'string' },
          configPath: { type: 'string' },
        },
      },
      render: (_args: unknown, value: Record<string, unknown>) => text(String(value.message ?? '')),
    },
    async execute(args: { clientId?: string; clientSecret?: string; region?: string; redirectUri?: string; reset?: boolean }) {
      const view = await ctx.store.patch(args)
      return {
        ok: true,
        message: view.configured
          ? '凭据已保存（' + view.region + '，client_id ' + view.clientIdMasked + '）。下一步：ticktick_oauth_start 获取授权链接。'
          : '凭据已清除（未配置）。',
        ...view,
      }
    },
  })
}

/** Tool: start OAuth. */
export function ticktickOAuthStartTool(ctx: ToolContext) {
  return defineTool({
    name: 'ticktick_oauth_start',
    description: '开始滴答清单 OAuth 授权：返回授权链接，让用户用浏览器打开并登录授权。授权完成后会自动跳回本机回调地址；若回调失败，请让用户把浏览器地址栏里 redirect 后的 URL 或其中的 code 粘贴回来，再用 ticktick_oauth_finish 完成。',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          message: { type: 'string', required: true },
          authorizeUrl: { type: 'string' },
        },
      },
      render: (_args: unknown, value: Record<string, unknown>) => text(String(value.message ?? '')),
    },
    async execute() {
      const view = await ctx.store.view()
      if (!view.configured) {
        return { ok: false, message: '尚未配置 client_id / client_secret：请先用 ticktick_config 配置（在 developer.dida365.com 或 developer.ticktick.com 创建应用）。' }
      }
      const { authorizeUrl } = await ctx.flow.begin(ctx.store)
      const redirect = view.redirectUri
      return {
        ok: true,
        message: '请在浏览器中打开以下链接完成滴答清单授权（当前回调地址：' + redirect + '，需与开放平台注册的一致）：\n' + authorizeUrl + '\n授权完成后会自动跳回本机；若页面停留在回调地址，把地址栏完整 URL 或其中的 code 发给我，我用 ticktick_oauth_finish 完成。',
        authorizeUrl,
      }
    },
  })
}

/** Tool: finish OAuth with a pasted code or redirect URL. */
export function ticktickOAuthFinishTool(ctx: ToolContext) {
  return defineTool({
    name: 'ticktick_oauth_finish',
    description: '用授权码完成滴答清单 OAuth：code 为授权回调地址中的 code 参数，或 redirectUrl 为完整的回调 URL（自动提取 code）。成功后保存访问令牌与刷新令牌，凭据存 ~/.dsh/dsh-ticktick.json（0600）。',
    parameters: {
      code: { type: 'string', description: 'OAuth 授权码（回调地址 ?code= 后面的部分）' },
      redirectUrl: { type: 'string', description: '完整的回调 URL（自动从中提取 code）' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          message: { type: 'string', required: true },
          authorized: { type: 'boolean' },
        },
      },
      render: (_args: unknown, value: Record<string, unknown>) => text(String(value.message ?? '')),
    },
    async execute(args: { code?: string; redirectUrl?: string }) {
      let code = (args.code ?? '').trim()
      if (code === '' && typeof args.redirectUrl === 'string') {
        try {
          const parsed = new URL(args.redirectUrl)
          code = parsed.searchParams.get('code') ?? ''
        } catch {
          code = ''
        }
      }
      if (code === '') return { ok: false, message: '缺少授权码：请提供 code 或完整的回调 redirectUrl。' }
      const result = await exchangeCode(ctx.store, code)
      if (!result.ok) return { ok: false, message: result.message }
      return { ok: true, message: result.message + '。现在可以使用 ticktick_lists / ticktick_tasks / ticktick_add / ticktick_sync 了。', authorized: true }
    },
  })
}

/** Tool: list lists (projects). */
export function ticktickListsTool(ctx: ToolContext) {
  return defineTool({
    name: 'ticktick_lists',
    description: '列出滴答清单中的所有清单（项目）：返回 id 与名称，供 ticktick_tasks / ticktick_add 指定 projectId。',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          message: { type: 'string', required: true },
          lists: { type: 'array', items: { type: 'object', additionalProperties: true } },
        },
      },
      render: (_args: unknown, value: Record<string, unknown>) => text(String(value.message ?? '')),
    },
    async execute() {
      try {
        const projects = await fetchProjects(ctx)
        const open = projects.filter((p) => p.closed !== true)
        // The Inbox is pinned first (it is not part of GET /project);
        // archived (closed) lists are intentionally excluded.
        const lists = [{ id: INBOX_PROJECT.id, name: INBOX_PROJECT.name }, ...open.map((p) => ({ id: p.id, name: p.name }))]
        const lines = lists.map((p) => `- ${p.name}（id: ${p.id}）`)
        return {
          ok: true,
          message: '共 ' + lists.length + ' 个清单，含收集箱：\n' + (lines.join('\n') || '（无）'),
          lists,
        }
      } catch (err) {
        return { ok: false, message: apiErrorMessage(err) }
      }
    },
  })
}

/** Tool: pull tasks. */
export function ticktickTasksTool(ctx: ToolContext) {
  return defineTool({
    name: 'ticktick_tasks',
    description: '拉取滴答清单任务：默认返回所有清单中未完成的任务（按截止时间排序）；projectId 指定单一清单；completed: true 改为拉取已完成任务；limit 控制条数（默认 200）。',
    parameters: {
      projectId: { type: 'string', description: '清单 id（可选，默认全部清单）' },
      completed: { type: 'boolean', description: '设为 true 拉取已完成任务' },
      limit: { type: 'number', description: '返回条数上限（默认 200）' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          message: { type: 'string', required: true },
          tasks: { type: 'array', items: { type: 'object', additionalProperties: true } },
        },
      },
      render: (_args: unknown, value: Record<string, unknown>) => text(String(value.message ?? '')),
    },
    async execute(args: { projectId?: string; completed?: boolean; limit?: number }) {
      try {
        const { tasks } = await pullTasks(ctx, { projectId: args.projectId, completed: args.completed === true, limit: args.limit })
        const title = args.completed === true ? '已完成任务' : '未完成任务'
        const lines = tasks.map((t) => {
          const label = priorityLabel(t.priority)
          return `- [${t.projectName}] ${t.title}（${dueLabel(t.dueDate)}${label ? '，' + label : ''}）id: ${t.id}`
        })
        const pulled: PulledTask[] = tasks.map((t) => ({
          id: t.id,
          projectId: t.projectId,
          projectName: t.projectName,
          title: t.title,
          dueDate: t.dueDate ?? null,
          priority: t.priority ?? null,
          tags: t.tags ?? null,
          status: t.status ?? null,
        }))
        return {
          ok: true,
          message: '共 ' + tasks.length + ' 个' + title + '：\n' + (lines.join('\n') || '（无）'),
          tasks: pulled,
        }
      } catch (err) {
        return { ok: false, message: apiErrorMessage(err) }
      }
    },
  })
}

/** Tool: create tasks. */
export function ticktickAddTool(ctx: ToolContext) {
  return defineTool({
    name: 'ticktick_add',
    description: '在滴答清单创建任务：tasks 为任务数组（每项含 title 必填；projectId 或 projectName 指定清单；dueDate 支持 ISO 8601（如 2026-08-16T18:00:00+08:00）或纯日期 2026-08-16（全天任务）；priority 支持 0-5 或 none/low/medium/high；tags 为标签数组；content 为备注）。',
    parameters: {
      tasks: {
        type: 'array',
        required: true,
        description: '要创建的任务数组，每项 { title, projectId?, projectName?, dueDate?, priority?, tags?, content? }',
        items: { type: 'object', additionalProperties: true },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          message: { type: 'string', required: true },
          created: { type: 'array', items: { type: 'object', additionalProperties: true } },
          failed: { type: 'array', items: { type: 'object', additionalProperties: true } },
        },
      },
      render: (_args: unknown, value: Record<string, unknown>) => text(String(value.message ?? '')),
    },
    async execute(args: { tasks?: Array<Record<string, unknown>> }) {
      const list = Array.isArray(args.tasks) ? args.tasks : []
      if (list.length === 0) return { ok: false, message: '请提供 tasks 数组（至少一个任务）' }
      try {
        const projects = await fetchProjects(ctx)
        const created: TaskRef[] = []
        const failed: TaskFail[] = []
        const warnings: string[] = []
        for (const item of list) {
          const { payload, error, warnings: itemWarnings } = buildTaskPayload(item ?? {}, projects)
          if (itemWarnings !== undefined) warnings.push(...itemWarnings)
          if (error !== undefined) {
            failed.push({ title: titleOf(item), error })
            continue
          }
          try {
            const task = await ctx.api.createTask(payload)
            created.push({ id: task.id, title: task.title, projectId: task.projectId })
          } catch (err) {
            failed.push({ title: titleOf(item), error: apiErrorMessage(err) })
          }
        }
        const lines = created.map((c) => `- 已创建 ${c.title}（id: ${c.id}）`)
        const failLines = failed.map((f) => `- 失败 ${f.title}：${f.error}`)
        return {
          ok: failed.length === 0,
          message: '成功创建 ' + created.length + ' 个任务' + (failed.length > 0 ? '，失败 ' + failed.length + ' 个' : '') + '：\n' + [...lines, ...failLines, ...warnings].join('\n'),
          created,
          failed,
        }
      } catch (err) {
        return { ok: false, message: apiErrorMessage(err) }
      }
    },
  })
}

/** Tool: update a task. */
export function ticktickUpdateTool(ctx: ToolContext) {
  return defineTool({
    name: 'ticktick_update',
    description: '更新滴答清单任务：taskId 必填（来自 ticktick_tasks 结果）；projectId 可省略（自动查找）；可改 title、dueDate、priority、tags、content、isAllDay。',
    parameters: {
      taskId: { type: 'string', required: true, description: '任务 id' },
      projectId: { type: 'string', description: '清单 id（省略时自动查找）' },
      title: { type: 'string', description: '新标题' },
      dueDate: { type: 'string', description: '新截止时间（ISO 8601 或纯日期）' },
      priority: { type: 'string', description: '新优先级（0-5 或 none/low/medium/high）' },
      tags: { type: 'array', description: '新标签数组', items: { type: 'string' } },
      content: { type: 'string', description: '新备注' },
      isAllDay: { type: 'boolean', description: '是否全天任务' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          message: { type: 'string', required: true },
        },
      },
      render: (_args: unknown, value: Record<string, unknown>) => text(String(value.message ?? '')),
    },
    async execute(args: Record<string, unknown>) {
      const taskId = typeof args.taskId === 'string' ? args.taskId.trim() : ''
      if (taskId === '') return { ok: false, message: '缺少 taskId' }
      try {
        const projects = await fetchProjects(ctx)
        let projectId = typeof args.projectId === 'string' ? args.projectId.trim() : ''
        let current: TickTickTask | null = null
        if (projectId === '') {
          const resolved = await resolveProjectId(ctx, taskId)
          if (resolved === null) return { ok: false, message: '找不到任务 ' + taskId + '：请用 ticktick_tasks 确认任务存在，或显式提供 projectId。' }
          projectId = resolved.projectId
          current = resolved.task
        }
        const { payload, error, warnings } = buildTaskPayload(args, projects)
        if (error !== undefined) return { ok: false, message: error }
        if (current === null) {
          try {
            current = await ctx.api.getTask(projectId, taskId)
          } catch {
            current = null
          }
        }
        const merged: Record<string, unknown> = {
          id: taskId,
          projectId,
          title: payload.title ?? current?.title ?? '',
        }
        if (payload.content !== undefined) merged.content = payload.content
        if (payload.dueDate !== undefined) merged.dueDate = payload.dueDate
        if (payload.startDate !== undefined) merged.startDate = payload.startDate
        if (payload.isAllDay !== undefined) merged.isAllDay = payload.isAllDay
        if (payload.priority !== undefined) merged.priority = payload.priority
        if (payload.tags !== undefined) merged.tags = payload.tags
        if (payload.timeZone !== undefined) merged.timeZone = payload.timeZone
        await ctx.api.updateTask(merged as never)
        return { ok: true, message: '已更新任务：' + String(merged.title) + '（' + taskId + '）' + ((warnings?.length ?? 0) > 0 ? '\n' + warnings!.join('\n') : '') }
      } catch (err) {
        return { ok: false, message: apiErrorMessage(err) }
      }
    },
  })
}

/** Tool: complete a task. */
export function ticktickCompleteTool(ctx: ToolContext) {
  return defineTool({
    name: 'ticktick_complete',
    description: '完成滴答清单任务：taskId 必填；projectId 可省略（自动查找）。',
    parameters: {
      taskId: { type: 'string', required: true, description: '任务 id' },
      projectId: { type: 'string', description: '清单 id（省略时自动查找）' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          message: { type: 'string', required: true },
        },
      },
      render: (_args: unknown, value: Record<string, unknown>) => text(String(value.message ?? '')),
    },
    async execute(args: { taskId?: string; projectId?: string }) {
      const taskId = (args.taskId ?? '').trim()
      if (taskId === '') return { ok: false, message: '缺少 taskId' }
      try {
        let projectId = (args.projectId ?? '').trim()
        if (projectId === '') {
          const resolved = await resolveProjectId(ctx, taskId)
          if (resolved === null) return { ok: false, message: '找不到任务 ' + taskId + '：请用 ticktick_tasks 确认，或显式提供 projectId。' }
          projectId = resolved.projectId
        }
        await ctx.api.completeTask(projectId, taskId)
        return { ok: true, message: '已完成任务：' + taskId }
      } catch (err) {
        return { ok: false, message: apiErrorMessage(err) }
      }
    },
  })
}

/** Tool: delete a task. */
export function ticktickDeleteTool(ctx: ToolContext) {
  return defineTool({
    name: 'ticktick_delete',
    description: '删除滴答清单任务：taskId 必填；projectId 可省略（自动查找）。删除不可恢复，请先确认。',
    parameters: {
      taskId: { type: 'string', required: true, description: '任务 id' },
      projectId: { type: 'string', description: '清单 id（省略时自动查找）' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          message: { type: 'string', required: true },
        },
      },
      render: (_args: unknown, value: Record<string, unknown>) => text(String(value.message ?? '')),
    },
    async execute(args: { taskId?: string; projectId?: string }) {
      const taskId = (args.taskId ?? '').trim()
      if (taskId === '') return { ok: false, message: '缺少 taskId' }
      try {
        let projectId = (args.projectId ?? '').trim()
        if (projectId === '') {
          const resolved = await resolveProjectId(ctx, taskId)
          if (resolved === null) return { ok: false, message: '找不到任务 ' + taskId + '：请用 ticktick_tasks 确认，或显式提供 projectId。' }
          projectId = resolved.projectId
        }
        await ctx.api.deleteTask(projectId, taskId)
        return { ok: true, message: '已删除任务：' + taskId }
      } catch (err) {
        return { ok: false, message: apiErrorMessage(err) }
      }
    },
  })
}

/** Tool: one-shot sync (pull summary or push with dedupe). */
export function ticktickSyncTool(ctx: ToolContext) {
  return defineTool({
    name: 'ticktick_sync',
    description: '一键同步滴答清单。direction=pull（默认）：汇总拉取各清单未完成任务（completed: true 拉已完成）；direction=push：把 tasks 数组中的任务创建进滴答清单，按「清单内标题去重」跳过已存在的任务（重复执行不会产生副本），返回创建/跳过明细。',
    parameters: {
      direction: { type: 'string', description: 'pull（默认，拉取汇总）或 push（推送去重创建）' },
      tasks: {
        type: 'array',
        description: 'push 模式要同步的任务数组，每项 { title, projectId?, projectName?, dueDate?, priority?, tags?, content? }',
        items: { type: 'object', additionalProperties: true },
      },
      completed: { type: 'boolean', description: 'pull 模式：设为 true 拉取已完成任务' },
      limit: { type: 'number', description: 'pull 模式返回条数上限（默认 200）' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          message: { type: 'string', required: true },
          pulled: { type: 'array', items: { type: 'object', additionalProperties: true } },
          created: { type: 'array', items: { type: 'object', additionalProperties: true } },
          skipped: { type: 'array', items: { type: 'object', additionalProperties: true } },
          failed: { type: 'array', items: { type: 'object', additionalProperties: true } },
        },
      },
      render: (_args: unknown, value: Record<string, unknown>) => text(String(value.message ?? '')),
    },
    async execute(args: { direction?: string; tasks?: Array<Record<string, unknown>>; completed?: boolean; limit?: number }) {
      const direction = (args.direction ?? 'pull').trim().toLowerCase()
      try {
        if (direction === 'push') {
          const list = Array.isArray(args.tasks) ? args.tasks : []
          if (list.length === 0) return { ok: false, message: 'push 模式需要 tasks 数组（至少一个任务）' }
          const projects = await fetchProjects(ctx)
          // Existing incomplete titles per project (for dedupe). The Inbox is
          // not in GET /project, so seed its pool from /project/inbox/data.
          const existingByProject = new Map<string, Set<string>>()
          for (const project of projects) {
            if (project.closed === true) continue
            const data = await ctx.api.getProjectData(project.id)
            existingByProject.set(project.id, new Set((data.tasks ?? []).map((t) => t.title.trim().toLowerCase()).filter(Boolean)))
          }
          const inboxData = await ctx.api.getProjectData(INBOX_PROJECT.id)
          existingByProject.set(INBOX_PROJECT.id, new Set((inboxData.tasks ?? []).map((t) => t.title.trim().toLowerCase()).filter(Boolean)))
          const created: TaskRef[] = []
          const skipped: TaskRef[] = []
          const failed: TaskFail[] = []
          const warnings: string[] = []
          for (const item of list) {
            const { payload, error, warnings: itemWarnings } = buildTaskPayload(item ?? {}, projects)
            if (itemWarnings !== undefined) warnings.push(...itemWarnings)
            if (error !== undefined) {
              failed.push({ title: titleOf(item), error })
              continue
            }
            const key = (payload.title ?? '').trim().toLowerCase()
            const projectKey = payload.projectId !== undefined ? payload.projectId : 'inbox'
            const pool = existingByProject.get(projectKey) ?? new Set<string>()
            if (key !== '' && pool.has(key)) {
              skipped.push({ id: '', title: payload.title ?? '?', projectId: payload.projectId ?? '' })
              continue
            }
            try {
              const task = await ctx.api.createTask(payload)
              created.push({ id: task.id, title: task.title, projectId: task.projectId })
              pool.add(key)
            } catch (err) {
              failed.push({ title: titleOf(item), error: apiErrorMessage(err) })
            }
          }
          const lines = [
            ...created.map((c) => `- 已创建 ${c.title}（id: ${c.id}）`),
            ...skipped.map((s) => `- 已存在，跳过 ${s.title}`),
            ...failed.map((f) => `- 失败 ${f.title}：${f.error}`),
            ...warnings,
          ]
          return {
            ok: failed.length === 0,
            message: '同步完成：创建 ' + created.length + '，跳过（已存在）' + skipped.length + '，失败 ' + failed.length + '：\n' + lines.join('\n'),
            created,
            skipped,
            failed,
          }
        }
        // Pull mode (default).
        const { tasks } = await pullTasks(ctx, { completed: args.completed === true, limit: args.limit })
        const title = args.completed === true ? '已完成任务' : '未完成任务'
        const grouped = new Map<string, string[]>()
        for (const task of tasks) {
          const label = priorityLabel(task.priority)
          const line = `- ${task.title}（${dueLabel(task.dueDate)}${label ? '，' + label : ''}）id: ${task.id}`
          const bucket = grouped.get(task.projectName) ?? []
          bucket.push(line)
          grouped.set(task.projectName, bucket)
        }
        const lines: string[] = []
        for (const [name, bucket] of grouped) {
          lines.push('【' + name + '】' + bucket.length + ' 个')
          lines.push(...bucket)
        }
        const pulled: PulledTask[] = tasks.map((t) => ({
          id: t.id,
          projectId: t.projectId,
          projectName: t.projectName,
          title: t.title,
          dueDate: t.dueDate ?? null,
          priority: t.priority ?? null,
          tags: t.tags ?? null,
          status: t.status ?? null,
        }))
        return {
          ok: true,
          message: '已同步 ' + tasks.length + ' 个' + title + '（按清单分组）：\n' + (lines.join('\n') || '（无）'),
          pulled,
        }
      } catch (err) {
        return { ok: false, message: apiErrorMessage(err) }
      }
    },
  })
}

/** Human-readable API error message. */
function apiErrorMessage(err: unknown): string {
  if (err instanceof TickTickApiError) return err.message
  return String(err instanceof Error ? err.message : err)
}

/** Build every tool bound to the shared context. */
export function buildTools(ctx: ToolContext): ReturnType<typeof defineTool>[] {
  return [
    ticktickStatusTool(ctx),
    ticktickConfigTool(ctx),
    ticktickOAuthStartTool(ctx),
    ticktickOAuthFinishTool(ctx),
    ticktickListsTool(ctx),
    ticktickTasksTool(ctx),
    ticktickAddTool(ctx),
    ticktickUpdateTool(ctx),
    ticktickCompleteTool(ctx),
    ticktickDeleteTool(ctx),
    ticktickSyncTool(ctx),
  ]
}

/** Re-exported helpers used by the routes layer. */
export { localTimeZone, normalizePriority }
