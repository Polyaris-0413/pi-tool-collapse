import assert from "node:assert/strict";
import test from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import extension from "../tool-collapse.ts";

type Handler = (...args: any[]) => any;

function createHarness(settings: Record<string, unknown> = {}) {
	const handlers = new Map<string, Handler>();
	const entryRenderers = new Map<string, Function>();
	const toolRenderers: Function[] = [];
	const appendedEntries: Array<{ customType: string; data: unknown }> = [];
	const effectiveSettings = { hideThinkingBlock: true, outputPad: 1, ...settings };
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
		},
		getSettings: () => effectiveSettings,
	};
	extension(pi as unknown as ExtensionAPI);
	return { handlers, entryRenderers, toolRenderers, appendedEntries, settings: effectiveSettings };
}

const theme = { fg: (token: string, text: string) => `<${token}>${text}</${token}>` };

function renderEntry(
	entryRenderers: Map<string, Function>,
	data: unknown,
	expanded = false,
): string[] | undefined {
	const component = entryRenderers.get("tool-collapse")!(
		{ type: "custom", customType: "tool-collapse", data },
		{ expanded },
		theme,
	);
	return component?.render(1000);
}

function createCtx(mode: string) {
	const calls = {
		labels: [] as (string | undefined)[],
		editorFactories: [] as unknown[],
		notifications: [] as [string, string | undefined][],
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
	};
	return { ctx: { mode, ui }, calls };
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

test("entry 渲染器输出带主题配色的一行摘要并遵循 outputPad", () => {
	const { entryRenderers } = createHarness();
	const expected =
		" <toolTitle>Thinking</toolTitle><dim> × 2</dim><dim> · </dim>" +
		"<toolTitle>Read</toolTitle><dim> × 5</dim><dim> · </dim>" +
		"<toolTitle>Bash</toolTitle><dim> × 3</dim><dim> · </dim>" +
		"<toolTitle>Edit</toolTitle><dim> × 2</dim><dim> · </dim>" +
		"<toolTitle>Write</toolTitle><dim> × 1</dim><dim> · </dim>" +
		"<toolTitle>Tool</toolTitle><dim> × 1</dim>";
	const data = { thinking: 2, read: 5, bash: 3, edit: 2, write: 1, tool: 1 };
	const lines = renderEntry(entryRenderers, data)!;
	assert.equal(lines[0]!.trimEnd(), expected);

	const padded = renderEntry(createHarness({ outputPad: 3 }).entryRenderers, data)!;
	assert.equal(padded[0]!.trimEnd(), `   ${expected.slice(1)}`);

	assert.deepEqual(renderEntry(entryRenderers, data, true), lines);
});

test("entry 渲染器兜底损坏数据与全 0", () => {
	const { entryRenderers } = createHarness();
	assert.equal(renderEntry(entryRenderers, undefined), undefined);
	assert.equal(renderEntry(entryRenderers, { thinking: 0, read: 0, bash: 0, edit: 0, write: 0, tool: 0 }), undefined);
	const partial = renderEntry(entryRenderers, { read: 2 })!;
	assert.equal(partial[0]!.trimEnd(), " <toolTitle>Read</toolTitle><dim> × 2</dim>");
});

test("turn_end 只累计计数，agent_settled 每次回复只追加一条汇总 entry", () => {
	const { handlers, appendedEntries } = createHarness();
	const turnEnd = handlers.get("turn_end")!;
	const settled = handlers.get("agent_settled")!;
	assert.equal(
		turnEnd({
			message: {
				role: "assistant",
				content: [
					{ type: "thinking", thinking: "a" },
					{ type: "toolCall", name: "read" },
				],
			},
		}),
		undefined,
	);
	turnEnd({
		message: {
			role: "assistant",
			content: [
				{ type: "thinking", thinking: "b" },
				{ type: "toolCall", name: "read" },
				{ type: "toolCall", name: "bash" },
			],
		},
	});
	turnEnd({ message: { role: "user", content: [] } });
	assert.deepEqual(appendedEntries, []);
	settled({ aborted: false });
	assert.deepEqual(appendedEntries, [
		{
			customType: "tool-collapse",
			data: { thinking: 2, read: 2, bash: 1, edit: 0, write: 0, tool: 0 },
		},
	]);
	settled({ aborted: false });
	assert.equal(appendedEntries.length, 1);
});

test("中止的回复仍追加已累计的汇总，空回复不追加", () => {
	const { handlers, appendedEntries } = createHarness();
	const turnEnd = handlers.get("turn_end")!;
	const settled = handlers.get("agent_settled")!;
	turnEnd({ message: { role: "assistant", content: [{ type: "thinking", thinking: "x" }] } });
	settled({ aborted: true });
	assert.deepEqual(appendedEntries, [
		{ customType: "tool-collapse", data: { thinking: 1, read: 0, bash: 0, edit: 0, write: 0, tool: 0 } },
	]);
	turnEnd({ message: { role: "assistant", content: [{ type: "text", text: "hi" }] } });
	settled({ aborted: false });
	assert.equal(appendedEntries.length, 1);
});

test("session_start 在 TUI 隐藏 thinking 标签并安装编辑器，仅在设置关闭时警告", () => {
	const tui = createHarness();
	const tuiCalls = createCtx("tui");
	tui.handlers.get("session_start")!({}, tuiCalls.ctx);
	assert.deepEqual(tuiCalls.calls.labels, [""]);
	assert.equal(tuiCalls.calls.editorFactories.length, 1);
	assert.equal(typeof tuiCalls.calls.editorFactories[0], "function");
	assert.deepEqual(tuiCalls.calls.notifications, []);

	const visible = createHarness({ hideThinkingBlock: false });
	const visibleCtx = createCtx("tui");
	visible.handlers.get("session_start")!({}, visibleCtx.ctx);
	assert.equal(visibleCtx.calls.notifications.length, 1);
	assert.equal(visibleCtx.calls.notifications[0]![1], "warning");

	const rpc = createHarness({ hideThinkingBlock: false });
	const rpcCtx = createCtx("rpc");
	rpc.handlers.get("session_start")!({}, rpcCtx.ctx);
	assert.deepEqual(rpcCtx.calls.labels, []);
	assert.deepEqual(rpcCtx.calls.editorFactories, []);
	assert.deepEqual(rpcCtx.calls.notifications, []);
});

test("CollapseEditor 吞掉展开快捷键（含重绑后的键）且其它输入照常进入编辑器", () => {
	const { handlers } = createHarness();
	const ctx = createCtx("tui");
	handlers.get("session_start")!({}, ctx.ctx);
	const factory = ctx.calls.editorFactories[0] as Function;

	const bindings: Record<string, string> = {
		"app.tools.expand": "\x0f",
		"app.thinking.toggle": "\x14",
	};
	const keybindings = { matches: (data: string, id: string) => bindings[id] === data };
	const tui = { requestRender() {} };
	const editorTheme = { borderColor: (s: string) => s };
	const editor = factory(tui, editorTheme, keybindings);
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

test("session_shutdown 仅在 TUI 恢复编辑器", () => {
	const { handlers } = createHarness();
	const tuiCtx = createCtx("tui");
	handlers.get("session_shutdown")!({}, tuiCtx.ctx);
	assert.deepEqual(tuiCtx.calls.editorFactories, [undefined]);

	const rpcCtx = createCtx("rpc");
	handlers.get("session_shutdown")!({}, rpcCtx.ctx);
	assert.deepEqual(rpcCtx.calls.editorFactories, []);
});
