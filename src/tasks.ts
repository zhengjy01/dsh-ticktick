/**
 * dsh-ticktick — task payload builders: date normalization, priority
 * mapping, and project-name resolution. Pure helpers shared by the tools
 * and the HTTP routes.
 */

import type { TickTickTask, TickTickTaskPayload } from './api.ts'
import { INBOX_PROJECT } from './api.ts'
import { ALLOWED_TAGS, escapeHashes, guardTags } from './sanitize.ts'

/** Priority aliases accepted from the agent (TickTick numeric scale 0-5). */
export const PRIORITY_MAP: Record<string, number> = {
  none: 0,
  low: 1,
  medium: 3,
  high: 5,
}

/** Map an input priority (number 0-5 or alias string) to a TickTick number. */
export function normalizePriority(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const key = value.trim().toLowerCase()
    if (key in PRIORITY_MAP) return PRIORITY_MAP[key]
    const numeric = Number(key)
    if (Number.isFinite(numeric)) return numeric
  }
  return undefined
}

/**
 * Normalize a due/start date into TickTick's `yyyy-MM-dd'T'HH:mm:ssZ` shape.
 * Accepts full ISO 8601 (with or without offset; no offset means local),
 * or a bare `YYYY-MM-DD` (interpreted as an all-day date at local
 * midnight). Returns '' when unparseable.
 */
export function normalizeDate(value: string | undefined): string {
  if (value === undefined) return ''
  const raw = value.trim()
  if (raw === '') return ''
  // Bare date: all-day, local midnight.
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const local = new Date(raw + 'T00:00:00')
    if (Number.isNaN(local.getTime())) return ''
    return formatTickTick(local)
  }
  const date = new Date(raw)
  if (Number.isNaN(date.getTime())) return ''
  // An explicit Z/offset is kept as-is; an offset-less ISO string is
  // treated as local time by Date, so formatTickTick re-applies the zone.
  return formatTickTick(date)
}

/** Format a Date into `yyyy-MM-dd'T'HH:mm:ss±HHMM` (TickTick style). */
export function formatTickTick(date: Date): string {
  const pad = (n: number, width = 2): string => String(n).padStart(width, '0')
  const offsetMinutes = -date.getTimezoneOffset()
  const sign = offsetMinutes >= 0 ? '+' : '-'
  const abs = Math.abs(offsetMinutes)
  const local =
    date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) +
    'T' + pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds())
  return local + sign + pad(Math.floor(abs / 60)) + pad(abs % 60)
}

/** Local IANA time zone of the host (used as the task default). */
export function localTimeZone(): string {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
    return zone !== undefined && zone !== '' ? zone : 'Asia/Shanghai'
  } catch {
    return 'Asia/Shanghai'
  }
}

/**
 * Build the POST /task payload from loose agent input.
 * @param input - accepted keys: title, content, projectId, projectName,
 * dueDate, startDate, isAllDay, priority, tags, timeZone.
 * @param projects - current project list (for projectName resolution).
 * @returns the payload plus any resolution error message.
 */
export function buildTaskPayload(
  input: Record<string, unknown>,
  projects: { id: string; name: string }[],
  allowedTags: readonly string[] = ALLOWED_TAGS,
): { payload: TickTickTaskPayload; error?: string; warnings?: string[] } {
  const payload: TickTickTaskPayload = {}
  const warnings: string[] = []
  // 井号归一化：任何形式的井号 → 全角 ＃ + 一个空格（否则滴答会解析成标签）。
  const title = escapeHashes(typeof input.title === 'string' ? input.title.trim() : '').trim()
  if (title === '') return { payload, error: '任务标题（title）不能为空' }

  payload.title = title
  if (typeof input.content === 'string' && input.content.trim() !== '') {
    payload.content = escapeHashes(input.content)
  }

  // Project: explicit id wins, else name lookup. The Inbox is not part of
  // GET /project, so `inbox` / `收集箱` resolves to its canonical id.
  const projectId = typeof input.projectId === 'string' ? input.projectId.trim() : ''
  const projectName = typeof input.projectName === 'string' ? input.projectName.trim() : ''
  if (projectId !== '') {
    payload.projectId = projectId
  } else if (projectName !== '') {
    const lower = projectName.toLowerCase()
    if (lower === INBOX_PROJECT.name || lower === INBOX_PROJECT.id) {
      payload.projectId = INBOX_PROJECT.id
    } else {
      const match = projects.find((p) => p.name.toLowerCase() === lower)
      if (match === undefined) {
        const names = [...projects.map((p) => p.name), INBOX_PROJECT.name].join('、') || '（无）'
        return { payload, error: `找不到名为「${projectName}」的清单。现有清单：${names}` }
      }
      payload.projectId = match.id
    }
  }

  const dueDate = normalizeDate(typeof input.dueDate === 'string' ? input.dueDate : undefined)
  const startDate = normalizeDate(typeof input.startDate === 'string' ? input.startDate : undefined)
  if (dueDate !== '') payload.dueDate = dueDate
  if (startDate !== '') payload.startDate = startDate

  if (typeof input.isAllDay === 'boolean') {
    payload.isAllDay = input.isAllDay
  } else if (dueDate !== '' && /T00:00:00/.test(dueDate) && startDate === '') {
    // A bare YYYY-MM-DD due date implies an all-day task.
    payload.isAllDay = true
  }

  const priority = normalizePriority(input.priority)
  if (priority !== undefined && priority >= 0 && priority <= 5) payload.priority = priority

  if (Array.isArray(input.tags)) {
    // 标签硬护栏：只允许 ai（2026-09-11 规则）。其余一律丢弃并记 warning。
    const guarded = guardTags(input.tags, allowedTags)
    payload.tags = guarded.tags
    if (guarded.dropped.length > 0) {
      warnings.push('⚠️ 已丢弃非 ai 标签：' + guarded.dropped.join('、') + '（只允许 ' + allowedTags.join('、') + '）')
    }
  }

  payload.timeZone = typeof input.timeZone === 'string' && input.timeZone.trim() !== ''
    ? input.timeZone.trim()
    : localTimeZone()

  return warnings.length > 0 ? { payload, warnings } : { payload }
}

/** Flatten an aggregate response's task list (may be missing entirely). */
export function tasksFromAggregate(data: { tasks?: TickTickTask[] }): TickTickTask[] {
  return Array.isArray(data.tasks) ? data.tasks : []
}
