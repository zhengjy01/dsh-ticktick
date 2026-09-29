//#region src/sanitize.ts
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
const ALLOWED_TAGS = ["ai"];
/** 判定一个字符是否为井号（半角 U+0023 / 全角 U+FF03）。 */
const HASH_RE = /[#＃]/;
/**
* 把任意文本里的井号统一成「全角 ＃ + 一个空格」。
*
* 四种样例（见 tests/sanitize.mjs 的验证记录）：
*   半角紧贴 `#91`   → `＃ 91`
*   全角紧贴 `＃91`  → `＃ 91`
*   已有空格 `＃ 91` → `＃ 91`（幂等）
*   连续多个 `## 91 #92` → `＃ ＃ 91 ＃ 92`
*/
function escapeHashes(value) {
	return String(value === null || value === void 0 ? "" : value).replace(/#/g, "＃ ").replace(/＃[ \t]*/g, "＃ ");
}
/** 文本里是否还有「井号紧跟非空白」的紧贴形式（用于自检/测试）。 */
function hasTightHash(value) {
	const text = String(value === null || value === void 0 ? "" : value);
	for (let i = 0; i < text.length; i++) {
		if (!HASH_RE.test(text[i])) continue;
		const next = text[i + 1];
		if (next !== void 0 && next !== " " && next !== "	" && next !== "\n" && next !== "\r" && !HASH_RE.test(next)) return true;
	}
	return false;
}
/**
* 过滤标签数组，只保留允许集合里的标签（大小写不敏感，规范拼写优先）。
* 非数组输入返回 `tags: undefined`，让 update 路径可以保持既有标签不变。
*/
function guardTags(input, allowed = ALLOWED_TAGS) {
	if (!Array.isArray(input)) return {
		tags: void 0,
		dropped: []
	};
	const kept = [];
	const dropped = [];
	for (const raw of input) {
		const tag = String(raw).trim();
		if (tag === "") continue;
		const match = allowed.find((candidate) => candidate.toLowerCase() === tag.toLowerCase());
		if (match === void 0) dropped.push(tag);
		else if (!kept.includes(match)) kept.push(match);
	}
	return {
		tags: kept,
		dropped
	};
}
/** 对单个任务的 title/content/tags 做归一化与护栏；tags 非数组时保持 undefined。 */
function sanitizeTask(input, allowed = ALLOWED_TAGS) {
	const warnings = [];
	const title = escapeHashes(input.title).trim();
	const content = typeof input.content === "string" ? escapeHashes(input.content) : void 0;
	const guarded = guardTags(input.tags, allowed);
	if (guarded.dropped.length > 0) warnings.push("⚠️ 已丢弃非 ai 标签：" + guarded.dropped.join("、") + "（只允许 " + allowed.join("、") + "）");
	return {
		title,
		content,
		tags: guarded.tags,
		warnings
	};
}
//#endregion
export { ALLOWED_TAGS, escapeHashes, guardTags, hasTightHash, sanitizeTask };
