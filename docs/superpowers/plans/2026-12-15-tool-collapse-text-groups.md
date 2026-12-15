# tool-collapse 按可见正文分组摘要 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把没有可见 text 块的连续 assistant 消息计数合并到同一条摘要行，仅在含可见 text 的 assistant 消息前换行。

**Architecture:** `summary.ts` 增加纯函数 `hasVisibleText` 判定可见正文；`tool-collapse.ts` 的 `branchCountsFor` 改为按「可见 text 组尾 + 边界」划分组，同组只有最后一个 entry 统计整组 assistant 消息计数并渲染，较早 entry 返回零计数从而渲染为空。entry 追加、UI 隐藏、快捷键、reload 逻辑不变。

**Tech Stack:** TypeScript（Node 原生 type stripping）、`@earendil-works/pi-coding-agent` / `@earendil-works/pi-tui`、`node --test`。

**Spec:** `docs/superpowers/specs/2026-12-15-tool-collapse-design.md`

## Global Constraints

- 摘要行格式：`Thinking × 2 · Read × 5 · Bash × 3 · Edit × 2 · Write × 1 · Tool × 1`，固定顺序 Thinking、Read、Bash、Edit、Write、Tool；`Tool` 为其余全部工具；0 不显示；全 0 不产生行。
- 字符：`×`（U+00D7）、`·`（U+00B7）、分隔符 ` · `。
- 可见 text 定义：content 中存在 `type === "text"` 且 `typeof text === "string"` 且 `text.trim().length > 0` 的块。
- 组边界：含可见 text 的 assistant 消息（属于当前组并结束该组），以及用户消息、`custom_message`、`compaction`、`branch_summary`；`toolResult`、`tool-collapse` entry、无可见 text 的 assistant 消息在组内透明。
- 同组只有最后一个 `tool-collapse` entry 渲染；组内没有可见 text 时最后一个 entry 仍渲染整组计数。
- 其余行为（工具行隐藏、thinking 隐藏、快捷键、reload 重建、旧版 `data` 兜底）保持不变；忽略 `expanded`；不改模型上下文与工具结果。
- 测试命令只用 `npm test`（`node --import ./test/pi-hooks.mjs --test "test/*.test.ts"`），不新增依赖；每个任务结束提交一次。

## Review Focus

1. 流式过程中同组追加新 entry：旧 entry 必须变空、新 entry 显示整组累计（缓存按 leaf 失效）；由 Task 2 的动态追加测试覆盖。
2. 仅空白 `text` 或缺失 `text` 不得结束组；由 Task 1 与 Task 2 的测试覆盖。
3. 组内始终没有可见 text（回复被中止或纯工具循环）不能丢行；由 Task 2 的中止组测试覆盖。
4. 组尾 assistant 消息自身无 entry（只有空白/纯 text，无 thinking/toolCall）时，前一个 entry 仍渲染整组计数；由 Task 2 的空白 text 组测试覆盖。
5. 用户消息与 `custom_message` 边界不得因分组改动失效；由 Task 2 的边界测试覆盖。

---

### Task 1: 可见 text 判定纯函数

**Files:**
- Modify: `summary.ts`
- Test: `test/summary.test.ts`

**Interfaces:**
- Consumes: 现有 `ContentBlock`。
- Produces:
  - `interface ContentBlock` 增加 `text?: string`
  - `hasVisibleText(content: readonly ContentBlock[]): boolean`

- [ ] **Step 1: 写失败的测试**

在 `test/summary.test.ts` 的 import 中加入 `hasVisibleText`，并新增：

```ts
test("hasVisibleText 仅非空白 text 块视为可见正文", () => {
  assert.equal(hasVisibleText([{ type: "text", text: "hi" }]), true);
  assert.equal(hasVisibleText([{ type: "thinking", thinking: "hi" }, { type: "text", text: "  x " }]), true);
  assert.equal(hasVisibleText([{ type: "text", text: "   " }]), false);
  assert.equal(hasVisibleText([{ type: "text", text: "" }]), false);
  assert.equal(hasVisibleText([{ type: "text" }]), false);
  assert.equal(hasVisibleText([{ type: "thinking", thinking: "x" }, { type: "toolCall", name: "read" }]), false);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test`
Expected: FAIL（`hasVisibleText` 未导出）

- [ ] **Step 3: 实现**

`summary.ts` 的 `ContentBlock` 增加可选字段 `text?: string`；新增导出：

```ts
export function hasVisibleText(content: readonly ContentBlock[]): boolean {
  return content.some(
    (block) => block.type === "text" && typeof block.text === "string" && block.text.trim().length > 0,
  );
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `npm test`
Expected: PASS（全部测试通过）

- [ ] **Step 5: 提交**

```bash
git add -- summary.ts test/summary.test.ts
git commit -m "feat: add visible text block detection" -- summary.ts test/summary.test.ts
```

---

### Task 2: 按可见正文分组渲染摘要

**Files:**
- Modify: `tool-collapse.ts`
- Test: `test/tool-collapse.test.ts`

**Interfaces:**
- Consumes: `hasVisibleText(content)` from `./summary.ts`；现有 `countTurn`、`summarySegments`、`CATEGORY_LABELS`、`zeroCounts`、`normalizeCounts`。
- Produces: 无新增导出；`branchCountsFor(entryId): TurnCounts` 语义变为：
  - entry 在其组内不是最后一个 `tool-collapse` entry → 返回 `zeroCounts()`。
  - entry 是组内最后一个 `tool-collapse` entry → 返回从组首到组尾（含含可见 text 的组尾 assistant 消息）全部 assistant 消息的计数之和。
  - 组首为上一个组结束项之后；组结束项为含可见 text 的 assistant 消息（计入该消息）、用户消息、`custom_message`、`compaction`、`branch_summary`、分支末尾。

- [ ] **Step 1: 更新并新增失败测试**

把 `test/tool-collapse.test.ts` 中原测试「entry 计数在遇到下一条 tool-collapse entry 时截止」替换为：

```ts
test("同组无可见 text 的 assistant 消息合并显示在最后一个 entry 上，较早 entry 渲染为空", () => {
	const harness = createHarness();
	const branch = [
		{ type: "custom", id: "c1", customType: "tool-collapse", data: { v: 2 } },
		assistant("a1", [{ type: "toolCall", name: "read" }]),
		{ type: "custom", id: "c2", customType: "tool-collapse", data: { v: 2 } },
		assistant("a2", [{ type: "toolCall", name: "bash" }]),
	];
	harness.handlers.get("session_start")!({}, harness.makeCtx("tui", branch).ctx);
	assert.deepEqual(renderEntry(harness.entryRenderers, { id: "c1", data: { v: 2 } }), []);
	assert.equal(
		renderEntry(harness.entryRenderers, { id: "c2", data: { v: 2 } })![0]!.trimEnd(),
		" <muted>Read</muted><dim> × 1</dim><dim> · </dim><muted>Bash</muted><dim> × 1</dim>",
	);
});
```

并新增以下测试：

```ts
test("含可见 text 的 assistant 消息结束当前组，后续消息另起一行", () => {
	const harness = createHarness();
	const branch = [
		{ type: "custom", id: "c1", customType: "tool-collapse", data: { v: 2 } },
		assistant("a1", [{ type: "thinking", thinking: "a" }, { type: "toolCall", name: "read" }]),
		{ type: "custom", id: "c2", customType: "tool-collapse", data: { v: 2 } },
		assistant("a2", [
			{ type: "thinking", thinking: "b" },
			{ type: "text", text: "第一段" },
			{ type: "toolCall", name: "bash" },
		]),
		{ type: "custom", id: "c3", customType: "tool-collapse", data: { v: 2 } },
		assistant("a3", [{ type: "toolCall", name: "read" }, { type: "text", text: "第二段" }]),
	];
	harness.handlers.get("session_start")!({}, harness.makeCtx("tui", branch).ctx);
	assert.deepEqual(renderEntry(harness.entryRenderers, { id: "c1", data: { v: 2 } }), []);
	assert.equal(
		renderEntry(harness.entryRenderers, { id: "c2", data: { v: 2 } })![0]!.trimEnd(),
		" <muted>Thinking</muted><dim> × 2</dim><dim> · </dim><muted>Read</muted><dim> × 1</dim><dim> · </dim><muted>Bash</muted><dim> × 1</dim>",
	);
	assert.equal(
		renderEntry(harness.entryRenderers, { id: "c3", data: { v: 2 } })![0]!.trimEnd(),
		" <muted>Read</muted><dim> × 1</dim>",
	);
});

test("仅空白 text 不结束组；组尾可以是无 entry 的纯 text 消息", () => {
	const harness = createHarness();
	const branch = [
		{ type: "custom", id: "c1", customType: "tool-collapse", data: { v: 2 } },
		assistant("a1", [{ type: "toolCall", name: "read" }]),
		{ type: "custom", id: "c2", customType: "tool-collapse", data: { v: 2 } },
		assistant("a2", [{ type: "text", text: "   " }, { type: "toolCall", name: "bash" }]),
		assistant("a3", [{ type: "text", text: "完成" }]),
	];
	harness.handlers.get("session_start")!({}, harness.makeCtx("tui", branch).ctx);
	assert.deepEqual(renderEntry(harness.entryRenderers, { id: "c1", data: { v: 2 } }), []);
	assert.equal(
		renderEntry(harness.entryRenderers, { id: "c2", data: { v: 2 } })![0]!.trimEnd(),
		" <muted>Read</muted><dim> × 1</dim><dim> · </dim><muted>Bash</muted><dim> × 1</dim>",
	);
});

test("组内无可见 text 时最后 entry 仍渲染，并在用户消息处截止", () => {
	const harness = createHarness();
	const branch = [
		{ type: "custom", id: "c1", customType: "tool-collapse", data: { v: 2 } },
		assistant("a1", [{ type: "toolCall", name: "read" }]),
		{ type: "custom", id: "c2", customType: "tool-collapse", data: { v: 2 } },
		assistant("a2", [{ type: "toolCall", name: "bash" }]),
		user("u1"),
		assistant("a3", [{ type: "toolCall", name: "edit" }]),
	];
	harness.handlers.get("session_start")!({}, harness.makeCtx("tui", branch).ctx);
	assert.deepEqual(renderEntry(harness.entryRenderers, { id: "c1", data: { v: 2 } }), []);
	assert.equal(
		renderEntry(harness.entryRenderers, { id: "c2", data: { v: 2 } })![0]!.trimEnd(),
		" <muted>Read</muted><dim> × 1</dim><dim> · </dim><muted>Bash</muted><dim> × 1</dim>",
	);
});

test("custom_message 边界截止当前组", () => {
	const harness = createHarness();
	const branch = [
		{ type: "custom", id: "c1", customType: "tool-collapse", data: { v: 2 } },
		assistant("a1", [{ type: "toolCall", name: "read" }]),
		{ type: "custom_message", id: "m1" },
		assistant("a2", [{ type: "toolCall", name: "bash" }]),
	];
	harness.handlers.get("session_start")!({}, harness.makeCtx("tui", branch).ctx);
	assert.equal(
		renderEntry(harness.entryRenderers, { id: "c1", data: { v: 2 } })![0]!.trimEnd(),
		" <muted>Read</muted><dim> × 1</dim>",
	);
});

test("同组追加新 entry 后，旧 entry 隐藏、新 entry 实时显示合并计数", () => {
	const harness = createHarness();
	const branch: BranchEntry[] = [];
	harness.handlers.get("session_start")!({}, harness.makeCtx("tui", branch).ctx);
	const ctx = harness.makeCtx("tui").ctx;

	harness.handlers.get("message_update")!(
		{ message: { role: "assistant", content: [{ type: "toolCall", name: "read" }] } },
		ctx,
	);
	branch.push(assistant("a1", [{ type: "toolCall", name: "read" }]));
	assert.equal(
		renderEntry(harness.entryRenderers, { id: "c1", data: { v: 2 } })![0]!.trimEnd(),
		" <muted>Read</muted><dim> × 1</dim>",
	);

	harness.handlers.get("message_start")!({ message: { role: "assistant", content: [] } }, ctx);
	harness.handlers.get("message_update")!(
		{ message: { role: "assistant", content: [{ type: "toolCall", name: "bash" }] } },
		ctx,
	);
	branch.push(assistant("a2", [{ type: "toolCall", name: "bash" }]));
	assert.deepEqual(renderEntry(harness.entryRenderers, { id: "c1", data: { v: 2 } }), []);
	assert.equal(
		renderEntry(harness.entryRenderers, { id: "c2", data: { v: 2 } })![0]!.trimEnd(),
		" <muted>Read</muted><dim> × 1</dim><dim> · </dim><muted>Bash</muted><dim> × 1</dim>",
	);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test`
Expected: FAIL（同组较早 entry 仍渲染、或组边界/合并计数不符）

- [ ] **Step 3: 实现分组计数**

在 `tool-collapse.ts` 中从 `./summary.ts` 引入 `hasVisibleText`，并改写 `branchCountsFor(entryId)`：

1. 查找 entry 在 branch 中的下标；找不到则返回 `zeroCounts()`（保留缓存写入）。
2. 向前扫描 `idx + 1` 到分支末尾，判断本 entry 是否为组内最后一个 `tool-collapse` entry：
   - 遇到 `type === "custom" && customType === ENTRY_TYPE` → 不是最后一个，计数保持全 0，结束。
   - 遇到组结束项（见下）→ 是最后一个，结束。
   - 其余（`toolResult`、无可见 text 的 assistant 消息、其他 entry）继续扫描。
3. 若为最后一个 entry：从 `idx - 1` 向前扫描，遇到组结束项即停，组首为停点后一项（扫到开头则组首为 0）。再从组首向后累计到组结束：
   - `tool-collapse` entry 跳过（透明）。
   - assistant 消息：累加 `countTurn(entry.message.content)`；若 `hasVisibleText(message.content)` 为真则计入后停止。
   - `toolResult` 跳过。
   - 用户等其他消息、`custom_message`、`compaction`、`branch_summary` 停止（不计数）。
   - 其他 entry 跳过。
4. 组结束项定义：含可见 text 的 assistant 消息、非 assistant 且非 `toolResult` 的消息、`custom_message`、`compaction`、`branch_summary`。
5. 缓存仍按 `entryId` + `leafId` 读写，保持命中/失效逻辑。

渲染器与 `SummaryLine` 不改；非最后一个 entry 得到全 0 计数，live entry 渲染为空，旧版 entry 仍走 `normalizeCounts` 兜底。

- [ ] **Step 4: 运行测试确认通过**

Run: `npm test`
Expected: PASS（全部测试通过）

- [ ] **Step 5: 提交**

```bash
git add -- tool-collapse.ts test/tool-collapse.test.ts
git commit -m "feat: group summary lines by visible assistant text" -- tool-collapse.ts test/tool-collapse.test.ts
```
