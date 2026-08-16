# dsh-ticktick

> **English** | [**中文**](README.zh.md) · 中英对照 / Bilingual

Two-way task sync with [TickTick](https://ticktick.com) / [Dida365](https://dida365.com) (滴答清单) for DeepSeek Harness, built on the official OAuth 2.0 Open API. Pull tasks across every list, create / update / complete / delete tasks, and run a one-shot dedupe sync — from the agent or the web settings panel.

基于官方 OAuth 2.0 Open API 的 DeepSeek Harness 滴答清单（[TickTick](https://ticktick.com) / [Dida365](https://dida365.com)）双向任务同步插件：拉取各清单任务、创建 / 更新 / 完成 / 删除任务、一键去重同步——agent 与 Web 设置面板均可使用。

## Features / 功能特性

- **Official Open API** — OAuth 2.0 authorization-code flow against the TickTick / Dida365 open platform (`/open/v1`), with automatic token refresh on 401.
  **官方 Open API** — 基于滴答清单开放平台（`/open/v1`）的 OAuth 2.0 授权码流程，401 时自动用 refresh_token 刷新。
- **Both regions** — Dida365 (CN, default) and TickTick (international), selectable in the settings panel or via `ticktick_config`.
  **双区域** — Dida365（国内，默认）与 TickTick（国际版）可选，设置面板或 `ticktick_config` 均可切换。
- **Pull** — `ticktick_tasks` / `ticktick_sync` list incomplete (or completed) tasks across all lists, sorted by due date, with list names.
  **拉取** — `ticktick_tasks` / `ticktick_sync` 汇总各清单未完成（或已完成）任务，按截止时间排序，带清单名。
- **Push** — `ticktick_add` creates one or more tasks (title, list by id or name, due date in ISO 8601 or bare `YYYY-MM-DD`, priority 0-5 or none/low/medium/high, tags, content).
  **推送** — `ticktick_add` 创建单个或多个任务（标题、按 id 或名称指定清单、ISO 8601 或纯日期截止时间、优先级 0-5 或 none/low/medium/high、标签、备注）。
- **One-shot sync** — `ticktick_sync` with `direction=pull` (grouped summary) or `direction=push` (creates missing tasks, dedupes by title within a list — re-running never duplicates).
  **一键同步** — `ticktick_sync` 的 `direction=pull`（按清单分组汇总）或 `direction=push`（按清单内标题去重创建，重复执行不会产生副本）。
- **Maintenance** — `ticktick_update`, `ticktick_complete`, `ticktick_delete` (project id optional; auto-resolved).
  **维护** — `ticktick_update`、`ticktick_complete`、`ticktick_delete`（清单 id 可省略，自动查找）。
- **Settings panel** — Settings → TickTick: configure credentials, run the authorize flow (popup + manual code paste), refresh tokens, quick-add a task, and complete today's tasks in place.
  **设置面板** — 设置 → TickTick：配置凭据、发起授权（弹窗 + 手动粘贴 code）、刷新令牌、快捷添加任务、就地完成今日任务。
- Credentials and tokens persist to `~/.dsh/dsh-ticktick.json` with mode `0600`; `ticktick_status` never echoes secrets.
  凭据与令牌持久化到 `~/.dsh/dsh-ticktick.json`（权限 0600）；`ticktick_status` 不回显任何密钥。
- System-prompt announcement so agents know when to use the plugin.
  系统提示中公告插件，agent 知道何时使用。

## Install / 安装

```sh
# after publishing to GitHub (repo tagged with the `dsh-plugin` topic)
# 发布到 GitHub 后（仓库打上 `dsh-plugin` topic）
dsh plugin --profile web add github:zhengjy01/dsh-ticktick

# or from npm (prebuilt install, no build approval needed)
# 或从 npm 安装（预构建，免 allowBuilds 构建授权）
dsh plugin --profile web add dsh-ticktick

# local development / 本地开发
dsh plugin --profile web add link:/path/to/dsh-ticktick
```

Restart `dsh web`. The plugin needs no build step — `lib/index.js` is plain ESM.

重启 `dsh web`。插件无需构建步骤——`lib/index.js` 是纯 ESM。

## Configuration / 配置

1. Create an app in the open platform console: <https://developer.dida365.com/docs#/openapi> (CN) or <https://developer.ticktick.com/manage/> (international), and register the redirect URI:
   在开放平台创建应用：<https://developer.dida365.com/docs#/openapi>（国内）或 <https://developer.ticktick.com/manage/>（国际版），并注册回调地址：

   ```
   http://127.0.0.1:3080/api/dsh-ticktick/oauth/callback
   ```

   (use your actual `dsh web` port, or set a custom `redirectUri` — it must match exactly.)
   （按你实际的 `dsh web` 端口填写，或自定义 `redirectUri`——必须与注册的完全一致。）

2. Give the plugin your `client_id` / `client_secret`, either in the settings panel (Settings → TickTick) or by asking the agent:
   把 `client_id` / `client_secret` 交给插件，可在设置面板（设置 → TickTick）填写，或直接让 agent 配置：

   ```text
   帮我配置滴答清单，client_id 是 xxx，client_secret 是 yyy，区域用国内版 Dida365
   ```

   The agent calls `ticktick_config` and persists the credentials.
   agent 会调用 `ticktick_config` 持久化凭据。

3. Authorize: click **开始授权** in the panel (or `ticktick_oauth_start`) and log in. The callback completes automatically; if it doesn't, paste the code back and call `ticktick_oauth_finish`.
   授权：在面板点「开始授权」（或 `ticktick_oauth_start`）并登录。回调会自动完成；若未自动完成，把 code 粘贴回来并调用 `ticktick_oauth_finish`。

From then on / 之后即可：

```text
把今天滴答清单里没做完的任务同步给我          → ticktick_sync (pull)
帮我把这些任务同步到滴答清单：买牛奶、写周报   → ticktick_sync (push, dedupes/去重)
明天下午3点提醒我开会，加到「工作」清单       → ticktick_add
```

> The `client_secret` and OAuth tokens are credentials: anyone holding them can read and change your tasks. They stay in `~/.dsh/dsh-ticktick.json` (mode `0600`); use `ticktick_config(reset: true)` to clear them if they leak.
> `client_secret` 与 OAuth 令牌都是凭据：持有者可以读取和修改你的任务。它们存放在 `~/.dsh/dsh-ticktick.json`（权限 0600）；如泄露可用 `ticktick_config(reset: true)` 清除。

## API surface / 工具一览

| Tool 工具 | Purpose 用途 |
| --- | --- |
| `ticktick_status` | connection & authorization status / 连接与授权状态 |
| `ticktick_config` | set / clear `clientId`, `clientSecret`, `region` (`cn`/`intl`), `redirectUri` / 设置、清除 `clientId`、`clientSecret`、`region`、`redirectUri` |
| `ticktick_oauth_start` | build the authorize URL / 生成授权链接 |
| `ticktick_oauth_finish` | exchange a pasted `code` / redirect URL for tokens / 用粘贴的 `code` 或回调 URL 换取令牌 |
| `ticktick_lists` | list all lists (id + name) / 列出所有清单（id + 名称） |
| `ticktick_tasks` | pull tasks (by list, completed flag, limit) / 拉取任务（按清单、已完成、条数限制） |
| `ticktick_add` | create tasks / 创建任务 |
| `ticktick_update` | update a task / 更新任务 |
| `ticktick_complete` | complete a task / 完成任务 |
| `ticktick_delete` | delete a task / 删除任务 |
| `ticktick_sync` | pull summary / push with title dedupe / 拉取汇总、按标题去重推送 |

## Notes / 说明

- Uses Node's built-in `fetch` (Node 22+) and `crypto` — zero runtime dependencies.
  使用 Node 内置 `fetch`（Node 22+）与 `crypto`——零运行时依赖。
- The OAuth callback route is loopback-only and verifies the OAuth `state`; the remaining `/api/dsh-ticktick/*` routes are loopback + same-origin only.
  OAuth 回调路由仅限本机回环且校验 OAuth `state`；其余 `/api/dsh-ticktick/*` 路由仅限本机回环 + 同源。
- Not covered by the open API: smart-list filters and time-triggered reminders (`reminders`/`repeatFlag` are passed through when present, but not modeled as tool parameters).
  开放 API 未覆盖：智能清单筛选与定时提醒（`reminders`/`repeatFlag` 传入时会透传，但未建模为工具参数）。
- The web settings panel talks to the host through the loopback-only `/api/dsh-ticktick` route family.
  Web 设置面板通过仅限回环的 `/api/dsh-ticktick` 路由族与宿主通信。

## License

MIT
