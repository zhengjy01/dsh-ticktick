window.__ModuleLoader__.load({
	id: "dsh-ticktick",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		let react_jsx_runtime = require("react/jsx-runtime");
		//#region src/client/api.ts
		/** Error carrying the route's JSON error message. */
		var TickTickApiError = class extends Error {
			constructor(message) {
				super(message);
				this.name = "TickTickApiError";
			}
		};
		/** Parse a JSON response or throw a TickTickApiError. */
		async function readJson(response) {
			let body;
			try {
				body = await response.json();
			} catch {
				throw new TickTickApiError(`HTTP ${response.status}: invalid JSON response`);
			}
			if (!response.ok) throw new TickTickApiError(typeof body === "object" && body !== null && typeof body.error === "string" ? body.error : `HTTP ${response.status}`);
			return body;
		}
		/** Plain fetch helper with an error wrapper. */
		async function request(path, init) {
			let response;
			try {
				response = await fetch(path, init);
			} catch (error) {
				throw new TickTickApiError("网络请求失败: " + String(error instanceof Error ? error.message : error));
			}
			return readJson(response);
		}
		/** The ticktick panel API. */
		var TickTickApi = class {
			async getConfig() {
				return request("/api/dsh-ticktick/config");
			}
			async setConfig(patch) {
				return request("/api/dsh-ticktick/config", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(patch)
				});
			}
			async oauthStart() {
				return request("/api/dsh-ticktick/oauth/start", { method: "POST" });
			}
			async oauthFinish(code, redirectUrl) {
				return request("/api/dsh-ticktick/oauth/finish", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						code,
						redirectUrl
					})
				});
			}
			async oauthRefresh() {
				return request("/api/dsh-ticktick/oauth/refresh", { method: "POST" });
			}
			async lists() {
				return request("/api/dsh-ticktick/lists");
			}
			async tasks(projectId, completed) {
				const params = new URLSearchParams();
				if (projectId !== "") params.set("projectId", projectId);
				if (completed) params.set("completed", "true");
				const suffix = params.toString();
				return request("/api/dsh-ticktick/tasks" + (suffix !== "" ? "?" + suffix : ""));
			}
			async addTask(input) {
				return request("/api/dsh-ticktick/tasks", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(input)
				});
			}
			async completeTask(taskId, projectId) {
				return request("/api/dsh-ticktick/tasks/complete", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						taskId,
						projectId
					})
				});
			}
		};
		//#endregion
		//#region src/client/TickTickSettingsPanel.tsx
		/**
		* TickTick settings panel — rendered inside the web settings page
		* (settings.section entry). Connection setup (region, client id/secret,
		* redirect URI), the OAuth authorize flow (popup + manual code paste +
		* token refresh), a quick-add box, and the current incomplete tasks with
		* one-click complete. Plain React, inline styles only.
		*/
		/** Module-level API client (stateless; the component closes over it). */
		const api = new TickTickApi();
		/** One shared style sheet (kept tiny and theme-agnostic). */
		const s = {
			card: {
				display: "flex",
				flexDirection: "column",
				gap: "10px",
				maxWidth: "620px",
				padding: "14px 16px",
				borderRadius: "10px",
				border: "1px solid rgba(128,128,128,0.3)",
				fontSize: "13px",
				color: "inherit"
			},
			title: {
				fontWeight: 600,
				fontSize: "13px",
				margin: 0
			},
			status: {
				fontSize: "12px",
				opacity: .85
			},
			statusWarn: {
				fontSize: "12px",
				opacity: .9,
				color: "#c9763a"
			},
			row: {
				display: "flex",
				gap: "6px",
				alignItems: "center"
			},
			input: {
				width: "100%",
				boxSizing: "border-box",
				padding: "5px 8px",
				borderRadius: "6px",
				border: "1px solid rgba(128,128,128,0.35)",
				background: "rgba(128,128,128,0.08)",
				color: "inherit",
				fontSize: "12px"
			},
			select: {
				padding: "4px 6px",
				borderRadius: "6px",
				border: "1px solid rgba(128,128,128,0.35)",
				background: "rgba(128,128,128,0.08)",
				color: "inherit",
				fontSize: "12px"
			},
			flex: { flex: 1 },
			button: {
				padding: "4px 10px",
				borderRadius: "6px",
				cursor: "pointer",
				border: "1px solid rgba(128,128,128,0.4)",
				background: "rgba(128,128,128,0.14)",
				color: "inherit",
				fontSize: "12px",
				whiteSpace: "nowrap"
			},
			msg: {
				fontSize: "12px",
				whiteSpace: "pre-wrap",
				wordBreak: "break-all",
				opacity: .9
			},
			taskRow: {
				display: "flex",
				gap: "8px",
				alignItems: "center",
				fontSize: "12px",
				padding: "3px 0",
				borderBottom: "1px solid rgba(128,128,128,0.12)"
			},
			taskTitle: {
				flex: 1,
				overflow: "hidden",
				textOverflow: "ellipsis",
				whiteSpace: "nowrap"
			},
			taskMeta: {
				opacity: .7,
				fontSize: "11px",
				whiteSpace: "nowrap"
			},
			hint: {
				fontSize: "11px",
				opacity: .75,
				lineHeight: 1.6
			}
		};
		/** Status line for the current config view. */
		function statusText(view) {
			if (view === null) return "加载中…";
			if (!view.configured) return "未配置 — 在 developer.dida365.com（或 developer.ticktick.com）创建应用，填入 client_id / client_secret 后开始授权。";
			if (!view.authorized) return "凭据已保存（client_id " + view.clientIdMasked + "），尚未授权 — 点击「开始授权」并登录滴答清单。";
			return "已授权 · 区域 " + view.region + " · 令牌更新于 " + view.tokenUpdatedAt;
		}
		/** Compact due label for the task list. */
		function dueLabel(dueDate) {
			if (dueDate === void 0 || dueDate === "") return "";
			const date = new Date(dueDate);
			if (Number.isNaN(date.getTime())) return dueDate;
			const diff = date.getTime() - Date.now();
			const day = 1440 * 60 * 1e3;
			if (diff < 0) return "已逾期";
			if (diff < day) return "今天";
			if (diff < 2 * day) return "明天";
			return date.getMonth() + 1 + "/" + date.getDate();
		}
		/** The settings panel component. */
		function TickTickSettingsPanel() {
			const [view, setView] = (0, react.useState)(null);
			const [region, setRegion] = (0, react.useState)("cn");
			const [clientId, setClientId] = (0, react.useState)("");
			const [clientSecret, setClientSecret] = (0, react.useState)("");
			const [redirectUri, setRedirectUri] = (0, react.useState)("");
			const [code, setCode] = (0, react.useState)("");
			const [lists, setLists] = (0, react.useState)([]);
			const [archived, setArchived] = (0, react.useState)([]);
			const [tasks, setTasks] = (0, react.useState)([]);
			const [quickTitle, setQuickTitle] = (0, react.useState)("");
			const [quickList, setQuickList] = (0, react.useState)("");
			const [quickDate, setQuickDate] = (0, react.useState)("");
			const [quickPriority, setQuickPriority] = (0, react.useState)("none");
			const [busy, setBusy] = (0, react.useState)(false);
			const [msg, setMsg] = (0, react.useState)("");
			const refreshConfig = (0, react.useCallback)(async () => {
				try {
					const next = await api.getConfig();
					setView(next);
					setRegion(next.region);
					setRedirectUri(next.redirectUri);
				} catch (error) {
					setMsg("读取配置失败: " + String(error instanceof Error ? error.message : error));
				}
			}, []);
			/** Reload tasks and lists once authorized. */
			const refreshData = (0, react.useCallback)(async () => {
				const current = view;
				if (current === null || !current.authorized) return;
				try {
					const [listResult, taskResult] = await Promise.all([api.lists(), api.tasks("", false)]);
					if (listResult.ok && listResult.lists !== void 0) {
						setLists(listResult.lists);
						setArchived(listResult.archivedLists ?? []);
						if (quickList === "") setQuickList(listResult.lists[0]?.id ?? "");
					}
					if (taskResult.ok && taskResult.tasks !== void 0) setTasks(taskResult.tasks);
				} catch (error) {
					setMsg("加载任务失败: " + String(error instanceof Error ? error.message : error));
				}
			}, [view, quickList]);
			(0, react.useEffect)(() => {
				refreshConfig();
			}, [refreshConfig]);
			(0, react.useEffect)(() => {
				refreshData();
			}, [refreshData]);
			(0, react.useEffect)(() => {
				const onFocus = () => {
					refreshData();
				};
				window.addEventListener("focus", onFocus);
				return () => window.removeEventListener("focus", onFocus);
			}, [refreshData]);
			/** Run one async panel action with busy/message bookkeeping. */
			const run = async (action) => {
				setBusy(true);
				setMsg("");
				try {
					const result = await action();
					if (result !== void 0) setMsg(result.message);
				} catch (error) {
					setMsg("操作失败: " + String(error instanceof Error ? error.message : error));
				} finally {
					setBusy(false);
				}
			};
			const save = () => {
				run(async () => {
					const next = await api.setConfig({
						region,
						clientId,
						clientSecret,
						redirectUri
					});
					setView(next);
					return { message: next.configured ? "凭据已保存，可开始授权。" : "配置已清除。" };
				});
			};
			const clear = () => {
				run(async () => {
					const next = await api.setConfig({ reset: true });
					setView(next);
					setClientId("");
					setClientSecret("");
					return { message: "凭据与令牌已清除。" };
				});
			};
			const authorize = () => {
				run(async () => {
					const result = await api.oauthStart();
					window.open(result.authorizeUrl, "_blank", "noopener");
					return { message: "已在新标签页打开滴答清单授权页。授权完成后会自动跳回本机回调；若停留在回调地址，复制地址栏 URL（或其中的 code）粘贴到下方完成。" };
				});
			};
			const finish = () => {
				run(async () => {
					const result = await api.oauthFinish(code, "");
					setView(result.view);
					setCode("");
					if (result.ok) await refreshData();
					return { message: (result.ok ? "[ok] " : "[failed] ") + result.message };
				});
			};
			const refreshTokens = () => {
				run(async () => {
					const result = await api.oauthRefresh();
					setView(result.view);
					return { message: (result.ok ? "[ok] " : "[failed] ") + result.message };
				});
			};
			const quickAdd = () => {
				run(async () => {
					const input = {
						title: quickTitle,
						projectId: quickList,
						priority: quickPriority
					};
					if (quickDate !== "") input.dueDate = quickDate;
					const result = await api.addTask(input);
					if (result.ok) {
						setQuickTitle("");
						setQuickDate("");
						await refreshData();
					}
					return { message: result.ok ? result.message ?? "已创建" : "[failed] " + (result.error ?? "") };
				});
			};
			const complete = (taskId, projectId) => {
				run(async () => {
					const result = await api.completeTask(taskId, projectId);
					if (result.ok) await refreshData();
					return { message: result.ok ? "已完成。" : "[failed] " + (result.error ?? "") };
				});
			};
			const authorized = Boolean(view && view.authorized);
			const configured = Boolean(view && view.configured);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				style: s.card,
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						style: s.title,
						children: "TickTick 滴答清单"
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						style: authorized ? s.status : s.statusWarn,
						children: statusText(view)
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						style: s.row,
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("select", {
							style: s.select,
							value: region,
							onChange: (event) => setRegion(event.target.value),
							disabled: busy,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
								value: "cn",
								children: "Dida365（国内）"
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
								value: "intl",
								children: "TickTick（国际版）"
							})]
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							style: s.hint,
							children: "开放平台：developer.dida365.com / developer.ticktick.com"
						})]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
						style: s.input,
						placeholder: "client_id",
						value: clientId,
						onChange: (event) => setClientId(event.target.value)
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
						style: s.input,
						type: "password",
						placeholder: "client_secret",
						value: clientSecret,
						onChange: (event) => setClientSecret(event.target.value)
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
						style: s.input,
						placeholder: "redirectUri（需与开放平台注册的一致，默认 http://127.0.0.1:3080/api/dsh-ticktick/oauth/callback）",
						value: redirectUri,
						onChange: (event) => setRedirectUri(event.target.value)
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						style: s.row,
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								style: s.button,
								onClick: save,
								disabled: busy,
								children: "保存凭据"
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								style: s.button,
								onClick: clear,
								disabled: busy || !configured,
								children: "清除"
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								style: s.button,
								onClick: authorize,
								disabled: busy || !configured,
								children: "开始授权"
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								style: s.button,
								onClick: refreshTokens,
								disabled: busy || !authorized,
								children: "刷新令牌"
							})
						]
					}),
					configured && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						style: s.row,
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
							style: {
								...s.input,
								...s.flex
							},
							placeholder: "授权后若未自动完成，粘贴回调地址或 code",
							value: code,
							onChange: (event) => setCode(event.target.value)
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							style: s.button,
							onClick: finish,
							disabled: busy || code.trim() === "",
							children: "完成授权"
						})]
					}),
					authorized && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							style: s.row,
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
									style: {
										...s.input,
										...s.flex
									},
									placeholder: "任务标题（如：写周报）",
									value: quickTitle,
									onChange: (event) => setQuickTitle(event.target.value)
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("select", {
									style: s.select,
									value: quickList,
									onChange: (event) => setQuickList(event.target.value),
									children: [
										lists.length === 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
											value: "",
											children: "（无清单）"
										}),
										lists.map((list) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
											value: list.id,
											children: list.name
										}, list.id)),
										archived.length > 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("optgroup", {
											label: "已归档（" + archived.length + "）",
											children: archived.map((list) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
												value: list.id,
												children: list.name
											}, list.id))
										})
									]
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
									style: s.input,
									type: "date",
									value: quickDate,
									onChange: (event) => setQuickDate(event.target.value)
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("select", {
									style: s.select,
									value: quickPriority,
									onChange: (event) => setQuickPriority(event.target.value),
									children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
											value: "none",
											children: "无"
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
											value: "low",
											children: "低"
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
											value: "medium",
											children: "中"
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
											value: "high",
											children: "高"
										})
									]
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
									style: s.button,
									onClick: quickAdd,
									disabled: busy || quickTitle.trim() === "",
									children: "添加"
								})
							]
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							style: s.hint,
							children: [
								"未完成任务（",
								tasks.length,
								"）："
							]
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", { children: [tasks.length === 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							style: s.hint,
							children: "（无）"
						}), tasks.map((task) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							style: s.taskRow,
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
									style: {
										...s.button,
										padding: "1px 8px"
									},
									onClick: () => complete(task.id, task.projectId),
									disabled: busy,
									children: "完成"
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									style: s.taskTitle,
									title: task.title,
									children: task.title
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									style: s.taskMeta,
									children: task.projectName
								}),
								task.dueDate !== void 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									style: s.taskMeta,
									children: dueLabel(task.dueDate)
								})
							]
						}, task.id))] })
					] }),
					msg !== "" && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						style: s.msg,
						children: msg
					})
				]
			});
		}
		//#endregion
		//#region src/client/index.ts
		/** Required services. */
		const inject = ["slots"];
		/**
		* Register the TickTick settings page.
		* @param ctx - client root context.
		*/
		function apply(ctx) {
			try {
				ctx.slots.inject("settings.section", () => ctx.slots.register({
					name: "settings.section",
					id: "ticktick",
					order: 310,
					label: () => "TickTick"
				}, TickTickSettingsPanel));
			} catch (error) {
				console.warn("[dsh-ticktick] settings panel registration failed:", error);
			}
		}
		//#endregion
		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});

//# sourceMappingURL=client.js.map