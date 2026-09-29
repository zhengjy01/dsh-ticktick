/**
 * dsh-ticktick — 滴答清单写入净化：文本井号归一化 + 标签硬护栏。
 *
 * 这是**所有写入路径唯一共用的净化层**（2026-09-21 定稿）：
 *   - 模型工具：ticktick_add / ticktick_sync(push) / ticktick_update
 *   - 面板 loopback 路由：POST /api/dsh-ticktick/tasks
 *   - API 客户端兜底：TickTickApi.createTask / updateTask
 *   - 延迟同步脚本（~/.dsh/scripts/ticktick-pending.mjs）也导入本模块
 *     （`dsh-ticktick/sanitize`）在 stage 与 flush 两处调用。
 *
 * 背景（实测）：滴答清单会把任务标题/描述里「井号紧跟文字」的形式自动解析
 * 成任务标签 —— **半角 `#词` 与全角 `＃词` 都会被吃掉**；只有「井号 + 一个
 * 空格」不会。误建的标签一旦创建就挂在任务上，改内容不会自动消失。
 * 因此写入前必须：任何形式的井号 → 全角 `＃` + **恰好一个空格**。
 *
 * 标签护栏：AI 生成任务只允许 `ai` 一个标签（2026-09-11 用户定稿）。写入前
 * 发现其它标签一律丢弃并给出 warning，绝不静默写入。
 */

/** 允许的标签（大小写不敏感，统一写成规范拼写）。 */
export const ALLOWED_TAGS: readonly string[] = ['ai']

/** 判定一个字符是否为井号（半角 U+0023 / 全角 U+FF03）。 */
const HASH_RE = /[#＃]/

/**
 * 把任意文本里的井号统一成「全角 ＃ + 一个空格」。
 *
 * 四种样例（见 tests/sanitize.mjs 的验证记录）：
 *   半角紧贴 `#91`   → `＃ 91`
 *   全角紧贴 `＃91`  → `＃ 91`
 *   已有空格 `＃ 91` → `＃ 91`（幂等）
 *   连续多个 `## 91 #92` → `＃ ＃ 91 ＃ 92`
 */
export function escapeHashes(value: unknown): string {
  return String(value === null || value === undefined ? '' : value)
    .replace(/#/g, '＃ ')
    .replace(/＃[ \t]*/g, '＃ ')
}

/** 文本里是否还有「井号紧跟非空白」的紧贴形式（用于自检/测试）。 */
export function hasTightHash(value: unknown): boolean {
  const text = String(value === null || value === undefined ? '' : value)
  for (let i = 0; i < text.length; i++) {
    if (!HASH_RE.test(text[i])) continue
    const next = text[i + 1]
    if (next !== undefined && next !== ' ' && next !== '\t' && next !== '\n' && next !== '\r' && !HASH_RE.test(next)) {
      return true
    }
  }
  return false
}

/** 标签护栏结果。 */
export interface TagGuardResult {
  /** 过滤后的标签；输入不是数组时为 undefined（调用方可据此保持原标签不动）。 */
  tags: string[] | undefined
  /** 因不在允许集合里而被丢弃的标签。 */
  dropped: string[]
}

/**
 * 过滤标签数组，只保留允许集合里的标签（大小写不敏感，规范拼写优先）。
 * 非数组输入返回 `tags: undefined`，让 update 路径可以保持既有标签不变。
 */
export function guardTags(input: unknown, allowed: readonly string[] = ALLOWED_TAGS): TagGuardResult {
  if (!Array.isArray(input)) return { tags: undefined, dropped: [] }
  const kept: string[] = []
  const dropped: string[] = []
  for (const raw of input) {
    const tag = String(raw).trim()
    if (tag === '') continue
    const match = allowed.find((candidate) => candidate.toLowerCase() === tag.toLowerCase())
    if (match === undefined) {
      dropped.push(tag)
    } else if (!kept.includes(match)) {
      kept.push(match)
    }
  }
  return { tags: kept, dropped }
}

/** 一条被净化后的任务字段 + 护栏产生的 warning。 */
export interface SanitizedTask {
  title: string
  content: string | undefined
  tags: string[] | undefined
  warnings: string[]
}

/** 对单个任务的 title/content/tags 做归一化与护栏；tags 非数组时保持 undefined。 */
export function sanitizeTask(
  input: { title?: unknown; content?: unknown; tags?: unknown },
  allowed: readonly string[] = ALLOWED_TAGS,
): SanitizedTask {
  const warnings: string[] = []
  const title = escapeHashes(input.title).trim()
  const content = typeof input.content === 'string' ? escapeHashes(input.content) : undefined
  const guarded = guardTags(input.tags, allowed)
  if (guarded.dropped.length > 0) {
    warnings.push('⚠️ 已丢弃非 ai 标签：' + guarded.dropped.join('、') + '（只允许 ' + allowed.join('、') + '）')
  }
  return { title, content, tags: guarded.tags, warnings }
}
