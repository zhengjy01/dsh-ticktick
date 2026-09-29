/**
 * dsh-ticktick — 井号归一化 + 标签护栏验证（2026-09-21）
 *
 * 运行：node tests/sanitize.mjs
 *
 * 四种样例（完成标准 ①）：
 *   半角紧贴  `#91`        → `＃ 91`
 *   全角紧贴  `＃91`       → `＃ 91`
 *   已有空格  `＃ 91`      → `＃ 91`（幂等）
 *   连续多个  `## 91 #92`  → `＃ ＃ 91 ＃ 92`
 * 另外验证 tags 硬护栏（完成标准 ②）：非 ai 一律丢弃。
 */

import { ALLOWED_TAGS, escapeHashes, guardTags, hasTightHash, sanitizeTask } from '../lib/sanitize.js'

let passed = 0
let failed = 0

function check(name, condition, detail = '') {
  if (condition) {
    passed++
    console.log('  ✓ ' + name)
  } else {
    failed++
    console.log('  ✗ ' + name + (detail ? ' — ' + detail : ''))
  }
}

console.log('dsh-ticktick sanitize tests\n')

console.log('[四种样例：任何形式的井号 → 全角 ＃ + 一个空格]')
const samples = [
  ['半角紧贴', '#91', '＃ 91'],
  ['全角紧贴', '＃91', '＃ 91'],
  ['已有空格', '＃ 91', '＃ 91'],
  ['连续多个', '## 91 #92', '＃ ＃ 91 ＃ 92'],
]
for (const [label, input, expected] of samples) {
  const out = escapeHashes(input)
  check(`${label}  ${input} → ${expected}`, out === expected, `实际 ${JSON.stringify(out)}`)
  check(`${label}  幂等（再洗一次不变）`, escapeHashes(out) === out)
  check(`${label}  洗完再无紧贴井号`, hasTightHash(out) === false)
}

console.log('\n[混排 / 边界]')
check('半角+全角混排', escapeHashes('已修 #111 ＃222 # 333') === '已修 ＃ 111 ＃ 222 ＃ 333')
check('井号+制表符也算空格', escapeHashes('a＃\tb') === 'a＃ b')
check('孤立井号', escapeHashes('#') === '＃ ')
check('无井号原样', escapeHashes('No.111 / PR-111') === 'No.111 / PR-111')
check('非字符串安全', escapeHashes(undefined) === '' && escapeHashes(null) === '')

console.log('\n[标签硬护栏：只允许 ai]')
check('ALLOWED_TAGS 就是 [ai]', JSON.stringify(ALLOWED_TAGS) === '["ai"]')
const g1 = guardTags(['dsh', 'ai', 'mac'])
check('dsh/ai/mac → 只留 ai', JSON.stringify(g1.tags) === '["ai"]')
check('dsh/ai/mac → dropped = dsh,mac', JSON.stringify(g1.dropped) === '["dsh","mac"]')
const g2 = guardTags(['AI', 'Ai'])
check('大小写归一为 ai', JSON.stringify(g2.tags) === '["ai"]')
const g3 = guardTags(['dsh', 'codex'])
check('全非 ai → 空标签 + dropped', JSON.stringify(g3.tags) === '[]' && g3.dropped.length === 2)
check('非数组 → undefined（update 保持原标签）', guardTags(undefined).tags === undefined)

console.log('\n[sanitizeTask 组合]')
const s = sanitizeTask({ title: '全角紧贴 ＃91', content: '描述 ## 91 #92', tags: ['dsh', 'ai'] })
check('title 归一', s.title === '全角紧贴 ＃ 91', s.title)
check('content 归一', s.content === '描述 ＃ ＃ 91 ＃ 92', s.content)
check('tags 护栏', JSON.stringify(s.tags) === '["ai"]')
check('warnings 记录丢弃', s.warnings.some((w) => w.includes('dsh')), JSON.stringify(s.warnings))

console.log('\n' + (failed === 0 ? '✅ ' : '❌ ') + passed + ' passed, ' + failed + ' failed')
process.exit(failed === 0 ? 0 : 1)
