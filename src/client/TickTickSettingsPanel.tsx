/**
 * TickTick settings panel — rendered inside the web settings page
 * (settings.section entry). Connection setup (region, client id/secret,
 * redirect URI), the OAuth authorize flow (popup + manual code paste +
 * token refresh), a quick-add box, and the current incomplete tasks with
 * one-click complete. Plain React, inline styles only.
 */
import { useCallback, useEffect, useState } from 'react'
import { TickTickApi, type TickTickConfigView, type TickTickList, type TickTickPanelTask } from './api.ts'

/** Module-level API client (stateless; the component closes over it). */
const api = new TickTickApi()

/** One shared style sheet (kept tiny and theme-agnostic). */
const s = {
  card: {
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
    maxWidth: '620px',
    padding: '14px 16px',
    borderRadius: '10px',
    border: '1px solid rgba(128,128,128,0.3)',
    fontSize: '13px',
    color: 'inherit',
  } as const,
  title: { fontWeight: 600, fontSize: '13px', margin: 0 } as const,
  status: { fontSize: '12px', opacity: 0.85 } as const,
  statusWarn: { fontSize: '12px', opacity: 0.9, color: '#c9763a' } as const,
  row: { display: 'flex', gap: '6px', alignItems: 'center' } as const,
  input: {
    width: '100%',
    boxSizing: 'border-box',
    padding: '5px 8px',
    borderRadius: '6px',
    border: '1px solid rgba(128,128,128,0.35)',
    background: 'rgba(128,128,128,0.08)',
    color: 'inherit',
    fontSize: '12px',
  } as const,
  select: {
    padding: '4px 6px',
    borderRadius: '6px',
    border: '1px solid rgba(128,128,128,0.35)',
    background: 'rgba(128,128,128,0.08)',
    color: 'inherit',
    fontSize: '12px',
  } as const,
  flex: { flex: 1 } as const,
  button: {
    padding: '4px 10px',
    borderRadius: '6px',
    cursor: 'pointer',
    border: '1px solid rgba(128,128,128,0.4)',
    background: 'rgba(128,128,128,0.14)',
    color: 'inherit',
    fontSize: '12px',
    whiteSpace: 'nowrap',
  } as const,
  msg: { fontSize: '12px', whiteSpace: 'pre-wrap', wordBreak: 'break-all', opacity: 0.9 } as const,
  taskRow: {
    display: 'flex',
    gap: '8px',
    alignItems: 'center',
    fontSize: '12px',
    padding: '3px 0',
    borderBottom: '1px solid rgba(128,128,128,0.12)',
  } as const,
  taskTitle: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } as const,
  taskMeta: { opacity: 0.7, fontSize: '11px', whiteSpace: 'nowrap' } as const,
  hint: { fontSize: '11px', opacity: 0.75, lineHeight: 1.6 } as const,
}

/** Status line for the current config view. */
function statusText(view: TickTickConfigView | null): string {
  if (view === null) return '加载中…'
  if (!view.configured) return '未配置 — 在 developer.dida365.com（或 developer.ticktick.com）创建应用，填入 client_id / client_secret 后开始授权。'
  if (!view.authorized) return '凭据已保存（client_id ' + view.clientIdMasked + '），尚未授权 — 点击「开始授权」并登录滴答清单。'
  return '已授权 · 区域 ' + view.region + ' · 令牌更新于 ' + view.tokenUpdatedAt
}

/** Compact due label for the task list. */
function dueLabel(dueDate: string | undefined): string {
  if (dueDate === undefined || dueDate === '') return ''
  const date = new Date(dueDate)
  if (Number.isNaN(date.getTime())) return dueDate
  const diff = date.getTime() - Date.now()
  const day = 24 * 60 * 60 * 1000
  if (diff < 0) return '已逾期'
  if (diff < day) return '今天'
  if (diff < 2 * day) return '明天'
  return (date.getMonth() + 1) + '/' + date.getDate()
}

/** The settings panel component. */
export function TickTickSettingsPanel(): JSX.Element {
  const [view, setView] = useState<TickTickConfigView | null>(null)
  const [region, setRegion] = useState('cn')
  const [clientId, setClientId] = useState('')
  const [clientSecret, setClientSecret] = useState('')
  const [redirectUri, setRedirectUri] = useState('')
  const [code, setCode] = useState('')
  const [lists, setLists] = useState<TickTickList[]>([])
  const [archived, setArchived] = useState<TickTickList[]>([])
  const [tasks, setTasks] = useState<TickTickPanelTask[]>([])
  const [quickTitle, setQuickTitle] = useState('')
  const [quickList, setQuickList] = useState('')
  const [quickDate, setQuickDate] = useState('')
  const [quickPriority, setQuickPriority] = useState('none')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')

  const refreshConfig = useCallback(async () => {
    try {
      const next = await api.getConfig()
      setView(next)
      setRegion(next.region)
      setRedirectUri(next.redirectUri)
    } catch (error) {
      setMsg('读取配置失败: ' + String(error instanceof Error ? error.message : error))
    }
  }, [])

  /** Reload tasks and lists once authorized. */
  const refreshData = useCallback(async () => {
    const current = view
    if (current === null || !current.authorized) return
    try {
      const [listResult, taskResult] = await Promise.all([api.lists(), api.tasks('', false)])
      if (listResult.ok && listResult.lists !== undefined) {
        setLists(listResult.lists)
        setArchived(listResult.archivedLists ?? [])
        if (quickList === '') setQuickList(listResult.lists[0]?.id ?? '')
      }
      if (taskResult.ok && taskResult.tasks !== undefined) setTasks(taskResult.tasks)
    } catch (error) {
      setMsg('加载任务失败: ' + String(error instanceof Error ? error.message : error))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, quickList])

  useEffect(() => { void refreshConfig() }, [refreshConfig])

  useEffect(() => { void refreshData() }, [refreshData])

  // Reload tasks when the tab regains focus (authorize popup may have closed).
  useEffect(() => {
    const onFocus = (): void => { void refreshData() }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [refreshData])

  /** Run one async panel action with busy/message bookkeeping. */
  const run = async (action: () => Promise<{ message: string } | void>): Promise<void> => {
    setBusy(true)
    setMsg('')
    try {
      const result = await action()
      if (result !== undefined) setMsg(result.message)
    } catch (error) {
      setMsg('操作失败: ' + String(error instanceof Error ? error.message : error))
    } finally {
      setBusy(false)
    }
  }

  const save = (): void => {
    void run(async () => {
      const next = await api.setConfig({ region, clientId, clientSecret, redirectUri })
      setView(next)
      return { message: next.configured ? '凭据已保存，可开始授权。' : '配置已清除。' }
    })
  }

  const clear = (): void => {
    void run(async () => {
      const next = await api.setConfig({ reset: true })
      setView(next)
      setClientId('')
      setClientSecret('')
      return { message: '凭据与令牌已清除。' }
    })
  }

  const authorize = (): void => {
    void run(async () => {
      const result = await api.oauthStart()
      window.open(result.authorizeUrl, '_blank', 'noopener')
      return {
        message: '已在新标签页打开滴答清单授权页。授权完成后会自动跳回本机回调；若停留在回调地址，复制地址栏 URL（或其中的 code）粘贴到下方完成。',
      }
    })
  }

  const finish = (): void => {
    void run(async () => {
      const result = await api.oauthFinish(code, '')
      setView(result.view)
      setCode('')
      if (result.ok) {
        await refreshData()
      }
      return { message: (result.ok ? '[ok] ' : '[failed] ') + result.message }
    })
  }

  const refreshTokens = (): void => {
    void run(async () => {
      const result = await api.oauthRefresh()
      setView(result.view)
      return { message: (result.ok ? '[ok] ' : '[failed] ') + result.message }
    })
  }

  const quickAdd = (): void => {
    void run(async () => {
      const input: Record<string, unknown> = { title: quickTitle, projectId: quickList, priority: quickPriority }
      if (quickDate !== '') input.dueDate = quickDate
      const result = await api.addTask(input)
      if (result.ok) {
        setQuickTitle('')
        setQuickDate('')
        await refreshData()
      }
      return { message: result.ok ? (result.message ?? '已创建') : ('[failed] ' + (result.error ?? '')) }
    })
  }

  const complete = (taskId: string, projectId: string): void => {
    void run(async () => {
      const result = await api.completeTask(taskId, projectId)
      if (result.ok) await refreshData()
      return { message: result.ok ? '已完成。' : ('[failed] ' + (result.error ?? '')) }
    })
  }

  const authorized = Boolean(view && view.authorized)
  const configured = Boolean(view && view.configured)

  return (
    <div style={s.card}>
      <p style={s.title}>TickTick 滴答清单</p>
      <div style={authorized ? s.status : s.statusWarn}>{statusText(view)}</div>

      <div style={s.row}>
        <select style={s.select} value={region} onChange={(event) => setRegion(event.target.value)} disabled={busy}>
          <option value="cn">Dida365（国内）</option>
          <option value="intl">TickTick（国际版）</option>
        </select>
        <span style={s.hint}>开放平台：developer.dida365.com / developer.ticktick.com</span>
      </div>

      <input
        style={s.input}
        placeholder="client_id"
        value={clientId}
        onChange={(event) => setClientId(event.target.value)}
      />
      <input
        style={s.input}
        type="password"
        placeholder="client_secret"
        value={clientSecret}
        onChange={(event) => setClientSecret(event.target.value)}
      />
      <input
        style={s.input}
        placeholder="redirectUri（需与开放平台注册的一致，默认 http://127.0.0.1:3080/api/dsh-ticktick/oauth/callback）"
        value={redirectUri}
        onChange={(event) => setRedirectUri(event.target.value)}
      />

      <div style={s.row}>
        <button style={s.button} onClick={save} disabled={busy}>保存凭据</button>
        <button style={s.button} onClick={clear} disabled={busy || !configured}>清除</button>
        <button style={s.button} onClick={authorize} disabled={busy || !configured}>开始授权</button>
        <button style={s.button} onClick={refreshTokens} disabled={busy || !authorized}>刷新令牌</button>
      </div>

      {configured && (
        <div style={s.row}>
          <input
            style={{ ...s.input, ...s.flex }}
            placeholder="授权后若未自动完成，粘贴回调地址或 code"
            value={code}
            onChange={(event) => setCode(event.target.value)}
          />
          <button style={s.button} onClick={finish} disabled={busy || code.trim() === ''}>完成授权</button>
        </div>
      )}

      {authorized && (
        <>
          <div style={s.row}>
            <input
              style={{ ...s.input, ...s.flex }}
              placeholder="任务标题（如：写周报）"
              value={quickTitle}
              onChange={(event) => setQuickTitle(event.target.value)}
            />
            <select style={s.select} value={quickList} onChange={(event) => setQuickList(event.target.value)}>
              {lists.length === 0 && <option value="">（无清单）</option>}
              {lists.map((list) => <option key={list.id} value={list.id}>{list.name}</option>)}
              {archived.length > 0 && (
                <optgroup label={'已归档（' + archived.length + '）'}>
                  {archived.map((list) => <option key={list.id} value={list.id}>{list.name}</option>)}
                </optgroup>
              )}
            </select>
            <input
              style={s.input}
              type="date"
              value={quickDate}
              onChange={(event) => setQuickDate(event.target.value)}
            />
            <select style={s.select} value={quickPriority} onChange={(event) => setQuickPriority(event.target.value)}>
              <option value="none">无</option>
              <option value="low">低</option>
              <option value="medium">中</option>
              <option value="high">高</option>
            </select>
            <button style={s.button} onClick={quickAdd} disabled={busy || quickTitle.trim() === ''}>添加</button>
          </div>

          <div style={s.hint}>未完成任务（{tasks.length}）：</div>
          <div>
            {tasks.length === 0 && <div style={s.hint}>（无）</div>}
            {tasks.map((task) => (
              <div key={task.id} style={s.taskRow}>
                <button
                  style={{ ...s.button, padding: '1px 8px' }}
                  onClick={() => complete(task.id, task.projectId)}
                  disabled={busy}
                >
                  完成
                </button>
                <span style={s.taskTitle} title={task.title}>{task.title}</span>
                <span style={s.taskMeta}>{task.projectName}</span>
                {task.dueDate !== undefined && <span style={s.taskMeta}>{dueLabel(task.dueDate)}</span>}
              </div>
            ))}
          </div>
        </>
      )}

      {msg !== '' && <div style={s.msg}>{msg}</div>}
    </div>
  )
}
