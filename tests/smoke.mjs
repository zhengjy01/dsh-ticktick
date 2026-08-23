/**
 * dsh-ticktick smoke tests — run against the built lib/ with a mocked
 * global fetch. Covers: module surface, plugin apply (tools/routes/prompt
 * section), credential store persistence + permissions, OAuth authorize
 * URL / code exchange / refresh, the API client's 401 auto-refresh, task
 * payload builders, and the tool layer (status, add, sync push dedupe,
 * sync pull).
 *
 * Usage: node tests/smoke.mjs
 */

import assert from 'node:assert/strict'
import { readFile, stat, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const LIB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'index.js')
const mod = await import(LIB)

let passed = 0
let failed = 0

async function test(name, fn) {
  try {
    await fn()
    passed++
    console.log('  \u2713', name)
  } catch (err) {
    failed++
    console.error('  \u2717', name)
    console.error('    ', err && err.message ? err.message : err)
  }
}

/** JSON response helper. */
function json(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(data),
  }
}

/** Route table for the mocked fetch. */
function installFetch(routes) {
  const calls = []
  const original = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const key = String(url) + '|' + (init?.method ?? 'GET')
    calls.push({ url: String(url), method: init?.method ?? 'GET', body: init?.body ?? null, headers: init?.headers ?? {} })
    const handler = routes[key]
    if (handler === undefined) throw new Error('unexpected fetch: ' + key)
    return handler(init)
  }
  return {
    calls,
    restore() { globalThis.fetch = original },
  }
}

/** Fresh store on a temp config path. */
async function freshStore() {
  const dir = await mkdtemp(path.join(tmpdir(), 'dsh-ticktick-test-'))
  const file = path.join(dir, 'config.json')
  process.env.DSH_TICKTICK_CONFIG = file
  return { dir, file }
}

const TOKEN_RESPONSE = {
  access_token: 'access-1',
  refresh_token: 'refresh-1',
  scope: 'tasks:read tasks:write',
}

console.log('dsh-ticktick smoke tests\n')

console.log('[module surface]')
await test('exports name/apply/TICKTICK_API', () => {
  assert.equal(mod.name, 'ticktick')
  assert.equal(typeof mod.apply, 'function')
  assert.equal(mod.TICKTICK_API.config, '/api/dsh-ticktick/config')
  assert.equal(mod.TICKTICK_API.oauthCallback, '/api/dsh-ticktick/oauth/callback')
})

await test('apply registers 11 tools, 8 routes, 1 prompt section', () => {
  const registered = { tools: [], routes: [], sections: [] }
  const ctx = {
    tools: { register: (tool) => { registered.tools.push(tool); return () => {} } },
    webServer: { register: (route) => { registered.routes.push(route); return () => {} } },
    systemPrompt: { section: (section) => { registered.sections.push(section); return () => {} } },
    effect: (fn) => { const dispose = fn(); return () => { dispose() } },
  }
  mod.apply(ctx, {})
  const names = registered.tools.map((t) => t.name ?? t.definition?.name).sort()
  assert.deepEqual(names, [
    'ticktick_add', 'ticktick_complete', 'ticktick_config', 'ticktick_delete',
    'ticktick_lists', 'ticktick_oauth_finish', 'ticktick_oauth_start',
    'ticktick_status', 'ticktick_sync', 'ticktick_tasks', 'ticktick_update',
  ])
  assert.equal(registered.routes.length, 8)
  assert.equal(registered.sections.length, 1)
  assert.equal(registered.sections[0].name, 'plugin:dsh-ticktick')
})

console.log('[store]')
await test('persists credentials with mode 0600, view hides secrets', async () => {
  const { dir, file } = await freshStore()
  try {
    const store = new mod.TickTickStore()
    const view = await store.patch({ region: 'cn', clientId: 'cid-1234567890', clientSecret: 'secret-abcdef', redirectUri: 'http://127.0.0.1:3080/api/dsh-ticktick/oauth/callback' })
    assert.equal(view.configured, true)
    assert.equal(view.clientIdMasked.includes('cid-'), true)
    assert.equal(view.clientIdMasked.includes('1234567890'), false)
    const raw = JSON.parse(await readFile(file, 'utf8'))
    assert.equal(raw.clientSecret, 'secret-abcdef')
    const mode = (await stat(file)).mode & 0o777
    assert.equal(mode, 0o600)
    const fresh = new mod.TickTickStore()
    const reloaded = await fresh.load()
    assert.equal(reloaded.clientId, 'cid-1234567890')
    const view2 = await fresh.view()
    assert.equal(view2.authorized, false)
    await fresh.patch({ reset: true })
    assert.equal((await fresh.view()).configured, false)
  } finally {
    delete process.env.DSH_TICKTICK_CONFIG
    await rm(dir, { recursive: true, force: true })
  }
})

console.log('[oauth]')
await test('authorize URL carries client_id/scope/state/redirect_uri', async () => {
  const { dir } = await freshStore()
  try {
    const store = new mod.TickTickStore()
    await store.patch({ clientId: 'cid', clientSecret: 'cs', region: 'cn' })
    const flow = new mod.OAuthFlow()
    const { authorizeUrl, state } = await flow.begin(store)
    const url = new URL(authorizeUrl)
    assert.equal(url.origin, 'https://dida365.com')
    assert.equal(url.pathname, '/oauth/authorize')
    assert.equal(url.searchParams.get('client_id'), 'cid')
    assert.equal(url.searchParams.get('response_type'), 'code')
    assert.equal(url.searchParams.get('scope'), 'tasks:read tasks:write')
    assert.equal(url.searchParams.get('state'), state)
    assert.equal(flow.consume(state), true)
    assert.equal(flow.consume(state), false)
  } finally {
    delete process.env.DSH_TICKTICK_CONFIG
    await rm(dir, { recursive: true, force: true })
  }
})

await test('code exchange posts form and persists tokens', async () => {
  const { dir } = await freshStore()
  const mock = installFetch({
    'https://dida365.com/oauth/token|POST': () => json(TOKEN_RESPONSE),
  })
  try {
    const store = new mod.TickTickStore()
    await store.patch({ clientId: 'cid', clientSecret: 'cs', region: 'cn' })
    const result = await mod.exchangeCode(store, 'the-code')
    assert.equal(result.ok, true)
    const call = mock.calls[0]
    assert.equal(call.method, 'POST')
    assert.equal(call.body.includes('grant_type=authorization_code'), true)
    assert.equal(call.body.includes('code=the-code'), true)
    assert.equal(call.body.includes('client_id=cid'), true)
    const cfg = await store.load()
    assert.equal(cfg.accessToken, 'access-1')
    assert.equal(cfg.refreshToken, 'refresh-1')
    assert.equal((await store.view()).authorized, true)
  } finally {
    mock.restore()
    delete process.env.DSH_TICKTICK_CONFIG
    await rm(dir, { recursive: true, force: true })
  }
})

await test('token refresh posts grant_type=refresh_token', async () => {
  const { dir } = await freshStore()
  const mock = installFetch({
    'https://dida365.com/oauth/token|POST': () => json({ ...TOKEN_RESPONSE, access_token: 'access-2' }),
  })
  try {
    const store = new mod.TickTickStore()
    await store.patch({ clientId: 'cid', clientSecret: 'cs', region: 'cn' })
    await store.save({ ...(await store.load()), accessToken: 'access-1', refreshToken: 'refresh-1' })
    const result = await mod.refreshTokens(store)
    assert.equal(result.ok, true)
    assert.equal(mock.calls[0].body.includes('grant_type=refresh_token'), true)
    assert.equal((await store.load()).accessToken, 'access-2')
  } finally {
    mock.restore()
    delete process.env.DSH_TICKTICK_CONFIG
    await rm(dir, { recursive: true, force: true })
  }
})

console.log('[api client]')
await test('401 triggers one auto-refresh then retries successfully', async () => {
  const { dir } = await freshStore()
  let tokenCalls = 0
  let projectCalls = 0
  const mock = installFetch({
    'https://api.dida365.com/open/v1/project|GET': () => {
      projectCalls++
      if (projectCalls === 1) return json({ error: 'unauthorized' }, 401)
      return json([{ id: 'p1', name: '工作' }])
    },
    'https://dida365.com/oauth/token|POST': () => {
      tokenCalls++
      return json({ ...TOKEN_RESPONSE, access_token: 'access-new' })
    },
  })
  try {
    const store = new mod.TickTickStore()
    await store.patch({ clientId: 'cid', clientSecret: 'cs' })
    await store.save({ ...(await store.load()), accessToken: 'access-old', refreshToken: 'refresh-1' })
    const api = new mod.TickTickApi(store)
    const projects = await api.getProjects()
    assert.equal(projects.length, 1)
    assert.equal(projects[0].name, '工作')
    assert.equal(projectCalls, 2)
    assert.equal(tokenCalls, 1)
    assert.equal((await store.load()).accessToken, 'access-new')
    const projectFetchCalls = mock.calls.filter((c) => c.url.includes('/project'))
    assert.equal(projectFetchCalls[0].headers.Authorization, 'Bearer access-old')
    assert.equal(projectFetchCalls[projectFetchCalls.length - 1].headers.Authorization, 'Bearer access-new')
  } finally {
    mock.restore()
    delete process.env.DSH_TICKTICK_CONFIG
    await rm(dir, { recursive: true, force: true })
  }
})

await test('completed-tasks endpoint tolerates empty body and wrapped shapes', async () => {
  const { dir } = await freshStore()
  const mock = installFetch({
    'https://api.dida365.com/open/v1/project|GET': () => json([{ id: 'p1', name: '工作' }, { id: 'p2', name: '生活' }]),
    // The Inbox is pulled alongside the open lists (it is not in GET /project).
    'https://api.dida365.com/open/v1/project/inbox/task/completed|GET': () => json({ tasks: [{ id: 't0', title: '收集箱已完成' }] }),
    // p1 completed: HTTP 200 with an EMPTY body (the real-world case).
    'https://api.dida365.com/open/v1/project/p1/task/completed|GET': () => ({ ok: true, status: 200, text: async () => '' }),
    // p2 completed: object wrapping a tasks array.
    'https://api.dida365.com/open/v1/project/p2/task/completed|GET': () => json({ tasks: [{ id: 't2', title: '买菜' }] }),
  })
  try {
    const store = new mod.TickTickStore()
    await store.patch({ clientId: 'cid', clientSecret: 'cs' })
    await store.save({ ...(await store.load()), accessToken: 'access-1', refreshToken: 'refresh-1' })
    const api = new mod.TickTickApi(store)
    const flow = new mod.OAuthFlow()
    // API layer: empty body → [], wrapped object → extracted.
    assert.deepEqual(await api.getCompletedTasks('p1'), [])
    assert.equal((await api.getCompletedTasks('p2')).length, 1)
    // Tool layer: completed pull across all lists includes the Inbox.
    const tool = mod.ticktickTasksTool({ store, api, flow })
    const result = await tool.execute?.({ completed: true })
    assert.equal(result.ok, true)
    assert.equal(result.tasks.length, 2)
    assert.equal(result.tasks[0].title, '收集箱已完成')
    assert.equal(result.tasks[0].projectName, '收集箱')
    assert.equal(result.tasks[1].title, '买菜')
  } finally {
    mock.restore()
    delete process.env.DSH_TICKTICK_CONFIG
    await rm(dir, { recursive: true, force: true })
  }
})

await test('ticktick_lists pins the Inbox first, excludes archived lists', async () => {
  const { dir } = await freshStore()
  const mock = installFetch({
    'https://api.dida365.com/open/v1/project|GET': () => json([
      { id: 'p1', name: '工作' },
      { id: 'p2', name: '旧项目', closed: true },
    ]),
  })
  try {
    const store = new mod.TickTickStore()
    await store.patch({ clientId: 'cid', clientSecret: 'cs' })
    await store.save({ ...(await store.load()), accessToken: 'access-1', refreshToken: 'refresh-1' })
    const api = new mod.TickTickApi(store)
    const flow = new mod.OAuthFlow()
    const tool = mod.ticktickListsTool({ store, api, flow })
    const result = await tool.execute?.({}) ?? await tool.handler?.({})
    assert.equal(result.ok, true)
    assert.equal(result.lists.length, 2)
    assert.equal(result.lists[0].id, 'inbox')
    assert.equal(result.lists[0].name, '收集箱')
    assert.equal(result.lists[1].id, 'p1')
    assert.equal(result.lists.some((l) => l.id === 'p2'), false)
    assert.match(result.message, /含收集箱/)
  } finally {
    mock.restore()
    delete process.env.DSH_TICKTICK_CONFIG
    await rm(dir, { recursive: true, force: true })
  }
})

await test('/api/dsh-ticktick/lists returns inbox first, no archived lists', async () => {
  const { dir } = await freshStore()
  const mock = installFetch({
    'https://api.dida365.com/open/v1/project|GET': () => json([
      { id: 'p1', name: '工作' },
      { id: 'p2', name: '旧项目', closed: true },
    ]),
  })
  try {
    const store = new mod.TickTickStore()
    await store.patch({ clientId: 'cid', clientSecret: 'cs' })
    await store.save({ ...(await store.load()), accessToken: 'access-1', refreshToken: 'refresh-1' })
    const api = new mod.TickTickApi(store)
    const flow = new mod.OAuthFlow()
    const routes = mod.makeRoutes({ store, api, flow })
    const listsRoute = routes.find((r) => r.path === '/api/dsh-ticktick/lists')
    assert.notEqual(listsRoute, undefined)
    let body
    const res = {
      writeHead() {},
      end(payload) { body = JSON.parse(payload) },
    }
    const req = {
      method: 'GET',
      url: '/api/dsh-ticktick/lists',
      socket: { remoteAddress: '127.0.0.1' },
      headers: { host: '127.0.0.1:3080' },
    }
    await listsRoute.handler(req, res)
    assert.equal(body.ok, true)
    assert.equal(body.lists[0].id, 'inbox')
    assert.equal(body.lists[0].name, '收集箱')
    assert.equal(body.lists.length, 2)
    assert.equal(body.lists.some((l) => l.id === 'p2'), false)
    assert.equal(body.archivedLists, undefined)
  } finally {
    mock.restore()
    delete process.env.DSH_TICKTICK_CONFIG
    await rm(dir, { recursive: true, force: true })
  }
})

console.log('[task payloads]')
await test('date/priority/project-name normalization', () => {
  const { buildTaskPayload, normalizeDate, normalizePriority } = mod
  assert.equal(typeof buildTaskPayload, 'function')
  // Bare date → all-day at local midnight with local offset.
  const allDay = normalizeDate('2026-08-16')
  assert.match(allDay, /^2026-08-16T00:00:00[+-]\d{4}$/)
  // ISO with offset is preserved.
  assert.equal(normalizeDate('2026-08-16T18:00:00+08:00'), '2026-08-16T18:00:00+0800')
  // Priority aliases.
  assert.equal(normalizePriority('high'), 5)
  assert.equal(normalizePriority('low'), 1)
  assert.equal(normalizePriority(3), 3)
  // projectName resolution + all-day implication.
  const projects = [{ id: 'p1', name: '工作' }]
  const { payload, error } = buildTaskPayload({ title: '写周报', projectName: '工作', dueDate: '2026-08-16', priority: 'high' }, projects)
  assert.equal(error, undefined)
  assert.equal(payload.projectId, 'p1')
  assert.equal(payload.priority, 5)
  assert.equal(payload.isAllDay, true)
  assert.equal(payload.timeZone !== '', true)
  const missing = buildTaskPayload({ title: 'x', projectName: '不存在' }, projects)
  assert.notEqual(missing.error, undefined)
  // Inbox resolves by name/id even though it is absent from the project list.
  const inboxByName = buildTaskPayload({ title: '买牛奶', projectName: '收集箱' }, projects)
  assert.equal(inboxByName.error, undefined)
  assert.equal(inboxByName.payload.projectId, 'inbox')
  const inboxByEn = buildTaskPayload({ title: '买牛奶', projectName: 'inbox' }, projects)
  assert.equal(inboxByEn.payload.projectId, 'inbox')
  const inboxById = buildTaskPayload({ title: '买牛奶', projectId: 'inbox' }, projects)
  assert.equal(inboxById.payload.projectId, 'inbox')
})

console.log('[tools]')
await test('ticktick_status reports configured/authorized', async () => {
  const { dir } = await freshStore()
  try {
    const store = new mod.TickTickStore()
    const api = new mod.TickTickApi(store)
    const flow = new mod.OAuthFlow()
    const tool = mod.ticktickStatusTool({ store, api, flow })
    const result = await tool.execute?.({}) ?? await tool.handler?.({})
    assert.equal(result.ok, true)
    assert.match(result.message, /未配置开放平台凭据/)
    assert.equal(result.configured, false)
  } finally {
    delete process.env.DSH_TICKTICK_CONFIG
    await rm(dir, { recursive: true, force: true })
  }
})

await test('ticktick_add creates tasks through the API', async () => {
  const { dir } = await freshStore()
  const mock = installFetch({
    'https://api.dida365.com/open/v1/project|GET': () => json([{ id: 'p1', name: '工作' }]),
    'https://api.dida365.com/open/v1/task|POST': (init) => {
      const body = JSON.parse(init.body)
      return json({ id: 'task-1', title: body.title, projectId: body.projectId })
    },
  })
  try {
    const store = new mod.TickTickStore()
    await store.patch({ clientId: 'cid', clientSecret: 'cs' })
    await store.save({ ...(await store.load()), accessToken: 'access-1', refreshToken: 'refresh-1' })
    const api = new mod.TickTickApi(store)
    const flow = new mod.OAuthFlow()
    const tool = mod.ticktickAddTool({ store, api, flow })
    const result = await tool.execute?.({ tasks: [{ title: '写周报', projectName: '工作', priority: 'high' }] }) ?? await tool.handler?.({})
    assert.equal(result.ok, true)
    assert.equal(result.created.length, 1)
    assert.equal(result.created[0].id, 'task-1')
  } finally {
    mock.restore()
    delete process.env.DSH_TICKTICK_CONFIG
    await rm(dir, { recursive: true, force: true })
  }
})

await test('ticktick_sync push dedupes by title within a list', async () => {
  const { dir } = await freshStore()
  const existingTasks = [{ id: 't1', title: '已存在任务', projectId: 'p1' }]
  const mock = installFetch({
    'https://api.dida365.com/open/v1/project|GET': () => json([{ id: 'p1', name: '工作' }]),
    'https://api.dida365.com/open/v1/project/inbox/data|GET': () => json({ tasks: [] }),
    'https://api.dida365.com/open/v1/project/p1/data|GET': () => json({ tasks: existingTasks }),
    'https://api.dida365.com/open/v1/task|POST': (init) => {
      const body = JSON.parse(init.body)
      const task = { id: 'task-new', title: body.title, projectId: body.projectId }
      existingTasks.push(task)
      return json(task)
    },
  })
  try {
    const store = new mod.TickTickStore()
    await store.patch({ clientId: 'cid', clientSecret: 'cs' })
    await store.save({ ...(await store.load()), accessToken: 'access-1', refreshToken: 'refresh-1' })
    const api = new mod.TickTickApi(store)
    const flow = new mod.OAuthFlow()
    const tool = mod.ticktickSyncTool({ store, api, flow })
    const result = await tool.execute?.({
      direction: 'push',
      tasks: [
        { title: '已存在任务', projectName: '工作' },
        { title: '新任务', projectName: '工作', dueDate: '2026-08-16' },
      ],
    }) ?? await tool.handler?.({})
    assert.equal(result.ok, true)
    assert.equal(result.created.length, 1)
    assert.equal(result.skipped.length, 1)
    assert.equal(result.skipped[0].title, '已存在任务')
    assert.equal(existingTasks.length, 2)
    // Same sync again → everything skipped (idempotent).
    const again = await tool.execute?.({ direction: 'push', tasks: [{ title: '新任务', projectName: '工作' }] })
    assert.equal(again.created.length, 0)
    assert.equal(again.skipped.length, 1)
  } finally {
    mock.restore()
    delete process.env.DSH_TICKTICK_CONFIG
    await rm(dir, { recursive: true, force: true })
  }
})

await test('ticktick_sync pull groups incomplete tasks by list', async () => {
  const { dir } = await freshStore()
  const mock = installFetch({
    'https://api.dida365.com/open/v1/project|GET': () => json([{ id: 'p1', name: '工作' }, { id: 'p2', name: '生活' }]),
    'https://api.dida365.com/open/v1/project/inbox/data|GET': () => json({ tasks: [] }),
    'https://api.dida365.com/open/v1/project/p1/data|GET': () => json({ tasks: [{ id: 't1', title: '写周报', dueDate: '2026-08-16T10:00:00+0800', priority: 3 }] }),
    'https://api.dida365.com/open/v1/project/p2/data|GET': () => json({ tasks: [{ id: 't2', title: '买菜' }] }),
  })
  try {
    const store = new mod.TickTickStore()
    await store.patch({ clientId: 'cid', clientSecret: 'cs' })
    await store.save({ ...(await store.load()), accessToken: 'access-1', refreshToken: 'refresh-1' })
    const api = new mod.TickTickApi(store)
    const flow = new mod.OAuthFlow()
    const tool = mod.ticktickSyncTool({ store, api, flow })
    const result = await tool.execute?.({ direction: 'pull' }) ?? await tool.handler?.({})
    assert.equal(result.ok, true)
    assert.equal(result.pulled.length, 2)
    assert.match(result.message, /【工作】1 个/)
    assert.match(result.message, /【生活】1 个/)
  } finally {
    mock.restore()
    delete process.env.DSH_TICKTICK_CONFIG
    await rm(dir, { recursive: true, force: true })
  }
})

console.log('\n' + passed + ' passed, ' + failed + ' failed')
process.exit(failed === 0 ? 0 : 1)
