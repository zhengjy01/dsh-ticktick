/**
 * dsh-ticktick — TickTick / Dida365 (滴答清单) sync for DeepSeek Harness.
 * Host half.
 *
 * Mounts the ticktick tools (status / config / oauth_start / oauth_finish /
 * lists / tasks / add / update / complete / delete / sync), the
 * /api/dsh-ticktick route family the settings panel talks to, and a
 * system-prompt announcement. App credentials and OAuth tokens live in
 * ~/.dsh/dsh-ticktick.json (mode 0600). Everything rides official NPM SDK
 * packages — no dsh source changes.
 *
 * Auth is the official OAuth 2.0 authorization-code flow against the
 * TickTick / Dida365 open platform (/open/v1). Region defaults to cn
 * (Dida365); intl switches to ticktick.com. See src/oauth.ts.
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { TickTickStore } from './store.ts'
import { TickTickApi } from './api.ts'
import { OAuthFlow, buildTools } from './tools.ts'
import { makeRoutes, TICKTICK_API } from './routes.ts'

/** Stable cordis plugin name. */
export const name = 'ticktick'

/** Services required before the ticktick surfaces can mount. */
export const inject = ['tools', 'systemPrompt', 'webServer']

/** Order of the announcement section within the tool-guidance band. */
const SECTION_ORDER = 160

/** Model-facing announcement: plugin presence, capabilities, and limits. */
export const TICKTICK_GUIDANCE =
  '本机已安装 dsh-ticktick 插件（滴答清单 TickTick 同步）：配置一次开放平台凭据并完成 OAuth 授权后，' +
  '可用 ticktick_tasks 拉取各清单任务、ticktick_add 创建任务、ticktick_complete 完成、ticktick_update 更新、ticktick_delete 删除、' +
  'ticktick_lists 查看清单，ticktick_sync 一键同步（pull 汇总 / push 按标题去重创建）。' +
  '授权流程：ticktick_config 填入 client_id/client_secret（在 developer.dida365.com 或 developer.ticktick.com 创建应用，' +
  '注册回调地址 http://127.0.0.1:3080/api/dsh-ticktick/oauth/callback 或自定义 redirectUri）→ ticktick_oauth_start 获取授权链接 → ' +
  '用户浏览器授权后自动回调，或把 code 交给 ticktick_oauth_finish。凭据与令牌存 ~/.dsh/dsh-ticktick.json（权限 0600），' +
  'ticktick_status 查看状态（不回显密钥）。也可在 Web 设置页「TickTick」面板中配置、授权与快捷添加。' +
  '用户提到「滴答清单 / TickTick / Dida365 / 同步任务 / 待办」时即指本插件，请据此协作。'

/** Plugin config, read from the composition row. */
export interface Config {
  /** When true (default), a system-prompt section announces the plugin. */
  announceToAgent?: boolean
  /** Master switch for the plugin (routes, tools, prompt section). */
  enabled?: boolean
}

/**
 * Mount the ticktick tools, routes, and announcement.
 * @param ctx - host plugin context carrying tools/systemPrompt/webServer.
 * @param config - plugin config from the composition row.
 */
export function apply(ctx: Context, config?: Config): void {
  const announceToAgent = config?.announceToAgent !== false
  const enabled = config?.enabled !== false
  const store = new TickTickStore()
  const api = new TickTickApi(store)
  const flow = new OAuthFlow()
  const toolContext = { store, api, flow }

  let disposeTools: (() => void) | undefined
  let disposeRoutes: (() => void) | undefined
  let disposeSection: (() => void) | undefined

  const sync = (): void => {
    if (disposeTools !== undefined) {
      disposeTools()
      disposeTools = undefined
    }
    if (disposeRoutes !== undefined) {
      disposeRoutes()
      disposeRoutes = undefined
    }
    if (disposeSection !== undefined) {
      disposeSection()
      disposeSection = undefined
    }
    if (!enabled) return
    disposeTools = ctx.effect(
      () => {
        const disposers = buildTools(toolContext).map((tool) => ctx.tools.register(tool))
        return () => { for (const dispose of disposers) dispose() }
      },
      'dsh-ticktick: tools',
    )
    disposeRoutes = ctx.effect(
      () => {
        const disposers = makeRoutes({ store, api, flow }).map((route) => ctx.webServer.register(route))
        return () => { for (const dispose of disposers) dispose() }
      },
      'dsh-ticktick: routes',
    )
    if (announceToAgent) {
      disposeSection = ctx.systemPrompt.section({
        name: 'plugin:dsh-ticktick',
        order: SECTION_ORDER,
        text: TICKTICK_GUIDANCE,
      })
    }
  }

  sync()
}

/** Re-exports for host consumers and the smoke tests. */
export { TickTickStore, mask, configPath, type TickTickConfigView, type TickTickCredentials } from './store.ts'
export { TickTickApi, TickTickApiError, INBOX_PROJECT, type TickTickProject, type TickTickTask } from './api.ts'
export { OAuthFlow, ticktickStatusTool, ticktickListsTool, ticktickTasksTool, ticktickAddTool, ticktickSyncTool, type ToolContext } from './tools.ts'
export { exchangeCode, refreshTokens, newOAuthState, buildAuthorizeUrl, ENDPOINTS, OAUTH_SCOPE } from './oauth.ts'
export { buildTaskPayload, normalizeDate, normalizePriority, localTimeZone } from './tasks.ts'
export {
  ALLOWED_TAGS,
  escapeHashes,
  guardTags,
  hasTightHash,
  sanitizeTask,
  type SanitizedTask,
  type TagGuardResult,
} from './sanitize.ts'
export { makeRoutes, TICKTICK_API } from './routes.ts'
export { defineTool }
