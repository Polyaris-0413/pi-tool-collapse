import assert from "node:assert/strict";
import test from "node:test";
import { AssistantMessageComponent, initTheme, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import extension, { ENTRY_TYPE, LIVE_REVISION } from "../tool-collapse.ts";

type Handler = (...args: any[]) => any;
type BranchEntry = Record<string, any>;

function createHarness(settings: Record<string, unknown> = {}) {
	const handlers = new Map<string, Handler>();
	const entryRenderers = new Map<string, Function>();
	const toolRenderers: Function[] = [];
	const appendedEntries: Array<{ customType: string; data: unknown }> = [];
	const effectiveSettings = { hideThinkingBlock: true, outputPad: 1, ...settings };
	let branch: BranchEntry[] = [];
	let nextId = 1;
	const pi = {
		on(event: string, handler: Handler) {
			handlers.set(event, handler);
		},
		registerEntryRenderer(customType: string, renderer: Function) {
			entryRenderers.set(customType, renderer);
		},
		registerToolRenderer(resolver: Function) {
			toolRenderers.push(resolver);
		},
		appendEntry(customType: string, data?: unknown) {
			appendedEntries.push({ customType, data });
			branch.push({ type: "custom", id: `c${nextId++}`, customType, data });
		},
		getSettings: () => effectiveSettings,
	};
	extension(pi as unknown as ExtensionAPI);
	const makeCtx = (mode: string, initialBranch?: BranchEntry[]) => {
		if (initialBranch) branch = initialBranch;
		const calls = {
			labels: [] as (string | undefined)[],
			editorFactories: [] as unknown[],
			notifications: [] as [string, string | undefined][],
			workingMessages: [] as (string | undefined)[],
			workingIndicators: [] as unknown[],
			renders: 0,
		};
		const ui = {
			setHiddenThinkingLabel: (label?: string) => {
				calls.labels.push(label);
			},
			setEditorComponent: (factory: unknown) => {
				calls.editorFactories.push(factory);
			},
			notify: (message: string, type?: string) => {
				calls.notifications.push([message, type]);
			},
			setWorkingMessage: (message?: string) => {
				calls.workingMessages.push(message);
			},
			setWorkingIndicator: (options?: unknown) => {
				calls.workingIndicators.push(options);
			},
		};
		const ctx = {
			mode,
			ui,
			sessionManager: {
				getBranch: () => branch,
				getLeafId: () => branch.at(-1)?.id ?? null,
			},
		};
		return {
			ctx,
			calls,
			tui: {
				requestRender: () => {
					calls.renders++;
				},
			},
		};
	};
	return {
		handlers,
		entryRenderers,
		toolRenderers,
		appendedEntries,
		makeCtx,
		getBranch: () => branch,
	};
}

const theme = { fg: (token: string, text: string) => `<${token}>${text}</${token}>` };

function renderEntry(
	entryRenderers: Map<string, Function>,
	entry: { id?: string; data?: unknown },
	expanded = false,
): string[] | undefined {
	const component = entryRenderers.get(ENTRY_TYPE)!(
		{ type: "custom", customType: ENTRY_TYPE, id: entry.id ?? "c0", data: entry.data },
		{ expanded },
		theme,
	);
	return component?.render(1000);
}

function assistant(id: string, content: unknown[]) {
	return { type: "message", id, message: { role: "assistant", content } };
}

function user(id: string) {
	return { type: "message", id, message: { role: "user", content: [{ type: "text", text: "hi" }] } };
}

function toolResult(id: string) {
	return { type: "message", id, message: { role: "toolResult", content: [] } };
}

function mountTuiEditor(harness: ReturnType<typeof createHarness>) {
	const tui = harness.makeCtx("tui");
	harness.handlers.get("session_start")!({}, tui.ctx);
	const factory = tui.calls.editorFactories[0] as Function;
	factory(tui.tui, { borderColor: (s: string) => s }, { matches: () => false });
	return { ...tui, fakeTui: tui.tui };
}

test("工具渲染器隐藏任意工具行（零高度 self shell）", () => {
	const { toolRenderers } = createHarness();
	for (const name of ["read", "mcp__x"]) {
		const rendered = toolRenderers[0](name, () => undefined);
		assert.equal(rendered.renderShell, "self");
		assert.deepEqual(rendered.renderCall({}).render(80), []);
		assert.deepEqual(rendered.renderResult({}).render(80), []);
	}
});

test("entry 渲染器汇总其后直到下一条用户消息的 assistant 计数，并遵循 outputPad", () => {
	const harness = createHarness();
	const branch = [
		{ type: "custom", id: "c1", customType: ENTRY_TYPE, data: { v: LIVE_REVISION } },
		assistant("a1", [
			{ type: "thinking", thinking: "a" },
			{ type: "toolCall", name: "read" },
			{ type: "toolCall", name: "read" },
		]),
		toolResult("t1"),
		assistant("a2", [
			{ type: "thinking", thinking: "b" },
			{ type: "toolCall", name: "bash" },
			{ type: "toolCall", name: "grep" },
		]),
		user("u2"),
		assistant("a3", [{ type: "thinking", thinking: "c" }, { type: "toolCall", name: "bash" }]),
	];
	harness.handlers.get("session_start")!({}, harness.makeCtx("tui", branch).ctx);
	const expected =
		" <muted>Thinking</muted><dim> × 2</dim><dim> · </dim>" +
		"<muted>Read</muted><dim> × 2</dim><dim> · </dim>" +
		"<muted>Bash</muted><dim> × 1</dim><dim> · </dim>" +
		"<muted>Tool</muted><dim> × 1</dim>";
	const lines = renderEntry(harness.entryRenderers, { id: "c1", data: { v: LIVE_REVISION } })!;
	assert.equal(lines[0]!.trimEnd(), expected);
	assert.deepEqual(renderEntry(harness.entryRenderers, { id: "c1" }, true), lines);

	const padded = createHarness({ outputPad: 3 });
	padded.handlers.get("session_start")!({}, padded.makeCtx("tui", branch).ctx);
	assert.equal(renderEntry(padded.entryRenderers, { id: "c1" })![0]!.trimEnd(), `   ${expected.slice(1)}`);
});

test("entry 计数随其后追加的 assistant 消息增长（缓存按 leaf 失效）", () => {
	const harness = createHarness();
	const branch = [{ type: "custom", id: "c1", customType: ENTRY_TYPE, data: { v: LIVE_REVISION } }];
	harness.handlers.get("session_start")!({}, harness.makeCtx("tui", branch).ctx);
	assert.deepEqual(renderEntry(harness.entryRenderers, { id: "c1", data: { v: LIVE_REVISION } }), []);
	branch.push(assistant("a1", [{ type: "thinking", thinking: "a" }, { type: "toolCall", name: "read" }]));
	assert.equal(renderEntry(harness.entryRenderers, { id: "c1", data: { v: LIVE_REVISION } })![0]!.trimEnd(), " <muted>Thinking</muted><dim> × 1</dim><dim> · </dim><muted>Read</muted><dim> × 1</dim>");
	branch.push(toolResult("t1"));
	branch.push(assistant("a2", [{ type: "toolCall", name: "read" }]));
	assert.equal(renderEntry(harness.entryRenderers, { id: "c1", data: { v: LIVE_REVISION } })![0]!.trimEnd(), " <muted>Thinking</muted><dim> × 1</dim><dim> · </dim><muted>Read</muted><dim> × 2</dim>");
});

test("旧会话同组多条 entry 仅最后一条渲染，较早 entry 返回 undefined 避免宿主添加空行", () => {
	const harness = createHarness();
	const branch = [
		{ type: "custom", id: "c1", customType: ENTRY_TYPE, data: { v: LIVE_REVISION } },
		assistant("a1", [{ type: "toolCall", name: "read" }]),
		{ type: "custom", id: "c2", customType: ENTRY_TYPE, data: { v: LIVE_REVISION } },
		assistant("a2", [{ type: "toolCall", name: "bash" }]),
	];
	harness.handlers.get("session_start")!({}, harness.makeCtx("tui", branch).ctx);
	assert.equal(renderEntry(harness.entryRenderers, { id: "c1", data: { v: LIVE_REVISION } }), undefined);
	assert.equal(
		renderEntry(harness.entryRenderers, { id: "c2", data: { v: LIVE_REVISION } })![0]!.trimEnd(),
		" <muted>Read</muted><dim> × 1</dim><dim> · </dim><muted>Bash</muted><dim> × 1</dim>",
	);
});

test("含可见 text 的 assistant 消息结束当前组，后续消息另起一行", () => {
	const harness = createHarness();
	const branch = [
		{ type: "custom", id: "c1", customType: ENTRY_TYPE, data: { v: LIVE_REVISION } },
		assistant("a1", [{ type: "thinking", thinking: "a" }, { type: "toolCall", name: "read" }]),
		{ type: "custom", id: "c2", customType: ENTRY_TYPE, data: { v: LIVE_REVISION } },
		assistant("a2", [
			{ type: "thinking", thinking: "b" },
			{ type: "text", text: "第一段" },
			{ type: "toolCall", name: "bash" },
		]),
		{ type: "custom", id: "c3", customType: ENTRY_TYPE, data: { v: LIVE_REVISION } },
		assistant("a3", [{ type: "toolCall", name: "read" }, { type: "text", text: "第二段" }]),
	];
	harness.handlers.get("session_start")!({}, harness.makeCtx("tui", branch).ctx);
	assert.equal(renderEntry(harness.entryRenderers, { id: "c1", data: { v: LIVE_REVISION } }), undefined);
	assert.equal(
		renderEntry(harness.entryRenderers, { id: "c2", data: { v: LIVE_REVISION } })![0]!.trimEnd(),
		" <muted>Thinking</muted><dim> × 2</dim><dim> · </dim><muted>Read</muted><dim> × 1</dim><dim> · </dim><muted>Bash</muted><dim> × 1</dim>",
	);
	assert.equal(
		renderEntry(harness.entryRenderers, { id: "c3", data: { v: LIVE_REVISION } })![0]!.trimEnd(),
		" <muted>Read</muted><dim> × 1</dim>",
	);
});

test("仅空白 text 不结束组；组尾可以是无 entry 的纯 text 消息", () => {
	const harness = createHarness();
	const branch = [
		{ type: "custom", id: "c1", customType: ENTRY_TYPE, data: { v: LIVE_REVISION } },
		assistant("a1", [{ type: "toolCall", name: "read" }]),
		{ type: "custom", id: "c2", customType: ENTRY_TYPE, data: { v: LIVE_REVISION } },
		assistant("a2", [{ type: "text", text: "   " }, { type: "toolCall", name: "bash" }]),
		assistant("a3", [{ type: "text", text: "完成" }]),
	];
	harness.handlers.get("session_start")!({}, harness.makeCtx("tui", branch).ctx);
	assert.equal(renderEntry(harness.entryRenderers, { id: "c1", data: { v: LIVE_REVISION } }), undefined);
	assert.equal(
		renderEntry(harness.entryRenderers, { id: "c2", data: { v: LIVE_REVISION } })![0]!.trimEnd(),
		" <muted>Read</muted><dim> × 1</dim><dim> · </dim><muted>Bash</muted><dim> × 1</dim>",
	);
});

test("组内无可见 text 时最后 entry 仍渲染，并在用户消息处截止", () => {
	const harness = createHarness();
	const branch = [
		{ type: "custom", id: "c1", customType: ENTRY_TYPE, data: { v: LIVE_REVISION } },
		assistant("a1", [{ type: "toolCall", name: "read" }]),
		{ type: "custom", id: "c2", customType: ENTRY_TYPE, data: { v: LIVE_REVISION } },
		assistant("a2", [{ type: "toolCall", name: "bash" }]),
		user("u1"),
		assistant("a3", [{ type: "toolCall", name: "edit" }]),
	];
	harness.handlers.get("session_start")!({}, harness.makeCtx("tui", branch).ctx);
	assert.equal(renderEntry(harness.entryRenderers, { id: "c1", data: { v: LIVE_REVISION } }), undefined);
	assert.equal(
		renderEntry(harness.entryRenderers, { id: "c2", data: { v: LIVE_REVISION } })![0]!.trimEnd(),
		" <muted>Read</muted><dim> × 1</dim><dim> · </dim><muted>Bash</muted><dim> × 1</dim>",
	);
});

test("custom_message 边界截止当前组", () => {
	const harness = createHarness();
	const branch = [
		{ type: "custom", id: "c1", customType: ENTRY_TYPE, data: { v: LIVE_REVISION } },
		assistant("a1", [{ type: "toolCall", name: "read" }]),
		{ type: "custom_message", id: "m1" },
		assistant("a2", [{ type: "toolCall", name: "bash" }]),
	];
	harness.handlers.get("session_start")!({}, harness.makeCtx("tui", branch).ctx);
	assert.equal(
		renderEntry(harness.entryRenderers, { id: "c1", data: { v: LIVE_REVISION } })![0]!.trimEnd(),
		" <muted>Read</muted><dim> × 1</dim>",
	);
});

test("同组后续 assistant 消息复用已有 entry，不追加新 entry 且实时累加计数", () => {
	const harness = createHarness();
	const branch: BranchEntry[] = [];
	harness.handlers.get("session_start")!({}, harness.makeCtx("tui", branch).ctx);
	const messageStart = harness.handlers.get("message_start")!;
	const messageUpdate = harness.handlers.get("message_update")!;
	const messageEnd = harness.handlers.get("message_end")!;
	const ctx = harness.makeCtx("tui").ctx;

	messageStart({ message: { role: "assistant", content: [] } }, ctx);
	messageUpdate(
		{ message: { role: "assistant", content: [{ type: "toolCall", name: "read" }] } },
		ctx,
	);
	messageUpdate(
		{ message: { role: "assistant", content: [{ type: "toolCall", name: "read" }] } },
		ctx,
	);
	assert.equal(harness.appendedEntries.length, 1);
	messageEnd({ message: { role: "assistant", content: [{ type: "toolCall", name: "read" }] } }, ctx);
	branch.push(assistant("a1", [{ type: "toolCall", name: "read" }]));
	assert.equal(
		renderEntry(harness.entryRenderers, { id: "c1", data: { v: LIVE_REVISION } })![0]!.trimEnd(),
		" <muted>Read</muted><dim> × 1</dim>",
	);

	messageStart({ message: { role: "assistant", content: [] } }, ctx);
	messageUpdate(
		{ message: { role: "assistant", content: [{ type: "toolCall", name: "bash" }] } },
		ctx,
	);
	assert.equal(harness.appendedEntries.length, 1);
	messageEnd({ message: { role: "assistant", content: [{ type: "toolCall", name: "bash" }] } }, ctx);
	branch.push(assistant("a2", [{ type: "toolCall", name: "bash" }]));
	assert.equal(
		renderEntry(harness.entryRenderers, { id: "c1", data: { v: LIVE_REVISION } })![0]!.trimEnd(),
		" <muted>Read</muted><dim> × 1</dim><dim> · </dim><muted>Bash</muted><dim> × 1</dim>",
	);
});

test("可见 text 与用户消息边界后，下一条含折叠内容的 assistant 消息追加新 entry", () => {
	const harness = createHarness();
	const branch: BranchEntry[] = [];
	harness.handlers.get("session_start")!({}, harness.makeCtx("tui", branch).ctx);
	const messageStart = harness.handlers.get("message_start")!;
	const messageUpdate = harness.handlers.get("message_update")!;
	const messageEnd = harness.handlers.get("message_end")!;
	const ctx = harness.makeCtx("tui").ctx;

	messageStart({ message: { role: "assistant", content: [] } }, ctx);
	messageUpdate(
		{ message: { role: "assistant", content: [{ type: "thinking", thinking: "x" }] } },
		ctx,
	);
	assert.equal(harness.appendedEntries.length, 1);
	messageEnd({ message: { role: "assistant", content: [{ type: "thinking", thinking: "x" }, { type: "text", text: "第一段" }] } }, ctx);
	branch.push(assistant("a1", [{ type: "thinking", thinking: "x" }, { type: "text", text: "第一段" }]));

	messageStart({ message: { role: "assistant", content: [] } }, ctx);
	messageUpdate(
		{ message: { role: "assistant", content: [{ type: "toolCall", name: "bash" }] } },
		ctx,
	);
	assert.equal(harness.appendedEntries.length, 2);
	messageEnd({ message: { role: "assistant", content: [{ type: "toolCall", name: "bash" }] } }, ctx);
	branch.push(assistant("a2", [{ type: "toolCall", name: "bash" }]));
	assert.equal(
		renderEntry(harness.entryRenderers, { id: "c1", data: { v: LIVE_REVISION } })![0]!.trimEnd(),
		" <muted>Thinking</muted><dim> × 1</dim>",
	);
	assert.equal(
		renderEntry(harness.entryRenderers, { id: "c2", data: { v: LIVE_REVISION } })![0]!.trimEnd(),
		" <muted>Bash</muted><dim> × 1</dim>",
	);

	branch.push(user("u1"));
	messageStart({ message: { role: "assistant", content: [] } }, ctx);
	messageUpdate(
		{ message: { role: "assistant", content: [{ type: "toolCall", name: "read" }] } },
		ctx,
	);
	assert.equal(harness.appendedEntries.length, 3);
});

test("旧版 entry 用 data 兜底渲染，全 0 旧版 entry 不渲染", () => {
	const harness = createHarness();
	harness.handlers.get("session_start")!({}, harness.makeCtx("tui", []).ctx);
	const legacy = { id: "old", data: { thinking: 2, read: 5, bash: 3, edit: 2, write: 1, tool: 1 } };
	assert.equal(
		renderEntry(harness.entryRenderers, legacy)![0]!.trimEnd(),
		" <muted>Thinking</muted><dim> × 2</dim><dim> · </dim>" +
			"<muted>Read</muted><dim> × 5</dim><dim> · </dim>" +
			"<muted>Bash</muted><dim> × 3</dim><dim> · </dim>" +
			"<muted>Edit</muted><dim> × 2</dim><dim> · </dim>" +
			"<muted>Write</muted><dim> × 1</dim><dim> · </dim>" +
			"<muted>Tool</muted><dim> × 1</dim>",
	);
	assert.equal(
		renderEntry(harness.entryRenderers, { id: "partial", data: { read: 2 } })![0]!.trimEnd(),
		" <muted>Read</muted><dim> × 2</dim>",
	);
	assert.equal(renderEntry(harness.entryRenderers, { id: "zero", data: undefined }), undefined);
	assert.equal(
		renderEntry(harness.entryRenderers, { id: "zero", data: { thinking: 0, read: 0, bash: 0, edit: 0, write: 0, tool: 0 } }),
		undefined,
	);
});

test("新版 entry 即使暂时无计数也保留组件，等待计数到达", () => {
	const harness = createHarness();
	harness.handlers.get("session_start")!({}, harness.makeCtx("tui", []).ctx);
	assert.deepEqual(renderEntry(harness.entryRenderers, { id: "live", data: { v: LIVE_REVISION } }), []);
});

test("reload 重建会话时，在 session_start 之前也能按旧会话计数渲染摘要行", () => {
	const oldHarness = createHarness();
	const branch = [
		{ type: "custom", id: "c1", customType: ENTRY_TYPE, data: { v: LIVE_REVISION } },
		assistant("a1", [{ type: "thinking", thinking: "a" }, { type: "toolCall", name: "read" }]),
	];
	const oldCtx = oldHarness.makeCtx("tui", branch);
	oldHarness.handlers.get("session_start")!({}, oldCtx.ctx);
	oldHarness.handlers.get("session_shutdown")!({ type: "session_shutdown", reason: "reload" }, oldCtx.ctx);

	const newHarness = createHarness();
	const lines = renderEntry(newHarness.entryRenderers, { id: "c1", data: { v: LIVE_REVISION } })!;
	assert.equal(
		lines[0]!.trimEnd(),
		" <muted>Thinking</muted><dim> × 1</dim><dim> · </dim><muted>Read</muted><dim> × 1</dim>",
	);

	const started = newHarness.makeCtx("tui", branch);
	newHarness.handlers.get("session_start")!({}, started.ctx);
});

test("助手消息流式出现 thinking/toolCall 时立即追加一条 entry，先于 turn_end 与消息持久化", () => {
	const harness = createHarness();
	const branch: BranchEntry[] = [user("u1")];
	harness.handlers.get("session_start")!({}, harness.makeCtx("tui", branch).ctx);
	const messageStart = harness.handlers.get("message_start")!;
	const messageUpdate = harness.handlers.get("message_update")!;
	const ctx = harness.makeCtx("tui").ctx;

	messageStart({ message: { role: "user", content: [] } }, ctx);
	messageUpdate({ message: { role: "assistant", content: [{ type: "text", text: "hi" }] } }, ctx);
	assert.deepEqual(harness.appendedEntries, []);

	messageUpdate({ message: { role: "assistant", content: [{ type: "thinking", thinking: "   " }] } }, ctx);
	assert.deepEqual(harness.appendedEntries, []);

	messageUpdate({ message: { role: "assistant", content: [{ type: "thinking", thinking: "plan" }] } }, ctx);
	assert.deepEqual(harness.appendedEntries, [{ customType: ENTRY_TYPE, data: { v: LIVE_REVISION } }]);
	assert.equal(harness.entryRenderers.has(ENTRY_TYPE), true);
	assert.equal(harness.getBranch().at(-1)!.type, "custom");

	messageUpdate(
		{ message: { role: "assistant", content: [{ type: "thinking", thinking: "plan" }, { type: "toolCall", name: "read" }] } },
		ctx,
	);
	assert.equal(harness.appendedEntries.length, 1);
});

test("同一条消息内只追加一次；用户消息与 custom_message 边界后追加新 entry", () => {
	const harness = createHarness();
	const branch: BranchEntry[] = [];
	harness.handlers.get("session_start")!({}, harness.makeCtx("tui", branch).ctx);
	const messageStart = harness.handlers.get("message_start")!;
	const messageUpdate = harness.handlers.get("message_update")!;
	const ctx = harness.makeCtx("tui").ctx;
	const thinking = { message: { role: "assistant", content: [{ type: "thinking", thinking: "x" }] } };

	messageStart({ message: { role: "assistant", content: [] } }, ctx);
	messageUpdate(thinking, ctx);
	messageUpdate(thinking, ctx);
	assert.equal(harness.appendedEntries.length, 1);

	branch.push(user("u1"));
	messageUpdate(thinking, ctx);
	assert.equal(harness.appendedEntries.length, 2);

	branch.push({ type: "custom_message", id: "m1" });
	messageUpdate(thinking, ctx);
	assert.equal(harness.appendedEntries.length, 3);

	messageStart({ message: { role: "toolResult", content: [] } }, ctx);
	messageUpdate({ message: { role: "assistant", content: [{ type: "toolCall", name: "read" }] } }, ctx);
	assert.equal(harness.appendedEntries.length, 3);
});

test("助手消息流式期间即按实时计数渲染摘要行", () => {
	const harness = createHarness();
	const branch: BranchEntry[] = [user("u1")];
	harness.handlers.get("session_start")!({}, harness.makeCtx("tui", branch).ctx);
	const messageStart = harness.handlers.get("message_start")!;
	const messageUpdate = harness.handlers.get("message_update")!;
	const ctx = harness.makeCtx("tui").ctx;

	messageStart({ message: { role: "assistant", content: [] } }, ctx);
	messageUpdate(
		{ message: { role: "assistant", content: [{ type: "thinking", thinking: "plan" }] } },
		ctx,
	);
	assert.equal(
		renderEntry(harness.entryRenderers, { id: "c1", data: { v: LIVE_REVISION } })![0]!.trimEnd(),
		" <muted>Thinking</muted><dim> × 1</dim>",
	);

	messageUpdate(
		{
			message: {
				role: "assistant",
				content: [
					{ type: "thinking", thinking: "plan" },
					{ type: "toolCall", name: "read" },
					{ type: "toolCall", name: "bash" },
				],
			},
		},
		ctx,
	);
	assert.equal(
		renderEntry(harness.entryRenderers, { id: "c1", data: { v: LIVE_REVISION } })![0]!.trimEnd(),
		" <muted>Thinking</muted><dim> × 1</dim><dim> · </dim><muted>Read</muted><dim> × 1</dim><dim> · </dim><muted>Bash</muted><dim> × 1</dim>",
	);
});

test("message_end 清除实时计数，消息持久化后不重复计数", () => {
	const harness = createHarness();
	const branch: BranchEntry[] = [];
	harness.handlers.get("session_start")!({}, harness.makeCtx("tui", branch).ctx);
	const messageStart = harness.handlers.get("message_start")!;
	const messageUpdate = harness.handlers.get("message_update")!;
	const messageEnd = harness.handlers.get("message_end")!;
	const ctx = harness.makeCtx("tui").ctx;
	const content = [{ type: "thinking", thinking: "plan" }, { type: "toolCall", name: "read" }];
	const expected = " <muted>Thinking</muted><dim> × 1</dim><dim> · </dim><muted>Read</muted><dim> × 1</dim>";

	messageStart({ message: { role: "assistant", content: [] } }, ctx);
	messageUpdate({ message: { role: "assistant", content } }, ctx);
	assert.equal(renderEntry(harness.entryRenderers, { id: "c1", data: { v: LIVE_REVISION } })![0]!.trimEnd(), expected);

	messageEnd({ message: { role: "assistant", content } }, ctx);
	branch.push(assistant("a1", content));
	assert.equal(renderEntry(harness.entryRenderers, { id: "c1", data: { v: LIVE_REVISION } })![0]!.trimEnd(), expected);
});

test("同组后续消息流式期间在已有计数上叠加实时计数，不新增 entry", () => {
	const harness = createHarness();
	const branch = [
		{ type: "custom", id: "c1", customType: ENTRY_TYPE, data: { v: LIVE_REVISION } },
		assistant("a1", [{ type: "thinking", thinking: "a" }, { type: "toolCall", name: "read" }]),
	];
	harness.handlers.get("session_start")!({}, harness.makeCtx("tui", branch).ctx);
	const messageStart = harness.handlers.get("message_start")!;
	const messageUpdate = harness.handlers.get("message_update")!;
	const ctx = harness.makeCtx("tui").ctx;

	messageStart({ message: { role: "assistant", content: [] } }, ctx);
	messageUpdate(
		{
			message: {
				role: "assistant",
				content: [{ type: "thinking", thinking: "b" }, { type: "toolCall", name: "bash" }],
			},
		},
		ctx,
	);
	assert.equal(harness.appendedEntries.length, 0);
	assert.equal(
		renderEntry(harness.entryRenderers, { id: "c1", data: { v: LIVE_REVISION } })![0]!.trimEnd(),
		" <muted>Thinking</muted><dim> × 2</dim><dim> · </dim><muted>Read</muted><dim> × 1</dim><dim> · </dim><muted>Bash</muted><dim> × 1</dim>",
	);
});

test("新组流式期间只为当前组摘要叠加实时计数，旧组不受影响", () => {
	const harness = createHarness();
	const branch = [
		{ type: "custom", id: "old", customType: ENTRY_TYPE, data: { v: LIVE_REVISION } },
		assistant("a1", [{ type: "toolCall", name: "read" }, { type: "text", text: "完成" }]),
	];
	harness.handlers.get("session_start")!({}, harness.makeCtx("tui", branch).ctx);
	const messageStart = harness.handlers.get("message_start")!;
	const messageUpdate = harness.handlers.get("message_update")!;
	const ctx = harness.makeCtx("tui").ctx;

	messageStart({ message: { role: "assistant", content: [] } }, ctx);
	messageUpdate(
		{
			message: {
				role: "assistant",
				content: [{ type: "thinking", thinking: "next" }, { type: "toolCall", name: "bash" }],
			},
		},
		ctx,
	);
	assert.equal(
		renderEntry(harness.entryRenderers, { id: "old", data: { v: LIVE_REVISION } })![0]!.trimEnd(),
		" <muted>Read</muted><dim> × 1</dim>",
	);
	assert.equal(
		renderEntry(harness.entryRenderers, { id: "c1", data: { v: LIVE_REVISION } })![0]!.trimEnd(),
		" <muted>Thinking</muted><dim> × 1</dim><dim> · </dim><muted>Bash</muted><dim> × 1</dim>",
	);
});

test("turn_end 与 agent_settled 触发重绘，使摘要行反映最新计数", () => {
	const harness = createHarness();
	const mounted = mountTuiEditor(harness);
	const messageUpdate = harness.handlers.get("message_update")!;
	const turnEnd = harness.handlers.get("turn_end")!;
	const settled = harness.handlers.get("agent_settled")!;
	messageUpdate({ message: { role: "assistant", content: [{ type: "toolCall", name: "read" }] } }, mounted.ctx);
	const before = mounted.calls.renders;
	turnEnd({}, mounted.ctx);
	assert.equal(mounted.calls.renders, before + 1);
	settled({ aborted: false }, mounted.ctx);
	assert.equal(mounted.calls.renders, before + 2);
	turnEnd({}, mounted.ctx);
	assert.equal(mounted.calls.renders, before + 2);
});

test("session_start 在 TUI 隐藏 thinking 标签并安装编辑器，仅在设置关闭时警告", () => {
	const tui = createHarness();
	const tuiCalls = tui.makeCtx("tui");
	tui.handlers.get("session_start")!({}, tuiCalls.ctx);
	assert.deepEqual(tuiCalls.calls.labels, [""]);
	assert.equal(tuiCalls.calls.editorFactories.length, 1);
	assert.equal(typeof tuiCalls.calls.editorFactories[0], "function");
	assert.deepEqual(tuiCalls.calls.notifications, []);
	assert.deepEqual(tuiCalls.calls.workingIndicators, [{ frames: [] }]);

	const visible = createHarness({ hideThinkingBlock: false });
	const visibleCtx = visible.makeCtx("tui");
	visible.handlers.get("session_start")!({}, visibleCtx.ctx);
	assert.equal(visibleCtx.calls.notifications.length, 1);
	assert.equal(visibleCtx.calls.notifications[0]![1], "warning");

	const rpc = createHarness({ hideThinkingBlock: false });
	const rpcCtx = rpc.makeCtx("rpc");
	rpc.handlers.get("session_start")!({}, rpcCtx.ctx);
	assert.deepEqual(rpcCtx.calls.labels, []);
	assert.deepEqual(rpcCtx.calls.editorFactories, []);
	assert.deepEqual(rpcCtx.calls.notifications, []);
	assert.deepEqual(rpcCtx.calls.workingIndicators, []);
});

test("CollapseEditor 吞掉展开快捷键（含重绑后的键）且其它输入照常进入编辑器", () => {
	const harness = createHarness();
	const mounted = mountTuiEditor(harness);
	const factory = mounted.calls.editorFactories[0] as Function;

	const bindings: Record<string, string> = {
		"app.tools.expand": "\x0f",
		"app.thinking.toggle": "\x14",
	};
	const keybindings = { matches: (data: string, id: string) => bindings[id] === data };
	const editor = factory(mounted.fakeTui, { borderColor: (s: string) => s }, keybindings);
	assert.equal(editor.embedWorkingStatus, true);

	let expandCalls = 0;
	let toggleCalls = 0;
	editor.onAction("app.tools.expand", () => {
		expandCalls++;
	});
	editor.onAction("app.thinking.toggle", () => {
		toggleCalls++;
	});

	editor.handleInput("\x0f");
	editor.handleInput("\x14");
	assert.equal(expandCalls, 0);
	assert.equal(toggleCalls, 0);
	assert.equal(editor.getText(), "");

	bindings["app.tools.expand"] = "x";
	editor.handleInput("x");
	assert.equal(expandCalls, 0);
	assert.equal(editor.getText(), "");

	editor.handleInput("a");
	assert.equal(editor.getText(), "a");
});

test("session_shutdown 不触碰编辑器（由 pi 重置扩展 UI），仅清空内部状态", () => {
	const harness = createHarness();
	const tuiCtx = harness.makeCtx("tui");
	harness.handlers.get("session_shutdown")!({ type: "session_shutdown", reason: "reload" }, tuiCtx.ctx);
	assert.deepEqual(tuiCtx.calls.editorFactories, []);

	const rpc = createHarness();
	const rpcCtx = rpc.makeCtx("rpc");
	rpc.handlers.get("session_shutdown")!({ type: "session_shutdown", reason: "quit" }, rpcCtx.ctx);
	assert.deepEqual(rpcCtx.calls.editorFactories, []);
});

test("hideThinkingBlock 为 true 时原生 thinking 标签不占行，标签被重置后也不闪行", () => {
	initTheme();
	const message = { role: "assistant", content: [{ type: "thinking", thinking: "plan" }] } as any;
	const component = new AssistantMessageComponent(message, true, undefined, "Thinking...", 1);
	assert.deepEqual(component.render(80), []);
	component.setHiddenThinkingLabel("Thinking...");
	assert.deepEqual(component.render(80), []);
});

test("reload 的 session_shutdown 重新隐藏 thinking 标签，避免重建会话时闪现标签", () => {
	const harness = createHarness();
	const tuiCtx = harness.makeCtx("tui");
	harness.handlers.get("session_shutdown")!({ type: "session_shutdown", reason: "reload" }, tuiCtx.ctx);
	assert.deepEqual(tuiCtx.calls.labels, [""]);

	const quit = createHarness();
	const quitCtx = quit.makeCtx("tui");
	quit.handlers.get("session_shutdown")!({ type: "session_shutdown", reason: "quit" }, quitCtx.ctx);
	assert.deepEqual(quitCtx.calls.labels, []);

	const rpc = createHarness();
	const rpcCtx = rpc.makeCtx("rpc");
	rpc.handlers.get("session_shutdown")!({ type: "session_shutdown", reason: "reload" }, rpcCtx.ctx);
	assert.deepEqual(rpcCtx.calls.labels, []);
});

test("working 行跟踪当前步骤与已过时间", (t) => {
	t.mock.timers.enable({ apis: ["setInterval", "Date"] });
	const harness = createHarness();
	const { ctx, calls } = mountTuiEditor(harness);
	harness.handlers.get("turn_start")!({}, ctx);
	assert.equal(calls.workingMessages.at(-1), "Waiting for response · 0.0s");
	t.mock.timers.tick(200);
	assert.equal(calls.workingMessages.at(-1), "Waiting for response · 0.2s");
	harness.handlers.get("message_start")!({ message: { role: "assistant", content: [] } }, ctx);
	harness.handlers.get("message_update")!(
		{
			message: { role: "assistant", content: [] },
			assistantMessageEvent: { type: "thinking_delta", delta: "x" },
		},
		ctx,
	);
	assert.equal(calls.workingMessages.at(-1), "Thinking · 0.0s");
	t.mock.timers.tick(100);
	assert.equal(calls.workingMessages.at(-1), "Thinking · 0.1s");
	harness.handlers.get("tool_execution_start")!({ toolCallId: "t1", toolName: "Bash" }, ctx);
	assert.equal(calls.workingMessages.at(-1), "Using Bash · 0.0s");
	t.mock.timers.tick(1200);
	assert.equal(calls.workingMessages.at(-1), "Using Bash · 1.2s");
	harness.handlers.get("tool_execution_end")!({ toolCallId: "t1" }, ctx);
	assert.equal(calls.workingMessages.at(-1), "Waiting for response · 0.0s");
	t.mock.timers.tick(300);
	assert.equal(calls.workingMessages.at(-1), "Waiting for response · 0.3s");
});

test("agent_settled 后恢复 Pi 默认并停止计时，会话关闭同样恢复默认", (t) => {
	t.mock.timers.enable({ apis: ["setInterval", "Date"] });
	const harness = createHarness();
	const { ctx, calls } = mountTuiEditor(harness);
	harness.handlers.get("tool_execution_start")!({ toolCallId: "t1", toolName: "Read" }, ctx);
	assert.equal(calls.workingMessages.at(-1), "Using Read · 0.0s");
	harness.handlers.get("agent_settled")!({}, ctx);
	assert.equal(calls.workingMessages.at(-1), undefined);
	const before = calls.workingMessages.length;
	t.mock.timers.tick(500);
	assert.equal(calls.workingMessages.length, before);
	harness.handlers.get("tool_execution_start")!({ toolCallId: "t2", toolName: "Edit" }, ctx);
	harness.handlers.get("session_shutdown")!({ reason: "exit" }, ctx);
	assert.equal(calls.workingMessages.at(-1), undefined);
	const afterClose = calls.workingMessages.length;
	t.mock.timers.tick(500);
	assert.equal(calls.workingMessages.length, afterClose);
});
