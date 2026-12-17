# Working 行步骤计时实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 Pi 的 working 行实时显示当前步骤及其已用时间（`Thinking · 15.3s` 等）。

**Architecture:** 新增纯逻辑模块 `step-status.ts` 维护步骤状态机与格式化；`tool-collapse.ts` 把扩展事件喂给它，并每 100ms 调用 `ctx.ui.setWorkingMessage` 刷新。

**Tech Stack:** TypeScript（Node 原生类型擦除运行）、`node:test`、Pi 扩展 API。

**Spec:** `docs/superpowers/specs/2026-12-17-working-step-status-design.md`

## Global Constraints

- 不新增依赖；不修改 Pi 本体。
- 只用可类型擦除的 TS 语法（不用 `enum`、构造参数属性、`namespace`）；沿用现有 tab 缩进。
- 注释仅用于防错，只写结论。
- 测试命令在 `C:/Users/Polyaris/ai_workspace/pi-tool-collapse` 下运行：`npm test`；单文件用 `node --import ./test/pi-hooks.mjs --test "test/<file>"`；命令加超时。
- 每个 Task 结束后按 `AGENTS.md` 提交。

## Review Focus

- 同一步骤内连续事件重复到达：不应重置计时。
- 并行工具同名（都叫 `Bash`）：按 `id` 区分步骤，切换时计时仍归零。
- 工具名在流式工具调用时缺失、到 `tool_execution_end` 前才得知：标签更新但不重置计时。
- 流式中断、`agent_settled`、`session_shutdown`、`/reload`：恢复默认 `Working` 且定时器停止，不再刷新。
- 时长边界：`59999ms` 显示 `59.9s`，`60000ms` 显示 `1:00`。

---

### Task 1: 步骤状态机 `step-status.ts`

**Files:**
- Create: `step-status.ts`
- Test: `test/step-status.test.ts`

**Interfaces:**
- Produces:
  - `type StreamPhase = "thinking" | "text" | "toolcall"`
  - `interface ToolIdentity { id?: string; name?: string }`
  - `interface StepSnapshot { label: string; elapsedMs: number }`
  - `function formatElapsed(ms: number): string`
  - `function formatStepStatus(label: string, elapsedMs: number): string`
  - `class StepTracker { constructor(clock?: () => number); streamPhase(phase: StreamPhase, tool?: ToolIdentity): void; endStream(): void; toolStart(id: string, name?: string): void; toolEnd(id: string): void; reset(): void; current(): StepSnapshot | null }`

行为规则：
- 内部状态：`running: Array<{ id: string; name?: string }>`（按开始顺序）、`stream: { key: string; label: string } | null`、`startedKey: string | null`、`startedAt: number`。
- 当前显示步骤：`running` 非空取 `running[0]`（key `tool:<id>`，label `Using <name>`，空名用 `Tool`）；否则取 `stream`；都无则 `null`。
- `streamPhase("thinking")` → key `thinking`、label `Thinking`；`"text"` → key `text`、label `Replying`；`"toolcall"` → key `tool:${tool?.id ?? ""}`、label `Using <name>`（空名 `Tool`）。
- `endStream()` 清空 `stream`；`toolStart` 追加到 `running`（同 id 不重复追加）；`toolEnd` 从 `running` 移除；`reset()` 清空 `running`、`stream` 与计时。
- 当前显示步骤的 key 变化（或从 `null` 变为非空）时 `startedAt = clock()`；key 不变则保留。
- `current()` 返回 `{ label, elapsedMs: Math.max(0, clock() - startedAt) }`；无步骤返回 `null`。
- `formatElapsed`：`< 60000ms` 向下取整到 0.1s 输出 `${tenths / 10}s`（如 `15.3s`，负数按 0 处理）；`>= 60000ms` 输出 `分:秒`（秒两位补零，如 `1:15`）。
- `formatStepStatus(label, elapsedMs)` 返回 `${label} · ${formatElapsed(elapsedMs)}`。

- [ ] **Step 1: 写失败测试**

```ts
import assert from "node:assert/strict";
import test from "node:test";
import { StepTracker, formatElapsed, formatStepStatus } from "../step-status.ts";

function makeTracker(now: { value: number }): StepTracker {
	return new StepTracker(() => now.value);
}

test("思考与正文切换时重置计时，同一步骤内不重置", () => {
	const now = { value: 1000 };
	const tracker = makeTracker(now);
	tracker.streamPhase("thinking");
	now.value = 2500;
	assert.deepEqual(tracker.current(), { label: "Thinking", elapsedMs: 1500 });
	tracker.streamPhase("thinking");
	assert.deepEqual(tracker.current(), { label: "Thinking", elapsedMs: 1500 });
	tracker.streamPhase("text");
	assert.deepEqual(tracker.current(), { label: "Replying", elapsedMs: 0 });
});

test("流式工具调用显示真实工具名，缺失时为 Tool", () => {
	const now = { value: 0 };
	const tracker = makeTracker(now);
	tracker.streamPhase("toolcall", { id: "c1", name: "WebSearch" });
	assert.deepEqual(tracker.current(), { label: "Using WebSearch", elapsedMs: 0 });
	tracker.streamPhase("toolcall", { id: "c2" });
	assert.equal(tracker.current()?.label, "Using Tool");
});

test("同一工具从流式进入执行不重置计时，名称后到则更新标签", () => {
	const now = { value: 0 };
	const tracker = makeTracker(now);
	tracker.streamPhase("toolcall", { id: "c1" });
	now.value = 700;
	tracker.toolStart("c1", "Write");
	assert.deepEqual(tracker.current(), { label: "Using Write", elapsedMs: 700 });
});

test("并行同名工具按 id 区分，最早开始者结束后切到下一个并重新计时", () => {
	const now = { value: 0 };
	const tracker = makeTracker(now);
	tracker.endStream();
	tracker.toolStart("a", "Bash");
	now.value = 100;
	tracker.toolStart("b", "Bash");
	assert.deepEqual(tracker.current(), { label: "Using Bash", elapsedMs: 100 });
	now.value = 500;
	tracker.toolEnd("a");
	assert.deepEqual(tracker.current(), { label: "Using Bash", elapsedMs: 0 });
	now.value = 900;
	tracker.toolEnd("b");
	assert.equal(tracker.current(), null);
});

test("endStream 清除流式步骤，reset 清空工具与计时", () => {
	const now = { value: 0 };
	const tracker = makeTracker(now);
	tracker.streamPhase("text");
	tracker.endStream();
	assert.equal(tracker.current(), null);
	tracker.toolStart("a", "Read");
	now.value = 300;
	tracker.reset();
	assert.equal(tracker.current(), null);
	tracker.streamPhase("thinking");
	assert.deepEqual(tracker.current(), { label: "Thinking", elapsedMs: 0 });
});

test("时长格式：不足 60s 保留一位小数，满 60s 为分:秒", () => {
	assert.equal(formatElapsed(0), "0.0s");
	assert.equal(formatElapsed(15300), "15.3s");
	assert.equal(formatElapsed(-50), "0.0s");
	assert.equal(formatElapsed(59999), "59.9s");
	assert.equal(formatElapsed(60000), "1:00");
	assert.equal(formatElapsed(75000), "1:15");
	assert.equal(formatStepStatus("Replying", 15300), "Replying · 15.3s");
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import ./test/pi-hooks.mjs --test "test/step-status.test.ts"`（超时 60s）
Expected: 失败，提示找不到模块 `../step-status.ts`

- [ ] **Step 3: 实现 `step-status.ts`**

按 Interfaces 与行为规则实现 `StepTracker` 与两个格式化函数。

- [ ] **Step 4: 运行测试确认通过**

Run: `npm test`（超时 120s）
Expected: 全部通过

- [ ] **Step 5: 提交**

```bash
git add step-status.ts test/step-status.test.ts
git commit -m "feat: add step status tracker and formatting"
```

---

### Task 2: 接入 `tool-collapse.ts`

**Files:**
- Modify: `tool-collapse.ts`
- Test: `test/tool-collapse.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `StepTracker`、`formatStepStatus`。
- Produces: 无新导出。

接入规则：
- 扩展内创建 `const stepTracker = new StepTracker()` 与 `let stepTicker: ReturnType<typeof setInterval> | undefined`。
- `renderStep()`：`stepTracker.current()` 为 `null` 时停止定时器，并在 `ctxRef?.mode === "tui"` 时调用 `ctxRef.ui.setWorkingMessage()`；非空时在 TUI 下调用 `ctxRef.ui.setWorkingMessage(formatStepStatus(label, elapsedMs))`，并在定时器未启动时以 100ms 启动 `setInterval(renderStep, 100)`。
- `message_start`（assistant）：`stepTracker.endStream()` 后 `renderStep()`。
- `message_update`（assistant）：`thinking_delta` → `streamPhase("thinking")`；`text_delta` → `streamPhase("text")`；`toolcall_start` / `toolcall_delta` → 取 `event.assistantMessageEvent.partial.content[contentIndex]` 为 toolCall 块时 `streamPhase("toolcall", { id, name })`；随后 `renderStep()`。
- `message_end`（assistant）：`stepTracker.endStream()` 后 `renderStep()`。
- `tool_execution_start`：`ctxRef = ctx`；`stepTracker.toolStart(event.toolCallId, event.toolName)`；`renderStep()`。
- `tool_execution_end`：`ctxRef = ctx`；`stepTracker.toolEnd(event.toolCallId)`；`renderStep()`。
- `agent_settled`、`session_tree`、`session_start`：`stepTracker.reset()` 并 `renderStep()`（`session_start` 另停定时器）。
- `session_shutdown`：停止定时器、`stepTracker.reset()`；`ctxRef?.mode === "tui"` 时调用 `ctxRef.ui.setWorkingMessage()`。

- [ ] **Step 1: 扩展测试桩并写失败测试**

在 `test/tool-collapse.test.ts` 的 `createHarness()` 中：`calls` 增加 `workingMessages: [] as (string | undefined)[]`，`ui` 增加 `setWorkingMessage: (message?: string) => { calls.workingMessages.push(message); }`。然后追加：

```ts
test("working 行跟踪当前步骤与已过时间", (t) => {
	t.mock.timers.enable({ apis: ["setInterval", "Date"] });
	const harness = createHarness();
	const { ctx, calls } = mountTuiEditor(harness);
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
	assert.equal(calls.workingMessages.at(-1), undefined);
});

test("agent_settled 与会话关闭后恢复默认 Working 并停止计时", (t) => {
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
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import ./test/pi-hooks.mjs --test "test/tool-collapse.test.ts"`（超时 120s）
Expected: 两个新测试失败（`workingMessages` 为空，断言得到 `undefined`）

- [ ] **Step 3: 按接入规则修改 `tool-collapse.ts`**

- [ ] **Step 4: 运行全部测试确认通过**

Run: `npm test`（超时 120s）
Expected: 全部通过

- [ ] **Step 5: 提交**

```bash
git add tool-collapse.ts test/tool-collapse.test.ts
git commit -m "feat: show current step and elapsed time in working line"
```
