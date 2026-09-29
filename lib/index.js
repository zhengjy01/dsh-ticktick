import { ALLOWED_TAGS, escapeHashes, guardTags, hasTightHash, sanitizeTask } from "./sanitize.js";
import { defineTool, defineTool as defineTool$1 } from "@deepseek-ai/dsh-tools";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
//#region src/store.ts
/**
* dsh-ticktick — credential/token store.
*
* Persists the TickTick / Dida365 OAuth app credentials and tokens to
* ~/.dsh/dsh-ticktick.json (mode 0600). The file can hold a client_id /
* client_secret pair plus the OAuth access/refresh tokens. Reads are lazy
* and cached; the public view() never exposes secrets. The config path can
* be overridden with DSH_TICKTICK_CONFIG (used by the smoke tests).
*/
/** Default machine-wide config location (mode 0600). */
const DEFAULT_CONFIG_FILE = path.join(homedir(), ".dsh", "dsh-ticktick.json");
/** Test override for the config location. */
function configPath() {
	const override = process.env.DSH_TICKTICK_CONFIG;
	return override !== void 0 && override !== "" ? override : DEFAULT_CONFIG_FILE;
}
/** Mask a credential for display, keeping only the head and tail. */
function mask(value) {
	if (!value) return "";
	if (value.length <= 8) return value.slice(0, 2) + "****";
	return value.slice(0, 4) + "****" + value.slice(-4);
}
/** Default redirect URI for the loopback OAuth callback. */
const DEFAULT_REDIRECT_URI = "http://127.0.0.1:3080/api/dsh-ticktick/oauth/callback";
/** Empty credentials record. */
function empty() {
	return {
		region: "cn",
		clientId: "",
		clientSecret: "",
		redirectUri: DEFAULT_REDIRECT_URI,
		accessToken: "",
		refreshToken: "",
		scope: "",
		tokenUpdatedAt: ""
	};
}
/** Parse an unknown JSON record into credentials (tolerates missing keys). */
function parse(raw) {
	const record = typeof raw === "object" && raw !== null ? raw : {};
	const region = record.region === "intl" ? "intl" : "cn";
	const str = (value) => typeof value === "string" ? value : "";
	return {
		region,
		clientId: str(record.clientId),
		clientSecret: str(record.clientSecret),
		redirectUri: str(record.redirectUri) || "http://127.0.0.1:3080/api/dsh-ticktick/oauth/callback",
		accessToken: str(record.accessToken),
		refreshToken: str(record.refreshToken),
		scope: str(record.scope),
		tokenUpdatedAt: str(record.tokenUpdatedAt)
	};
}
/**
* Small credential store backed by ~/.dsh/dsh-ticktick.json.
* Reads are lazy and cached; writes use mode 0600 so OAuth tokens never
* leak to other local users.
*/
var TickTickStore = class {
	config = null;
	async load() {
		if (this.config !== null) return this.config;
		try {
			const raw = await readFile(configPath(), "utf8");
			this.config = parse(JSON.parse(raw));
		} catch {
			this.config = empty();
		}
		return this.config;
	}
	async save(next) {
		this.config = next;
		await mkdir(path.dirname(configPath()), { recursive: true });
		await writeFile(configPath(), JSON.stringify(next, null, 2), { mode: 384 });
	}
	/** Public, secret-free view. */
	async view() {
		const cfg = await this.load();
		return {
			configured: cfg.clientId.trim() !== "" && cfg.clientSecret.trim() !== "",
			authorized: cfg.accessToken.trim() !== "",
			region: cfg.region,
			clientIdMasked: cfg.clientId.trim() !== "" ? mask(cfg.clientId) : "",
			redirectUri: cfg.redirectUri,
			scope: cfg.scope,
			tokenUpdatedAt: cfg.tokenUpdatedAt,
			configPath: configPath()
		};
	}
	/** Apply a config patch: strings replace, reset clears, undefined keeps. */
	async patch(args) {
		const cfg = await this.load();
		const next = { ...cfg };
		if (args !== void 0 && args.reset === true) {
			const region = cfg.region;
			Object.assign(next, empty(), { region });
		}
		if (args !== void 0 && typeof args.region === "string") next.region = args.region === "intl" ? "intl" : "cn";
		if (args !== void 0 && typeof args.clientId === "string") next.clientId = args.clientId.trim();
		if (args !== void 0 && typeof args.clientSecret === "string") next.clientSecret = args.clientSecret.trim();
		if (args !== void 0 && typeof args.redirectUri === "string") next.redirectUri = args.redirectUri.trim();
		await this.save(next);
		return this.view();
	}
};
//#endregion
//#region src/oauth.ts
/**
* dsh-ticktick — OAuth 2.0 (authorization-code flow) against the official
* TickTick / Dida365 open platform.
*
*   authorize: https://dida365.com/oauth/authorize   (CN)
*              https://ticktick.com/oauth/authorize   (intl)
*   token:     https://dida365.com/oauth/token
*              https://ticktick.com/oauth/token
*   api:       https://api.dida365.com/open/v1
*              https://api.ticktick.com/open/v1
*
* The flow: user creates an app in the developer console
* (https://developer.dida365.com/docs#/openapi), registers the loopback
* redirect URI (default http://127.0.0.1:3080/api/dsh-ticktick/oauth/callback),
* then either lets the browser land on the plugin's own callback route or
* pastes the authorization code manually. Tokens are exchanged with the
* token endpoint and stored by the TickTickStore.
*/
const ENDPOINTS = {
	cn: {
		authorize: "https://dida365.com/oauth/authorize",
		token: "https://dida365.com/oauth/token",
		api: "https://api.dida365.com/open/v1"
	},
	intl: {
		authorize: "https://ticktick.com/oauth/authorize",
		token: "https://ticktick.com/oauth/token",
		api: "https://api.ticktick.com/open/v1"
	}
};
/** Scopes requested at authorization time. */
const OAUTH_SCOPE = "tasks:read tasks:write";
/** Request timeout for OAuth endpoints. */
const REQUEST_TIMEOUT_MS$1 = 2e4;
/** OAuth transport error (HTTP-level). */
var OAuthError = class extends Error {
	status;
	constructor(status, message) {
		super(message);
		this.name = "OAuthError";
		this.status = status;
	}
};
/** Parse the token endpoint response; throws OAuthError on failure. */
function parseTokenResponse(res, body) {
	let parsed = null;
	try {
		parsed = JSON.parse(body);
	} catch {
		parsed = null;
	}
	const record = typeof parsed === "object" && parsed !== null ? parsed : {};
	const accessToken = typeof record.access_token === "string" ? record.access_token : "";
	if (!res.ok || accessToken === "") {
		const detail = typeof record.error_description === "string" ? record.error_description : typeof record.error === "string" ? record.error : body.slice(0, 300);
		throw new OAuthError(res.status, "滴答清单令牌端点返回错误: " + detail);
	}
	return {
		accessToken,
		refreshToken: typeof record.refresh_token === "string" ? record.refresh_token : "",
		scope: typeof record.scope === "string" ? record.scope : ""
	};
}
/** Build the authorization URL for a fresh authorize start. */
async function buildAuthorizeUrl(store, state) {
	const cfg = await store.load();
	const endpoints = ENDPOINTS[cfg.region];
	const url = new URL(endpoints.authorize);
	url.searchParams.set("client_id", cfg.clientId);
	url.searchParams.set("scope", OAUTH_SCOPE);
	url.searchParams.set("state", state);
	url.searchParams.set("redirect_uri", cfg.redirectUri || DEFAULT_CALLBACK_PLACEHOLDER);
	url.searchParams.set("response_type", "code");
	return url.toString();
}
/** Placeholder used when no redirect URI is configured yet. */
const DEFAULT_CALLBACK_PLACEHOLDER = "http://127.0.0.1:3080/api/dsh-ticktick/oauth/callback";
/** Random opaque OAuth state (16 bytes hex). */
function newOAuthState() {
	return randomBytes(16).toString("hex");
}
/** POST a form body to the token endpoint. */
async function postForm(url, form) {
	const body = new URLSearchParams(form).toString();
	return fetch(url, {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body,
		signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS$1)
	});
}
/**
* Exchange an authorization code for tokens and persist them.
* @param store - the credential store (clientId/clientSecret must be set).
* @param code - the authorization code from the callback / manual paste.
* @returns the exchange outcome.
*/
async function exchangeCode(store, code) {
	const cfg = await store.load();
	if (cfg.clientId.trim() === "" || cfg.clientSecret.trim() === "") return {
		ok: false,
		message: "尚未配置 client_id / client_secret，无法换取令牌",
		accessToken: "",
		refreshToken: "",
		scope: ""
	};
	const endpoints = ENDPOINTS[cfg.region];
	try {
		const res = await postForm(endpoints.token, {
			client_id: cfg.clientId,
			client_secret: cfg.clientSecret,
			code,
			grant_type: "authorization_code",
			redirect_uri: cfg.redirectUri || DEFAULT_CALLBACK_PLACEHOLDER,
			scope: OAUTH_SCOPE
		});
		const { accessToken, refreshToken, scope } = parseTokenResponse(res, await res.text());
		await store.save({
			...cfg,
			accessToken,
			refreshToken,
			scope,
			tokenUpdatedAt: (/* @__PURE__ */ new Date()).toISOString()
		});
		return {
			ok: true,
			message: "授权成功，令牌已保存",
			accessToken,
			refreshToken,
			scope
		};
	} catch (err) {
		if (err instanceof OAuthError) return {
			ok: false,
			message: err.message,
			accessToken: "",
			refreshToken: "",
			scope: ""
		};
		return {
			ok: false,
			message: "令牌交换请求失败: " + String(err instanceof Error ? err.message : err),
			accessToken: "",
			refreshToken: "",
			scope: ""
		};
	}
}
/**
* Refresh the access token with the stored refresh token and persist.
* @param store - the credential store (must hold a refresh token).
* @returns the refresh outcome.
*/
async function refreshTokens(store) {
	const cfg = await store.load();
	if (cfg.refreshToken.trim() === "") return {
		ok: false,
		message: "没有可用的 refresh_token，请重新授权",
		accessToken: "",
		refreshToken: "",
		scope: ""
	};
	const endpoints = ENDPOINTS[cfg.region];
	try {
		const res = await postForm(endpoints.token, {
			client_id: cfg.clientId,
			client_secret: cfg.clientSecret,
			refresh_token: cfg.refreshToken,
			grant_type: "refresh_token",
			scope: cfg.scope || "tasks:read tasks:write"
		});
		const { accessToken, refreshToken, scope } = parseTokenResponse(res, await res.text());
		await store.save({
			...cfg,
			accessToken,
			refreshToken: refreshToken || cfg.refreshToken,
			scope,
			tokenUpdatedAt: (/* @__PURE__ */ new Date()).toISOString()
		});
		return {
			ok: true,
			message: "令牌已刷新",
			accessToken,
			refreshToken: refreshToken || cfg.refreshToken,
			scope
		};
	} catch (err) {
		if (err instanceof OAuthError) return {
			ok: false,
			message: err.message,
			accessToken: "",
			refreshToken: "",
			scope: ""
		};
		return {
			ok: false,
			message: "令牌刷新请求失败: " + String(err instanceof Error ? err.message : err),
			accessToken: "",
			refreshToken: "",
			scope: ""
		};
	}
}
//#endregion
//#region src/api.ts
/** Request timeout for API calls. */
const REQUEST_TIMEOUT_MS = 2e4;
/**
* 写入前最后一道净化（create/update 共用）：
*   1. title / content 里的任何井号 → 全角 ＃ + 一个空格（滴答会解析 `#词` 成标签）；
*   2. tags 只保留允许的 `ai`，其余丢弃并记日志（绝不静默写入非 ai 标签）。
* 上层 buildTaskPayload 已做一次并产出 warning；这里是防「绕过 builder」的兜底。
*/
function sanitizePayload(payload) {
	const next = { ...payload };
	if (typeof next.title === "string") next.title = escapeHashes(next.title).trim();
	if (typeof next.content === "string") next.content = escapeHashes(next.content);
	if (Array.isArray(next.tags)) {
		const guarded = guardTags(next.tags);
		if (guarded.dropped.length > 0) console.warn("[dsh-ticktick] 已丢弃非 ai 标签（写入护栏）：" + guarded.dropped.join("、"));
		next.tags = guarded.tags ?? [];
	}
	return next;
}
/** API error carrying the HTTP status and server message. */
var TickTickApiError = class extends Error {
	status;
	/** True when the call failed because auth is missing/expired. */
	authRequired;
	constructor(status, message, authRequired = false) {
		super(message);
		this.name = "TickTickApiError";
		this.status = status;
		this.authRequired = authRequired;
	}
};
/**
* The Inbox (收集箱). TickTick's Open API omits the Inbox from `GET /project`
* (verified on Dida365: the project list never contains it), so every list
* surface derived from `getProjects()` structurally misses it. The Inbox
* stays addressable on every project-scoped endpoint through the canonical id
* `inbox` (real inbox ids are account-specific, e.g. `inbox1023746239`, but
* the API accepts the `inbox` alias for reads and writes alike — verified:
* `/project/inbox/data`, `/project/inbox/task/completed`).
*/
const INBOX_PROJECT = Object.freeze({
	id: "inbox",
	name: "收集箱"
});
/**
* Thin API client bound to one credential store. Stateless besides the
* store; every call reads the freshest tokens before sending.
*/
var TickTickApi = class {
	store;
	fetchImpl;
	constructor(store, fetchImpl = fetch) {
		this.store = store;
		this.fetchImpl = fetchImpl;
	}
	/** Base URL for the stored region. */
	async baseUrl() {
		return ENDPOINTS[(await this.store.load()).region].api;
	}
	/**
	* One authenticated request with a single 401-driven refresh-and-retry.
	* @param method - HTTP method.
	* @param path - API path below /open/v1 (e.g. '/project').
	* @param body - optional JSON body.
	* @param allowRetry - set false for the retry attempt itself.
	*/
	async request(method, path, body, allowRetry = true) {
		const cfg = await this.store.load();
		if (cfg.accessToken.trim() === "") throw new TickTickApiError(401, "尚未授权滴答清单：请先完成 OAuth 授权（ticktick_oauth_start + ticktick_oauth_finish，或在设置面板点「授权」）", true);
		const init = {
			method,
			headers: {
				"Authorization": "Bearer " + cfg.accessToken,
				"Content-Type": "application/json"
			},
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
		};
		if (body !== void 0) init.body = JSON.stringify(body);
		const base = await this.baseUrl();
		let res;
		try {
			res = await this.fetchImpl(base + path, init);
		} catch (err) {
			throw new TickTickApiError(0, "网络请求失败: " + String(err instanceof Error ? err.message : err));
		}
		if (res.status === 401 && allowRetry) {
			const refreshed = await refreshTokens(this.store);
			if (refreshed.ok) return this.request(method, path, body, false);
			throw new TickTickApiError(401, "滴答清单访问令牌已失效且刷新失败：" + refreshed.message + "。请重新授权（ticktick_oauth_start）", true);
		}
		const text = await res.text();
		if (!res.ok) {
			const detail = extractError(text);
			throw new TickTickApiError(res.status, `滴答清单 API 请求失败（HTTP ${res.status}）: ${detail}`, res.status === 401);
		}
		if (text === "") return void 0;
		try {
			return JSON.parse(text);
		} catch {
			throw new TickTickApiError(res.status, "滴答清单返回了无法解析的响应: " + text.slice(0, 200));
		}
	}
	/** List all projects (清单). */
	async getProjects() {
		return this.request("GET", "/project");
	}
	/** Aggregate data of one project (contains its incomplete tasks). */
	async getProjectData(projectId) {
		const data = await this.request("GET", "/project/" + encodeURIComponent(projectId) + "/data");
		if (typeof data === "object" && data !== null) return data;
		return {};
	}
	/** Completed tasks of one project (never throws on odd shapes). */
	async getCompletedTasks(projectId) {
		return normalizeTaskList(await this.request("GET", "/project/" + encodeURIComponent(projectId) + "/task/completed"));
	}
	/** One task. */
	async getTask(projectId, taskId) {
		return this.request("GET", "/project/" + encodeURIComponent(projectId) + "/task/" + encodeURIComponent(taskId));
	}
	/** Create a task (POST /task). 写入前的最后一道净化/护栏。 */
	async createTask(payload) {
		return this.request("POST", "/task", sanitizePayload(payload));
	}
	/** Update a task (POST /task/{taskId}); the payload must carry id + projectId. */
	async updateTask(payload) {
		return this.request("POST", "/task/" + encodeURIComponent(payload.id), sanitizePayload(payload));
	}
	/** Complete a task. */
	async completeTask(projectId, taskId) {
		await this.request("POST", "/project/" + encodeURIComponent(projectId) + "/task/" + encodeURIComponent(taskId) + "/complete");
	}
	/** Delete a task. */
	async deleteTask(projectId, taskId) {
		await this.request("DELETE", "/project/" + encodeURIComponent(projectId) + "/task/" + encodeURIComponent(taskId));
	}
};
/**
* Normalize a task-list response into an array. The TickTick open API
* returns a bare array, an object wrapping a `tasks`/`data` array, or an
* empty body (HTTP 200 with 0 bytes, observed on /task/completed for lists
* without completed tasks) — never assume a single shape.
*/
function normalizeTaskList(data) {
	if (Array.isArray(data)) return data;
	if (typeof data === "object" && data !== null) {
		const record = data;
		if (Array.isArray(record.tasks)) return record.tasks;
		if (Array.isArray(record.data)) return record.data;
		if (Array.isArray(record.items)) return record.items;
	}
	return [];
}
/** Pull a human-readable error snippet from an API error body. */
function extractError(text) {
	if (text === "") return "空响应";
	try {
		const parsed = JSON.parse(text);
		const record = typeof parsed === "object" && parsed !== null ? parsed : {};
		const msg = typeof record.error === "string" ? record.error : typeof record.message === "string" ? record.message : "";
		if (msg !== "") return msg;
		const first = Object.entries(record)[0];
		if (first !== void 0 && typeof first[1] === "string") return first[1];
	} catch {}
	return text.slice(0, 300);
}
//#endregion
//#region src/tasks.ts
/** Priority aliases accepted from the agent (TickTick numeric scale 0-5). */
const PRIORITY_MAP = {
	none: 0,
	low: 1,
	medium: 3,
	high: 5
};
/** Map an input priority (number 0-5 or alias string) to a TickTick number. */
function normalizePriority(value) {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "string") {
		const key = value.trim().toLowerCase();
		if (key in PRIORITY_MAP) return PRIORITY_MAP[key];
		const numeric = Number(key);
		if (Number.isFinite(numeric)) return numeric;
	}
}
/**
* Normalize a due/start date into TickTick's `yyyy-MM-dd'T'HH:mm:ssZ` shape.
* Accepts full ISO 8601 (with or without offset; no offset means local),
* or a bare `YYYY-MM-DD` (interpreted as an all-day date at local
* midnight). Returns '' when unparseable.
*/
function normalizeDate(value) {
	if (value === void 0) return "";
	const raw = value.trim();
	if (raw === "") return "";
	if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
		const local = /* @__PURE__ */ new Date(raw + "T00:00:00");
		if (Number.isNaN(local.getTime())) return "";
		return formatTickTick(local);
	}
	const date = new Date(raw);
	if (Number.isNaN(date.getTime())) return "";
	return formatTickTick(date);
}
/** Format a Date into `yyyy-MM-dd'T'HH:mm:ss±HHMM` (TickTick style). */
function formatTickTick(date) {
	const pad = (n, width = 2) => String(n).padStart(width, "0");
	const offsetMinutes = -date.getTimezoneOffset();
	const sign = offsetMinutes >= 0 ? "+" : "-";
	const abs = Math.abs(offsetMinutes);
	return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate()) + "T" + pad(date.getHours()) + ":" + pad(date.getMinutes()) + ":" + pad(date.getSeconds()) + sign + pad(Math.floor(abs / 60)) + pad(abs % 60);
}
/** Local IANA time zone of the host (used as the task default). */
function localTimeZone() {
	try {
		const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
		return zone !== void 0 && zone !== "" ? zone : "Asia/Shanghai";
	} catch {
		return "Asia/Shanghai";
	}
}
/**
* Build the POST /task payload from loose agent input.
* @param input - accepted keys: title, content, projectId, projectName,
* dueDate, startDate, isAllDay, priority, tags, timeZone.
* @param projects - current project list (for projectName resolution).
* @returns the payload plus any resolution error message.
*/
function buildTaskPayload(input, projects, allowedTags = ALLOWED_TAGS) {
	const payload = {};
	const warnings = [];
	const title = escapeHashes(typeof input.title === "string" ? input.title.trim() : "").trim();
	if (title === "") return {
		payload,
		error: "任务标题（title）不能为空"
	};
	payload.title = title;
	if (typeof input.content === "string" && input.content.trim() !== "") payload.content = escapeHashes(input.content);
	const projectId = typeof input.projectId === "string" ? input.projectId.trim() : "";
	const projectName = typeof input.projectName === "string" ? input.projectName.trim() : "";
	if (projectId !== "") payload.projectId = projectId;
	else if (projectName !== "") {
		const lower = projectName.toLowerCase();
		if (lower === INBOX_PROJECT.name || lower === INBOX_PROJECT.id) payload.projectId = INBOX_PROJECT.id;
		else {
			const match = projects.find((p) => p.name.toLowerCase() === lower);
			if (match === void 0) return {
				payload,
				error: `找不到名为「${projectName}」的清单。现有清单：${[...projects.map((p) => p.name), INBOX_PROJECT.name].join("、") || "（无）"}`
			};
			payload.projectId = match.id;
		}
	}
	const dueDate = normalizeDate(typeof input.dueDate === "string" ? input.dueDate : void 0);
	const startDate = normalizeDate(typeof input.startDate === "string" ? input.startDate : void 0);
	if (dueDate !== "") payload.dueDate = dueDate;
	if (startDate !== "") payload.startDate = startDate;
	if (typeof input.isAllDay === "boolean") payload.isAllDay = input.isAllDay;
	else if (dueDate !== "" && /T00:00:00/.test(dueDate) && startDate === "") payload.isAllDay = true;
	const priority = normalizePriority(input.priority);
	if (priority !== void 0 && priority >= 0 && priority <= 5) payload.priority = priority;
	if (Array.isArray(input.tags)) {
		const guarded = guardTags(input.tags, allowedTags);
		payload.tags = guarded.tags;
		if (guarded.dropped.length > 0) warnings.push("⚠️ 已丢弃非 ai 标签：" + guarded.dropped.join("、") + "（只允许 " + allowedTags.join("、") + "）");
	}
	payload.timeZone = typeof input.timeZone === "string" && input.timeZone.trim() !== "" ? input.timeZone.trim() : localTimeZone();
	return warnings.length > 0 ? {
		payload,
		warnings
	} : { payload };
}
//#endregion
//#region src/tools.ts
/** One text content block (the only render shape these tools emit). */
function text(value) {
	return [{
		type: "text",
		text: value
	}];
}
/** OAuth flow state holder shared by tools and routes. */
var OAuthFlow = class {
	state = null;
	/** Begin a fresh authorization: returns the state + authorize URL. */
	async begin(store) {
		const state = newOAuthState();
		this.state = state;
		return {
			state,
			authorizeUrl: await buildAuthorizeUrl(store, state)
		};
	}
	/** Whether the returned state matches the pending flow (then clear it). */
	consume(state) {
		if (this.state === null || state === null) return false;
		const ok = this.state === state;
		if (ok) this.state = null;
		return ok;
	}
	/** Drop any pending flow. */
	clear() {
		this.state = null;
	}
};
/** Task title for error records (never undefined). */
function titleOf(item) {
	return typeof item?.title === "string" ? item.title : "?";
}
/** Priority label helper for readable summaries. */
function priorityLabel(priority) {
	switch (priority) {
		case 1: return "低优先级";
		case 3: return "中优先级";
		case 5: return "高优先级";
		default: return "";
	}
}
/** Short due-date label for summaries (local time). */
function dueLabel(dueDate) {
	if (dueDate === void 0 || dueDate === "") return "无截止";
	const date = new Date(dueDate);
	if (Number.isNaN(date.getTime())) return dueDate;
	const now = Date.now();
	const diff = date.getTime() - now;
	const day = 1440 * 60 * 1e3;
	if (diff < -864e5) return "已逾期 " + Math.ceil(-diff / day) + " 天";
	if (diff < 0) return "今天已过期";
	if (diff < day) return "今天 " + date.getHours() + ":" + String(date.getMinutes()).padStart(2, "0");
	if (diff < 2 * day) return "明天";
	return date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0") + "-" + String(date.getDate()).padStart(2, "0");
}
/** Fetch every project once (shared by several tools). */
async function fetchProjects(ctx) {
	return ctx.api.getProjects();
}
/**
* Pull incomplete (or completed) tasks across all lists, annotated with
* their list name. Returns { tasks, projectById }. "All lists" always
* includes the Inbox, which GET /project omits.
*/
async function pullTasks(ctx, opts = {}) {
	const projects = await fetchProjects(ctx);
	const open = projects.filter((p) => p.closed !== true);
	const targets = [];
	if (opts.projectId !== void 0 && opts.projectId !== "") if (opts.projectId === INBOX_PROJECT.id) targets.push(INBOX_PROJECT);
	else targets.push(...open.filter((p) => p.id === opts.projectId));
	else targets.push(INBOX_PROJECT, ...open);
	const tasks = [];
	for (const project of targets) {
		const raw = opts.completed === true ? await ctx.api.getCompletedTasks(project.id) : (await ctx.api.getProjectData(project.id)).tasks ?? [];
		for (const task of raw) tasks.push({
			...task,
			projectName: project.name
		});
	}
	tasks.sort((a, b) => {
		return (a.dueDate !== void 0 ? new Date(a.dueDate).getTime() : Number.MAX_SAFE_INTEGER) - (b.dueDate !== void 0 ? new Date(b.dueDate).getTime() : Number.MAX_SAFE_INTEGER);
	});
	const limit = opts.limit ?? 200;
	return {
		tasks: tasks.slice(0, limit),
		projects
	};
}
/** Find a task's project by scanning list aggregates (bounded by lists). */
async function resolveProjectId(ctx, taskId) {
	const targets = [INBOX_PROJECT, ...(await fetchProjects(ctx)).filter((p) => p.closed !== true)];
	for (const project of targets) {
		const found = ((await ctx.api.getProjectData(project.id)).tasks ?? []).find((t) => t.id === taskId);
		if (found !== void 0) return {
			projectId: project.id,
			task: found
		};
	}
	return null;
}
/** Tool: connection status. */
function ticktickStatusTool(ctx) {
	return defineTool$1({
		name: "ticktick_status",
		description: "查看 dsh-ticktick 插件状态：是否已配置开放平台凭据、是否已 OAuth 授权、令牌最近刷新时间、区域（Dida365 国内 / TickTick 国际版）。不会泄露任何密钥。",
		parameters: {},
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					ok: {
						type: "boolean",
						required: true
					},
					message: {
						type: "string",
						required: true
					},
					configured: { type: "boolean" },
					authorized: { type: "boolean" },
					region: { type: "string" },
					clientIdMasked: { type: "string" },
					redirectUri: { type: "string" },
					scope: { type: "string" },
					tokenUpdatedAt: { type: "string" },
					configPath: { type: "string" }
				}
			},
			render: (_args, value) => text(String(value.message ?? ""))
		},
		async execute() {
			const view = await ctx.store.view();
			return {
				ok: true,
				message: "dsh-ticktick：" + [
					view.configured ? "已配置开放平台凭据（client_id " + view.clientIdMasked + "）" : "未配置开放平台凭据",
					view.authorized ? "已授权（令牌更新于 " + view.tokenUpdatedAt + "）" : "未授权",
					"区域：" + view.region,
					"回调地址：" + view.redirectUri,
					"配置路径：" + view.configPath
				].join("；") + "。" + (view.authorized ? "可直接使用 ticktick_tasks / ticktick_add / ticktick_sync。" : "请先用 ticktick_config 配置 client_id/client_secret，再 ticktick_oauth_start 开始授权。"),
				...view
			};
		}
	});
}
/** Tool: configure app credentials. */
function ticktickConfigTool(ctx) {
	return defineTool$1({
		name: "ticktick_config",
		description: "配置滴答清单开放平台凭据：clientId 与 clientSecret（在 developer.dida365.com 或 developer.ticktick.com 创建应用获取）；region 可选 cn（Dida365 国内，默认）或 intl（TickTick 国际版）；redirectUri 可选（回调地址，默认 http://127.0.0.1:3080/api/dsh-ticktick/oauth/callback，需与开放平台注册的一致）。传 reset: true 清除凭据与令牌。凭据持久化到 ~/.dsh/dsh-ticktick.json（权限 0600）。",
		parameters: {
			clientId: {
				type: "string",
				description: "开放平台应用 client_id"
			},
			clientSecret: {
				type: "string",
				description: "开放平台应用 client_secret"
			},
			region: {
				type: "string",
				description: "cn（Dida365 国内）或 intl（TickTick 国际版）"
			},
			redirectUri: {
				type: "string",
				description: "OAuth 回调地址（需与开放平台注册的完全一致）"
			},
			reset: {
				type: "boolean",
				description: "设为 true 清除全部凭据与令牌"
			}
		},
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					ok: {
						type: "boolean",
						required: true
					},
					message: {
						type: "string",
						required: true
					},
					configured: { type: "boolean" },
					authorized: { type: "boolean" },
					region: { type: "string" },
					redirectUri: { type: "string" },
					configPath: { type: "string" }
				}
			},
			render: (_args, value) => text(String(value.message ?? ""))
		},
		async execute(args) {
			const view = await ctx.store.patch(args);
			return {
				ok: true,
				message: view.configured ? "凭据已保存（" + view.region + "，client_id " + view.clientIdMasked + "）。下一步：ticktick_oauth_start 获取授权链接。" : "凭据已清除（未配置）。",
				...view
			};
		}
	});
}
/** Tool: start OAuth. */
function ticktickOAuthStartTool(ctx) {
	return defineTool$1({
		name: "ticktick_oauth_start",
		description: "开始滴答清单 OAuth 授权：返回授权链接，让用户用浏览器打开并登录授权。授权完成后会自动跳回本机回调地址；若回调失败，请让用户把浏览器地址栏里 redirect 后的 URL 或其中的 code 粘贴回来，再用 ticktick_oauth_finish 完成。",
		parameters: {},
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					ok: {
						type: "boolean",
						required: true
					},
					message: {
						type: "string",
						required: true
					},
					authorizeUrl: { type: "string" }
				}
			},
			render: (_args, value) => text(String(value.message ?? ""))
		},
		async execute() {
			const view = await ctx.store.view();
			if (!view.configured) return {
				ok: false,
				message: "尚未配置 client_id / client_secret：请先用 ticktick_config 配置（在 developer.dida365.com 或 developer.ticktick.com 创建应用）。"
			};
			const { authorizeUrl } = await ctx.flow.begin(ctx.store);
			return {
				ok: true,
				message: "请在浏览器中打开以下链接完成滴答清单授权（当前回调地址：" + view.redirectUri + "，需与开放平台注册的一致）：\n" + authorizeUrl + "\n授权完成后会自动跳回本机；若页面停留在回调地址，把地址栏完整 URL 或其中的 code 发给我，我用 ticktick_oauth_finish 完成。",
				authorizeUrl
			};
		}
	});
}
/** Tool: finish OAuth with a pasted code or redirect URL. */
function ticktickOAuthFinishTool(ctx) {
	return defineTool$1({
		name: "ticktick_oauth_finish",
		description: "用授权码完成滴答清单 OAuth：code 为授权回调地址中的 code 参数，或 redirectUrl 为完整的回调 URL（自动提取 code）。成功后保存访问令牌与刷新令牌，凭据存 ~/.dsh/dsh-ticktick.json（0600）。",
		parameters: {
			code: {
				type: "string",
				description: "OAuth 授权码（回调地址 ?code= 后面的部分）"
			},
			redirectUrl: {
				type: "string",
				description: "完整的回调 URL（自动从中提取 code）"
			}
		},
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					ok: {
						type: "boolean",
						required: true
					},
					message: {
						type: "string",
						required: true
					},
					authorized: { type: "boolean" }
				}
			},
			render: (_args, value) => text(String(value.message ?? ""))
		},
		async execute(args) {
			let code = (args.code ?? "").trim();
			if (code === "" && typeof args.redirectUrl === "string") try {
				code = new URL(args.redirectUrl).searchParams.get("code") ?? "";
			} catch {
				code = "";
			}
			if (code === "") return {
				ok: false,
				message: "缺少授权码：请提供 code 或完整的回调 redirectUrl。"
			};
			const result = await exchangeCode(ctx.store, code);
			if (!result.ok) return {
				ok: false,
				message: result.message
			};
			return {
				ok: true,
				message: result.message + "。现在可以使用 ticktick_lists / ticktick_tasks / ticktick_add / ticktick_sync 了。",
				authorized: true
			};
		}
	});
}
/** Tool: list lists (projects). */
function ticktickListsTool(ctx) {
	return defineTool$1({
		name: "ticktick_lists",
		description: "列出滴答清单中的所有清单（项目）：返回 id 与名称，供 ticktick_tasks / ticktick_add 指定 projectId。",
		parameters: {},
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					ok: {
						type: "boolean",
						required: true
					},
					message: {
						type: "string",
						required: true
					},
					lists: {
						type: "array",
						items: {
							type: "object",
							additionalProperties: true
						}
					}
				}
			},
			render: (_args, value) => text(String(value.message ?? ""))
		},
		async execute() {
			try {
				const open = (await fetchProjects(ctx)).filter((p) => p.closed !== true);
				const lists = [{
					id: INBOX_PROJECT.id,
					name: INBOX_PROJECT.name
				}, ...open.map((p) => ({
					id: p.id,
					name: p.name
				}))];
				const lines = lists.map((p) => `- ${p.name}（id: ${p.id}）`);
				return {
					ok: true,
					message: "共 " + lists.length + " 个清单，含收集箱：\n" + (lines.join("\n") || "（无）"),
					lists
				};
			} catch (err) {
				return {
					ok: false,
					message: apiErrorMessage(err)
				};
			}
		}
	});
}
/** Tool: pull tasks. */
function ticktickTasksTool(ctx) {
	return defineTool$1({
		name: "ticktick_tasks",
		description: "拉取滴答清单任务：默认返回所有清单中未完成的任务（按截止时间排序）；projectId 指定单一清单；completed: true 改为拉取已完成任务；limit 控制条数（默认 200）。",
		parameters: {
			projectId: {
				type: "string",
				description: "清单 id（可选，默认全部清单）"
			},
			completed: {
				type: "boolean",
				description: "设为 true 拉取已完成任务"
			},
			limit: {
				type: "number",
				description: "返回条数上限（默认 200）"
			}
		},
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					ok: {
						type: "boolean",
						required: true
					},
					message: {
						type: "string",
						required: true
					},
					tasks: {
						type: "array",
						items: {
							type: "object",
							additionalProperties: true
						}
					}
				}
			},
			render: (_args, value) => text(String(value.message ?? ""))
		},
		async execute(args) {
			try {
				const { tasks } = await pullTasks(ctx, {
					projectId: args.projectId,
					completed: args.completed === true,
					limit: args.limit
				});
				const title = args.completed === true ? "已完成任务" : "未完成任务";
				const lines = tasks.map((t) => {
					const label = priorityLabel(t.priority);
					return `- [${t.projectName}] ${t.title}（${dueLabel(t.dueDate)}${label ? "，" + label : ""}）id: ${t.id}`;
				});
				const pulled = tasks.map((t) => ({
					id: t.id,
					projectId: t.projectId,
					projectName: t.projectName,
					title: t.title,
					dueDate: t.dueDate ?? null,
					priority: t.priority ?? null,
					tags: t.tags ?? null,
					status: t.status ?? null
				}));
				return {
					ok: true,
					message: "共 " + tasks.length + " 个" + title + "：\n" + (lines.join("\n") || "（无）"),
					tasks: pulled
				};
			} catch (err) {
				return {
					ok: false,
					message: apiErrorMessage(err)
				};
			}
		}
	});
}
/** Tool: create tasks. */
function ticktickAddTool(ctx) {
	return defineTool$1({
		name: "ticktick_add",
		description: "在滴答清单创建任务：tasks 为任务数组（每项含 title 必填；projectId 或 projectName 指定清单；dueDate 支持 ISO 8601（如 2026-08-16T18:00:00+08:00）或纯日期 2026-08-16（全天任务）；priority 支持 0-5 或 none/low/medium/high；tags 为标签数组；content 为备注）。",
		parameters: { tasks: {
			type: "array",
			required: true,
			description: "要创建的任务数组，每项 { title, projectId?, projectName?, dueDate?, priority?, tags?, content? }",
			items: {
				type: "object",
				additionalProperties: true
			}
		} },
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					ok: {
						type: "boolean",
						required: true
					},
					message: {
						type: "string",
						required: true
					},
					created: {
						type: "array",
						items: {
							type: "object",
							additionalProperties: true
						}
					},
					failed: {
						type: "array",
						items: {
							type: "object",
							additionalProperties: true
						}
					}
				}
			},
			render: (_args, value) => text(String(value.message ?? ""))
		},
		async execute(args) {
			const list = Array.isArray(args.tasks) ? args.tasks : [];
			if (list.length === 0) return {
				ok: false,
				message: "请提供 tasks 数组（至少一个任务）"
			};
			try {
				const projects = await fetchProjects(ctx);
				const created = [];
				const failed = [];
				const warnings = [];
				for (const item of list) {
					const { payload, error, warnings: itemWarnings } = buildTaskPayload(item ?? {}, projects);
					if (itemWarnings !== void 0) warnings.push(...itemWarnings);
					if (error !== void 0) {
						failed.push({
							title: titleOf(item),
							error
						});
						continue;
					}
					try {
						const task = await ctx.api.createTask(payload);
						created.push({
							id: task.id,
							title: task.title,
							projectId: task.projectId
						});
					} catch (err) {
						failed.push({
							title: titleOf(item),
							error: apiErrorMessage(err)
						});
					}
				}
				const lines = created.map((c) => `- 已创建 ${c.title}（id: ${c.id}）`);
				const failLines = failed.map((f) => `- 失败 ${f.title}：${f.error}`);
				return {
					ok: failed.length === 0,
					message: "成功创建 " + created.length + " 个任务" + (failed.length > 0 ? "，失败 " + failed.length + " 个" : "") + "：\n" + [
						...lines,
						...failLines,
						...warnings
					].join("\n"),
					created,
					failed
				};
			} catch (err) {
				return {
					ok: false,
					message: apiErrorMessage(err)
				};
			}
		}
	});
}
/** Tool: update a task. */
function ticktickUpdateTool(ctx) {
	return defineTool$1({
		name: "ticktick_update",
		description: "更新滴答清单任务：taskId 必填（来自 ticktick_tasks 结果）；projectId 可省略（自动查找）；可改 title、dueDate、priority、tags、content、isAllDay。",
		parameters: {
			taskId: {
				type: "string",
				required: true,
				description: "任务 id"
			},
			projectId: {
				type: "string",
				description: "清单 id（省略时自动查找）"
			},
			title: {
				type: "string",
				description: "新标题"
			},
			dueDate: {
				type: "string",
				description: "新截止时间（ISO 8601 或纯日期）"
			},
			priority: {
				type: "string",
				description: "新优先级（0-5 或 none/low/medium/high）"
			},
			tags: {
				type: "array",
				description: "新标签数组",
				items: { type: "string" }
			},
			content: {
				type: "string",
				description: "新备注"
			},
			isAllDay: {
				type: "boolean",
				description: "是否全天任务"
			}
		},
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					ok: {
						type: "boolean",
						required: true
					},
					message: {
						type: "string",
						required: true
					}
				}
			},
			render: (_args, value) => text(String(value.message ?? ""))
		},
		async execute(args) {
			const taskId = typeof args.taskId === "string" ? args.taskId.trim() : "";
			if (taskId === "") return {
				ok: false,
				message: "缺少 taskId"
			};
			try {
				const projects = await fetchProjects(ctx);
				let projectId = typeof args.projectId === "string" ? args.projectId.trim() : "";
				let current = null;
				if (projectId === "") {
					const resolved = await resolveProjectId(ctx, taskId);
					if (resolved === null) return {
						ok: false,
						message: "找不到任务 " + taskId + "：请用 ticktick_tasks 确认任务存在，或显式提供 projectId。"
					};
					projectId = resolved.projectId;
					current = resolved.task;
				}
				const { payload, error, warnings } = buildTaskPayload(args, projects);
				if (error !== void 0) return {
					ok: false,
					message: error
				};
				if (current === null) try {
					current = await ctx.api.getTask(projectId, taskId);
				} catch {
					current = null;
				}
				const merged = {
					id: taskId,
					projectId,
					title: payload.title ?? current?.title ?? ""
				};
				if (payload.content !== void 0) merged.content = payload.content;
				if (payload.dueDate !== void 0) merged.dueDate = payload.dueDate;
				if (payload.startDate !== void 0) merged.startDate = payload.startDate;
				if (payload.isAllDay !== void 0) merged.isAllDay = payload.isAllDay;
				if (payload.priority !== void 0) merged.priority = payload.priority;
				if (payload.tags !== void 0) merged.tags = payload.tags;
				if (payload.timeZone !== void 0) merged.timeZone = payload.timeZone;
				await ctx.api.updateTask(merged);
				return {
					ok: true,
					message: "已更新任务：" + String(merged.title) + "（" + taskId + "）" + ((warnings?.length ?? 0) > 0 ? "\n" + warnings.join("\n") : "")
				};
			} catch (err) {
				return {
					ok: false,
					message: apiErrorMessage(err)
				};
			}
		}
	});
}
/** Tool: complete a task. */
function ticktickCompleteTool(ctx) {
	return defineTool$1({
		name: "ticktick_complete",
		description: "完成滴答清单任务：taskId 必填；projectId 可省略（自动查找）。",
		parameters: {
			taskId: {
				type: "string",
				required: true,
				description: "任务 id"
			},
			projectId: {
				type: "string",
				description: "清单 id（省略时自动查找）"
			}
		},
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					ok: {
						type: "boolean",
						required: true
					},
					message: {
						type: "string",
						required: true
					}
				}
			},
			render: (_args, value) => text(String(value.message ?? ""))
		},
		async execute(args) {
			const taskId = (args.taskId ?? "").trim();
			if (taskId === "") return {
				ok: false,
				message: "缺少 taskId"
			};
			try {
				let projectId = (args.projectId ?? "").trim();
				if (projectId === "") {
					const resolved = await resolveProjectId(ctx, taskId);
					if (resolved === null) return {
						ok: false,
						message: "找不到任务 " + taskId + "：请用 ticktick_tasks 确认，或显式提供 projectId。"
					};
					projectId = resolved.projectId;
				}
				await ctx.api.completeTask(projectId, taskId);
				return {
					ok: true,
					message: "已完成任务：" + taskId
				};
			} catch (err) {
				return {
					ok: false,
					message: apiErrorMessage(err)
				};
			}
		}
	});
}
/** Tool: delete a task. */
function ticktickDeleteTool(ctx) {
	return defineTool$1({
		name: "ticktick_delete",
		description: "删除滴答清单任务：taskId 必填；projectId 可省略（自动查找）。删除不可恢复，请先确认。",
		parameters: {
			taskId: {
				type: "string",
				required: true,
				description: "任务 id"
			},
			projectId: {
				type: "string",
				description: "清单 id（省略时自动查找）"
			}
		},
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					ok: {
						type: "boolean",
						required: true
					},
					message: {
						type: "string",
						required: true
					}
				}
			},
			render: (_args, value) => text(String(value.message ?? ""))
		},
		async execute(args) {
			const taskId = (args.taskId ?? "").trim();
			if (taskId === "") return {
				ok: false,
				message: "缺少 taskId"
			};
			try {
				let projectId = (args.projectId ?? "").trim();
				if (projectId === "") {
					const resolved = await resolveProjectId(ctx, taskId);
					if (resolved === null) return {
						ok: false,
						message: "找不到任务 " + taskId + "：请用 ticktick_tasks 确认，或显式提供 projectId。"
					};
					projectId = resolved.projectId;
				}
				await ctx.api.deleteTask(projectId, taskId);
				return {
					ok: true,
					message: "已删除任务：" + taskId
				};
			} catch (err) {
				return {
					ok: false,
					message: apiErrorMessage(err)
				};
			}
		}
	});
}
/** Tool: one-shot sync (pull summary or push with dedupe). */
function ticktickSyncTool(ctx) {
	return defineTool$1({
		name: "ticktick_sync",
		description: "一键同步滴答清单。direction=pull（默认）：汇总拉取各清单未完成任务（completed: true 拉已完成）；direction=push：把 tasks 数组中的任务创建进滴答清单，按「清单内标题去重」跳过已存在的任务（重复执行不会产生副本），返回创建/跳过明细。",
		parameters: {
			direction: {
				type: "string",
				description: "pull（默认，拉取汇总）或 push（推送去重创建）"
			},
			tasks: {
				type: "array",
				description: "push 模式要同步的任务数组，每项 { title, projectId?, projectName?, dueDate?, priority?, tags?, content? }",
				items: {
					type: "object",
					additionalProperties: true
				}
			},
			completed: {
				type: "boolean",
				description: "pull 模式：设为 true 拉取已完成任务"
			},
			limit: {
				type: "number",
				description: "pull 模式返回条数上限（默认 200）"
			}
		},
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					ok: {
						type: "boolean",
						required: true
					},
					message: {
						type: "string",
						required: true
					},
					pulled: {
						type: "array",
						items: {
							type: "object",
							additionalProperties: true
						}
					},
					created: {
						type: "array",
						items: {
							type: "object",
							additionalProperties: true
						}
					},
					skipped: {
						type: "array",
						items: {
							type: "object",
							additionalProperties: true
						}
					},
					failed: {
						type: "array",
						items: {
							type: "object",
							additionalProperties: true
						}
					}
				}
			},
			render: (_args, value) => text(String(value.message ?? ""))
		},
		async execute(args) {
			const direction = (args.direction ?? "pull").trim().toLowerCase();
			try {
				if (direction === "push") {
					const list = Array.isArray(args.tasks) ? args.tasks : [];
					if (list.length === 0) return {
						ok: false,
						message: "push 模式需要 tasks 数组（至少一个任务）"
					};
					const projects = await fetchProjects(ctx);
					const existingByProject = /* @__PURE__ */ new Map();
					for (const project of projects) {
						if (project.closed === true) continue;
						const data = await ctx.api.getProjectData(project.id);
						existingByProject.set(project.id, new Set((data.tasks ?? []).map((t) => t.title.trim().toLowerCase()).filter(Boolean)));
					}
					const inboxData = await ctx.api.getProjectData(INBOX_PROJECT.id);
					existingByProject.set(INBOX_PROJECT.id, new Set((inboxData.tasks ?? []).map((t) => t.title.trim().toLowerCase()).filter(Boolean)));
					const created = [];
					const skipped = [];
					const failed = [];
					const warnings = [];
					for (const item of list) {
						const { payload, error, warnings: itemWarnings } = buildTaskPayload(item ?? {}, projects);
						if (itemWarnings !== void 0) warnings.push(...itemWarnings);
						if (error !== void 0) {
							failed.push({
								title: titleOf(item),
								error
							});
							continue;
						}
						const key = (payload.title ?? "").trim().toLowerCase();
						const projectKey = payload.projectId !== void 0 ? payload.projectId : "inbox";
						const pool = existingByProject.get(projectKey) ?? /* @__PURE__ */ new Set();
						if (key !== "" && pool.has(key)) {
							skipped.push({
								id: "",
								title: payload.title ?? "?",
								projectId: payload.projectId ?? ""
							});
							continue;
						}
						try {
							const task = await ctx.api.createTask(payload);
							created.push({
								id: task.id,
								title: task.title,
								projectId: task.projectId
							});
							pool.add(key);
						} catch (err) {
							failed.push({
								title: titleOf(item),
								error: apiErrorMessage(err)
							});
						}
					}
					const lines = [
						...created.map((c) => `- 已创建 ${c.title}（id: ${c.id}）`),
						...skipped.map((s) => `- 已存在，跳过 ${s.title}`),
						...failed.map((f) => `- 失败 ${f.title}：${f.error}`),
						...warnings
					];
					return {
						ok: failed.length === 0,
						message: "同步完成：创建 " + created.length + "，跳过（已存在）" + skipped.length + "，失败 " + failed.length + "：\n" + lines.join("\n"),
						created,
						skipped,
						failed
					};
				}
				const { tasks } = await pullTasks(ctx, {
					completed: args.completed === true,
					limit: args.limit
				});
				const title = args.completed === true ? "已完成任务" : "未完成任务";
				const grouped = /* @__PURE__ */ new Map();
				for (const task of tasks) {
					const label = priorityLabel(task.priority);
					const line = `- ${task.title}（${dueLabel(task.dueDate)}${label ? "，" + label : ""}）id: ${task.id}`;
					const bucket = grouped.get(task.projectName) ?? [];
					bucket.push(line);
					grouped.set(task.projectName, bucket);
				}
				const lines = [];
				for (const [name, bucket] of grouped) {
					lines.push("【" + name + "】" + bucket.length + " 个");
					lines.push(...bucket);
				}
				const pulled = tasks.map((t) => ({
					id: t.id,
					projectId: t.projectId,
					projectName: t.projectName,
					title: t.title,
					dueDate: t.dueDate ?? null,
					priority: t.priority ?? null,
					tags: t.tags ?? null,
					status: t.status ?? null
				}));
				return {
					ok: true,
					message: "已同步 " + tasks.length + " 个" + title + "（按清单分组）：\n" + (lines.join("\n") || "（无）"),
					pulled
				};
			} catch (err) {
				return {
					ok: false,
					message: apiErrorMessage(err)
				};
			}
		}
	});
}
/** Human-readable API error message. */
function apiErrorMessage(err) {
	if (err instanceof TickTickApiError) return err.message;
	return String(err instanceof Error ? err.message : err);
}
/** Build every tool bound to the shared context. */
function buildTools(ctx) {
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
		ticktickSyncTool(ctx)
	];
}
//#endregion
//#region src/routes.ts
/** Route paths. */
const TICKTICK_API = {
	config: "/api/dsh-ticktick/config",
	oauthStart: "/api/dsh-ticktick/oauth/start",
	oauthCallback: "/api/dsh-ticktick/oauth/callback",
	oauthFinish: "/api/dsh-ticktick/oauth/finish",
	oauthRefresh: "/api/dsh-ticktick/oauth/refresh",
	lists: "/api/dsh-ticktick/lists",
	tasks: "/api/dsh-ticktick/tasks",
	tasksComplete: "/api/dsh-ticktick/tasks/complete"
};
/** Cap on JSON request bodies. */
const MAX_JSON_BODY_BYTES = 256 * 1024;
/** Strict loopback fence for the non-callback routes. */
function isLoopbackRequest(request) {
	const address = request.socket.remoteAddress;
	if (address !== "127.0.0.1" && address !== "::1" && address !== "::ffff:127.0.0.1") return false;
	const host = request.headers.host;
	if (typeof host !== "string") return false;
	let hostUrl;
	try {
		hostUrl = new URL(`http://${host}`);
	} catch {
		return false;
	}
	if (hostUrl.hostname !== "127.0.0.1" && hostUrl.hostname !== "localhost" && hostUrl.hostname !== "[::1]") return false;
	if (request.headers["sec-fetch-site"] === "cross-site") return false;
	const origin = request.headers.origin;
	if (origin === void 0) return true;
	try {
		return new URL(origin).host === hostUrl.host;
	} catch {
		return false;
	}
}
/** Callback route fence: loopback client + host header, any origin (cross-site navigation from the OAuth provider is expected). */
function isLoopbackCallbackRequest(request) {
	const address = request.socket.remoteAddress;
	if (address !== "127.0.0.1" && address !== "::1" && address !== "::ffff:127.0.0.1") return false;
	const host = request.headers.host;
	if (typeof host !== "string") return false;
	try {
		const hostUrl = new URL(`http://${host}`);
		return hostUrl.hostname === "127.0.0.1" || hostUrl.hostname === "localhost" || hostUrl.hostname === "[::1]";
	} catch {
		return false;
	}
}
/** One JSON response. */
function writeJson(res, status, body) {
	const payload = JSON.stringify(body);
	res.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"referrer-policy": "no-referrer"
	});
	res.end(payload);
}
/** One HTML response (used only by the OAuth callback page). */
function writeHtml(res, status, title, body) {
	const html = "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><title>" + title + "</title><style>body{font-family:system-ui,-apple-system,sans-serif;display:flex;align-items:center;justify-content:center;min-height:90vh;margin:0;background:#f6f7f9;color:#1f2328}.card{background:#fff;border:1px solid #e2e5e9;border-radius:12px;padding:32px 40px;max-width:520px;box-shadow:0 1px 3px rgba(0,0,0,.08)}h1{font-size:18px;margin:0 0 12px}p{font-size:14px;line-height:1.7;margin:0}</style></head><body><div class=\"card\"><h1>" + title + "</h1><p>" + body + "</p></div></body></html>";
	res.writeHead(status, {
		"content-type": "text/html; charset=utf-8",
		"referrer-policy": "no-referrer"
	});
	res.end(html);
}
/** Read a JSON request body (undefined when too large or unparseable). */
async function readJsonBody(req) {
	const chunks = [];
	let size = 0;
	for await (const chunk of req) {
		const buffer = chunk;
		size += buffer.length;
		if (size > MAX_JSON_BODY_BYTES) return void 0;
		chunks.push(buffer);
	}
	try {
		const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
		return typeof parsed === "object" && parsed !== null ? parsed : void 0;
	} catch {
		return;
	}
}
/** Extract a string query parameter. */
function queryParam(req, name) {
	try {
		return new URL(req.url ?? "", "http://localhost").searchParams.get(name) ?? "";
	} catch {
		return "";
	}
}
/** Error message for API failures. */
function apiError(err) {
	if (err instanceof TickTickApiError) return err.message;
	return String(err instanceof Error ? err.message : err);
}
/**
* Build every /api/dsh-ticktick route (exact paths).
* @param deps - store, api client, and OAuth flow.
* @returns the route list.
*/
function makeRoutes(deps) {
	const { store, api, flow } = deps;
	const guard = (req, res, method) => {
		if (!isLoopbackRequest(req)) {
			writeJson(res, 403, { error: "forbidden: loopback-only" });
			return false;
		}
		if (req.method !== method) {
			writeJson(res, 405, { error: `method not allowed: ${req.method}` });
			return false;
		}
		return true;
	};
	return [
		{
			kind: "exact",
			path: TICKTICK_API.config,
			handler: async (req, res) => {
				const method = req.method ?? "GET";
				if (method === "GET") {
					if (!guard(req, res, "GET")) return;
					writeJson(res, 200, await store.view());
					return;
				}
				if (method === "POST") {
					if (!guard(req, res, "POST")) return;
					const body = await readJsonBody(req);
					if (body === void 0) {
						writeJson(res, 400, { error: "invalid JSON body" });
						return;
					}
					writeJson(res, 200, await store.patch(body));
					return;
				}
				writeJson(res, 405, { error: `method not allowed: ${method}` });
			}
		},
		{
			kind: "exact",
			path: TICKTICK_API.oauthStart,
			handler: async (req, res) => {
				if (!guard(req, res, "POST")) return;
				const view = await store.view();
				if (!view.configured) {
					writeJson(res, 400, { error: "未配置 client_id / client_secret：请先在设置面板填写开放平台凭据。" });
					return;
				}
				const { authorizeUrl } = await flow.begin(store);
				writeJson(res, 200, {
					authorizeUrl,
					redirectUri: view.redirectUri,
					region: view.region
				});
			}
		},
		{
			kind: "exact",
			path: TICKTICK_API.oauthCallback,
			handler: async (req, res) => {
				if (!isLoopbackCallbackRequest(req)) {
					writeHtml(res, 403, "授权失败", "回调请求来自非本机地址，已拒绝。");
					return;
				}
				const code = queryParam(req, "code");
				const state = queryParam(req, "state");
				const error = queryParam(req, "error");
				if (error !== "") {
					writeHtml(res, 400, "授权失败", "滴答清单返回错误：" + error + "。请重试或使用手动粘贴 code 的方式。");
					return;
				}
				if (!flow.consume(state)) {
					writeHtml(res, 400, "授权失败", "state 校验未通过（授权流程可能已过期或重复）。请重新点击「开始授权」。");
					return;
				}
				if (code === "") {
					writeHtml(res, 400, "授权失败", "回调中没有 code 参数。");
					return;
				}
				const result = await exchangeCode(store, code);
				if (!result.ok) {
					writeHtml(res, 400, "授权失败", "令牌交换失败：" + result.message);
					return;
				}
				writeHtml(res, 200, "授权成功", "滴答清单授权已完成，令牌已保存。现在可以关闭此页面，回到 DSH 设置面板或继续对话。");
			}
		},
		{
			kind: "exact",
			path: TICKTICK_API.oauthFinish,
			handler: async (req, res) => {
				if (!guard(req, res, "POST")) return;
				const body = await readJsonBody(req);
				if (body === void 0) {
					writeJson(res, 400, { error: "invalid JSON body" });
					return;
				}
				let code = typeof body.code === "string" ? body.code.trim() : "";
				if (code === "" && typeof body.redirectUrl === "string") try {
					code = new URL(body.redirectUrl).searchParams.get("code") ?? "";
				} catch {
					code = "";
				}
				if (code === "") {
					writeJson(res, 400, { error: "缺少 code（或无法从 redirectUrl 提取 code）" });
					return;
				}
				const result = await exchangeCode(store, code);
				const view = await store.view();
				if (!result.ok) {
					writeJson(res, 200, {
						ok: false,
						message: result.message,
						view
					});
					return;
				}
				writeJson(res, 200, {
					ok: true,
					message: result.message,
					view
				});
			}
		},
		{
			kind: "exact",
			path: TICKTICK_API.oauthRefresh,
			handler: async (req, res) => {
				if (!guard(req, res, "POST")) return;
				const result = await refreshTokens(store);
				const view = await store.view();
				writeJson(res, 200, {
					ok: result.ok,
					message: result.message,
					view
				});
			}
		},
		{
			kind: "exact",
			path: TICKTICK_API.lists,
			handler: async (req, res) => {
				if (!guard(req, res, "GET")) return;
				try {
					const projects = await api.getProjects();
					writeJson(res, 200, {
						ok: true,
						lists: [{
							id: INBOX_PROJECT.id,
							name: INBOX_PROJECT.name
						}, ...projects.filter((p) => p.closed !== true).map((p) => ({
							id: p.id,
							name: p.name
						}))]
					});
				} catch (err) {
					writeJson(res, 200, {
						ok: false,
						error: apiError(err),
						authRequired: err instanceof TickTickApiError && err.authRequired
					});
				}
			}
		},
		{
			kind: "exact",
			path: TICKTICK_API.tasks,
			handler: async (req, res) => {
				const method = req.method ?? "GET";
				if (method === "GET") {
					if (!guard(req, res, "GET")) return;
					const projectId = queryParam(req, "projectId");
					const completed = queryParam(req, "completed") === "true";
					try {
						const open = (await api.getProjects()).filter((p) => p.closed !== true);
						const targets = [];
						if (projectId !== "") if (projectId === INBOX_PROJECT.id) targets.push(INBOX_PROJECT);
						else targets.push(...open.filter((p) => p.id === projectId));
						else targets.push(INBOX_PROJECT, ...open);
						const tasks = [];
						for (const project of targets) {
							const raw = completed ? await api.getCompletedTasks(project.id) : (await api.getProjectData(project.id)).tasks ?? [];
							for (const task of raw) tasks.push({
								id: task.id,
								projectId: task.projectId,
								projectName: project.name,
								title: task.title,
								dueDate: task.dueDate,
								priority: task.priority,
								isCompleted: completed
							});
						}
						tasks.sort((a, b) => {
							return (a.dueDate !== void 0 ? new Date(a.dueDate).getTime() : Number.MAX_SAFE_INTEGER) - (b.dueDate !== void 0 ? new Date(b.dueDate).getTime() : Number.MAX_SAFE_INTEGER);
						});
						writeJson(res, 200, {
							ok: true,
							tasks: tasks.slice(0, 200)
						});
					} catch (err) {
						writeJson(res, 200, {
							ok: false,
							error: apiError(err),
							authRequired: err instanceof TickTickApiError && err.authRequired
						});
					}
					return;
				}
				if (method === "POST") {
					if (!guard(req, res, "POST")) return;
					const body = await readJsonBody(req);
					if (body === void 0) {
						writeJson(res, 400, { error: "invalid JSON body" });
						return;
					}
					try {
						const { payload, error, warnings } = buildTaskPayload(body, await api.getProjects());
						if (error !== void 0) {
							writeJson(res, 200, {
								ok: false,
								error
							});
							return;
						}
						const task = await api.createTask(payload);
						writeJson(res, 200, {
							ok: true,
							message: "已创建任务：" + String(task.title) + ((warnings?.length ?? 0) > 0 ? "\n" + warnings.join("\n") : ""),
							task: {
								id: task.id,
								title: task.title,
								projectId: task.projectId
							},
							...warnings !== void 0 ? { warnings } : {}
						});
					} catch (err) {
						writeJson(res, 200, {
							ok: false,
							error: apiError(err),
							authRequired: err instanceof TickTickApiError && err.authRequired
						});
					}
					return;
				}
				writeJson(res, 405, { error: `method not allowed: ${method}` });
			}
		},
		{
			kind: "exact",
			path: TICKTICK_API.tasksComplete,
			handler: async (req, res) => {
				if (!guard(req, res, "POST")) return;
				const body = await readJsonBody(req);
				if (body === void 0) {
					writeJson(res, 400, { error: "invalid JSON body" });
					return;
				}
				const taskId = typeof body.taskId === "string" ? body.taskId.trim() : "";
				let projectId = typeof body.projectId === "string" ? body.projectId.trim() : "";
				if (taskId === "") {
					writeJson(res, 400, { error: "缺少 taskId" });
					return;
				}
				try {
					if (projectId === "") {
						const targets = [INBOX_PROJECT, ...(await api.getProjects()).filter((p) => p.closed !== true)];
						for (const project of targets) if (((await api.getProjectData(project.id)).tasks ?? []).some((t) => t.id === taskId)) {
							projectId = project.id;
							break;
						}
					}
					if (projectId === "") {
						writeJson(res, 200, {
							ok: false,
							error: "找不到任务 " + taskId
						});
						return;
					}
					await api.completeTask(projectId, taskId);
					writeJson(res, 200, {
						ok: true,
						message: "已完成任务：" + taskId
					});
				} catch (err) {
					writeJson(res, 200, {
						ok: false,
						error: apiError(err),
						authRequired: err instanceof TickTickApiError && err.authRequired
					});
				}
			}
		}
	];
}
//#endregion
//#region src/index.ts
/** Stable cordis plugin name. */
const name = "ticktick";
/** Services required before the ticktick surfaces can mount. */
const inject = [
	"tools",
	"systemPrompt",
	"webServer"
];
/** Order of the announcement section within the tool-guidance band. */
const SECTION_ORDER = 160;
/** Model-facing announcement: plugin presence, capabilities, and limits. */
const TICKTICK_GUIDANCE = "本机已安装 dsh-ticktick 插件（滴答清单 TickTick 同步）：配置一次开放平台凭据并完成 OAuth 授权后，可用 ticktick_tasks 拉取各清单任务、ticktick_add 创建任务、ticktick_complete 完成、ticktick_update 更新、ticktick_delete 删除、ticktick_lists 查看清单，ticktick_sync 一键同步（pull 汇总 / push 按标题去重创建）。授权流程：ticktick_config 填入 client_id/client_secret（在 developer.dida365.com 或 developer.ticktick.com 创建应用，注册回调地址 http://127.0.0.1:3080/api/dsh-ticktick/oauth/callback 或自定义 redirectUri）→ ticktick_oauth_start 获取授权链接 → 用户浏览器授权后自动回调，或把 code 交给 ticktick_oauth_finish。凭据与令牌存 ~/.dsh/dsh-ticktick.json（权限 0600），ticktick_status 查看状态（不回显密钥）。也可在 Web 设置页「TickTick」面板中配置、授权与快捷添加。用户提到「滴答清单 / TickTick / Dida365 / 同步任务 / 待办」时即指本插件，请据此协作。";
/**
* Mount the ticktick tools, routes, and announcement.
* @param ctx - host plugin context carrying tools/systemPrompt/webServer.
* @param config - plugin config from the composition row.
*/
function apply(ctx, config) {
	const announceToAgent = config?.announceToAgent !== false;
	const enabled = config?.enabled !== false;
	const store = new TickTickStore();
	const api = new TickTickApi(store);
	const flow = new OAuthFlow();
	const toolContext = {
		store,
		api,
		flow
	};
	let disposeTools;
	let disposeRoutes;
	let disposeSection;
	const sync = () => {
		if (disposeTools !== void 0) {
			disposeTools();
			disposeTools = void 0;
		}
		if (disposeRoutes !== void 0) {
			disposeRoutes();
			disposeRoutes = void 0;
		}
		if (disposeSection !== void 0) {
			disposeSection();
			disposeSection = void 0;
		}
		if (!enabled) return;
		disposeTools = ctx.effect(() => {
			const disposers = buildTools(toolContext).map((tool) => ctx.tools.register(tool));
			return () => {
				for (const dispose of disposers) dispose();
			};
		}, "dsh-ticktick: tools");
		disposeRoutes = ctx.effect(() => {
			const disposers = makeRoutes({
				store,
				api,
				flow
			}).map((route) => ctx.webServer.register(route));
			return () => {
				for (const dispose of disposers) dispose();
			};
		}, "dsh-ticktick: routes");
		if (announceToAgent) disposeSection = ctx.systemPrompt.section({
			name: "plugin:dsh-ticktick",
			order: SECTION_ORDER,
			text: TICKTICK_GUIDANCE
		});
	};
	sync();
}
//#endregion
export { ALLOWED_TAGS, ENDPOINTS, INBOX_PROJECT, OAUTH_SCOPE, OAuthFlow, TICKTICK_API, TICKTICK_GUIDANCE, TickTickApi, TickTickApiError, TickTickStore, apply, buildAuthorizeUrl, buildTaskPayload, configPath, defineTool, escapeHashes, exchangeCode, guardTags, hasTightHash, inject, localTimeZone, makeRoutes, mask, name, newOAuthState, normalizeDate, normalizePriority, refreshTokens, sanitizeTask, ticktickAddTool, ticktickListsTool, ticktickStatusTool, ticktickSyncTool, ticktickTasksTool };
