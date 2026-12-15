# 工具输出折叠扩展（tool-collapse）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把每个 assistant 轮次的 thinking 提示和工具调用行折叠为会话中的一行计数摘要（`Thinking × 2 · Read × 5 · …`）。

**Architecture:** 纯逻辑放在 `summary.ts`（计数、归一化、格式化，无外部依赖）；`tool-collapse.ts` 是 Pi 扩展入口，用 `turn_end` 追加自定义 entry、`registerEntryRenderer` 渲染摘要行、`registerToolRenderer` 隐藏工具行、`ctx.ui.setHiddenThinkingLabel("")` 隐藏 thinking、自定义 `CustomEditor` 子类吞掉展开快捷键。

**Tech Stack:** TypeScript（jiti / Node 原生 type stripping）、Pi Extension API（pi-coding-agent 1.10）、`@earendil-works/pi-tui` 的 `Text` / `Container` / `CustomEditor`、`node --test`。

**Spec:** `docs/superpowers/specs/2026-12-15-tool-collapse-design.md`

## Global Constraints

- 摘要行格式：`Thinking × 2 · Read × 5 · Bash × 3 · Edit × 2 · Write × 1 · Tool × 1`，固定顺序 Thinking、Read、Bash、Edit、Write、Tool；`Tool` 为其余全部工具；0 不显示；全 0 不产生行。
- 字符：`×`（U+00D7）、`·`（U+00B7）、分隔符 ` · `。
- 忽略 `expanded`（无展开态）；计数包含失败调用且不加标记；不改动模型上下文与工具结果。
- 左内边距取 `pi.getSettings().outputPad ?? 1`；不改硬编码颜色，用 `theme.fg("toolTitle", …)` / `theme.fg("dim", …)`。
- 仓库：`C:\Users\Polyaris\ai_workspace\pi-tool-collapse`（已 `git init`，本地 user.name=Polyaris / user.email=polyaris@local）。每个任务结束提交一次。
- 测试命令只用 Node 内置 `node --test`，不新增依赖。

## Review Focus

1. 损坏或旧版 `entry.data`（缺失字段、负数、字符串、undefined）——渲染器应回退为 0 或不显示，不能抛错；由 Task 2 的 `normalizeCounts` 测试覆盖。
2. 非 TUI 模式（RPC / print / JSON）加载——不得调用 `setHiddenThinkingLabel` / `setEditorComponent`；由 Task 2 的 session_start 测试覆盖。
3. 用户把 `app.tools.expand` / `app.thinking.toggle` 改绑到别的键——禁用必须按 keybinding id 匹配而不是写死 `ctrl+o` / `ctrl+t`；由 Task 2 的 CollapseEditor 测试覆盖。
4. 失败/中止或纯文本轮次——不得出现空摘要行或空 entry；由 Task 2 的 turn_end 测试覆盖。
5. 跨轮 text/toolCall 块分隔 thinking 分组——由 Task 1 的 `countTurn` 分组测试覆盖。

---

### Task 1: 计数与格式化纯模块

**Files:**
- Create: `package.json`
- Create: `summary.ts`
- Test: `test/summary.test.ts`

**Interfaces:**
- Produces:
  - `interface TurnCounts { thinking: number; read: number; bash: number; edit: number; write: number; tool: number }`
  - `interface ContentBlock { type: string; thinking?: string; name?: string }`
  - `interface SummaryColors { title(text: string): string; dim(text: string): string }`
  - `const CATEGORY_LABELS: ReadonlyArray<readonly [keyof TurnCounts, string]>`
  - `interface SummarySegment { key: keyof TurnCounts; label: string; count: number }`
  - `countTurn(content: readonly ContentBlock[]): TurnCounts`
  - `summarySegments(counts: TurnCounts): SummarySegment[]`
  - `formatSummary(counts: TurnCounts, colors: SummaryColors): string`
  - `normalizeCounts(data: unknown): TurnCounts`

- [ ] **Step 1: 写 `package.json`**

```json
{
  "name": "pi-tool-collapse",
  "version": "1.0.0",
  "description": "Pi extension that folds each assistant turn's thinking and tool calls into one summary line",
  "type": "module",
  "license": "MIT",
  "pi": { "extensions": ["./tool-collapse.ts"] },
  "scripts": {
    "test": "node --import ./test/pi-hooks.mjs --test test/summary.test.ts test/tool-collapse.test.ts"
  },
  "peerDependencies": {
    "@earendil-works/pi-coding-agent": "*",
    "@earendil-works/pi-tui": "*"
  }
}
```

- [ ] **Step 2: 写失败的测试 `test/summary.test.ts`**

```ts
import assert from "node:assert/strict";
import test from "node:test";
import { countTurn, formatSummary, normalizeCounts, summarySegments } from "../summary.ts";

const identity = { title: (t: string) => t, dim: (t: string) => t };

test("countTurn 分类计数，未知工具归 tool", () => {
  const counts = countTurn([
    { type: "thinking", thinking: "plan" },
    { type: "toolCall", name: "read" },
    { type: "toolCall", name: "read" },
    { type: "toolCall", name: "bash" },
    { type: "toolCall", name: "edit" },
    { type: "toolCall", name: "write" },
    { type: "toolCall", name: "grep" },
    { type: "toolCall", name: "mcp__docs__search" },
  ]);
  assert.deepEqual(counts, { thinking: 1, read: 2, bash: 1, edit: 1, write: 1, tool: 2 });
});

test("countTurn 连续非空 thinking 归为一组，空 thinking 不计数也不拆组，非 thinking 块拆组", () => {
  const counts = countTurn([
    { type: "thinking", thinking: "a" },
    { type: "thinking", thinking: "" },
    { type: "thinking", thinking: "b" },
    { type: "text" },
    { type: "thinking", thinking: "c" },
    { type: "thinking", thinking: "  " },
    { type: "toolCall", name: "read" },
    { type: "thinking", thinking: "d" },
  ]);
  assert.equal(counts.thinking, 3);
});

test("countTurn 工具名大小写不敏感", () => {
  assert.deepEqual(countTurn([{ type: "toolCall", name: "Read" }]), {
    thinking: 0, read: 1, bash: 0, edit: 0, write: 0, tool: 0,
  });
});

test("summarySegments 固定顺序并跳过 0", () => {
  const segments = summarySegments({ thinking: 2, read: 0, bash: 1, edit: 0, write: 0, tool: 1 });
  assert.deepEqual(segments, [
    { key: "thinking", label: "Thinking", count: 2 },
    { key: "bash", label: "Bash", count: 1 },
    { key: "tool", label: "Tool", count: 1 },
  ]);
});

test("formatSummary 输出示例格式、隐藏 0、全 0 返回空串", () => {
  assert.equal(
    formatSummary({ thinking: 2, read: 5, bash: 3, edit: 2, write: 1, tool: 1 }, identity),
    "Thinking × 2 · Read × 5 · Bash × 3 · Edit × 2 · Write × 1 · Tool × 1",
  );
  assert.equal(
    formatSummary({ thinking: 0, read: 0, bash: 1, edit: 0, write: 0, tool: 0 }, identity),
    "Bash × 1",
  );
  assert.equal(
    formatSummary({ thinking: 0, read: 0, bash: 0, edit: 0, write: 0, tool: 0 }, identity),
    "",
  );
});

test("formatSummary 名称走 title，计数与分隔符走 dim", () => {
  const colors = { title: (t: string) => `[T:${t}]`, dim: (t: string) => `[D:${t}]` };
  assert.equal(
    formatSummary({ thinking: 0, read: 1, bash: 0, edit: 0, write: 0, tool: 1 }, colors),
    "[T:Read][D: × 1][D: · ][T:Tool][D: × 1]",
  );
});

test("normalizeCounts 兜底损坏数据", () => {
  assert.deepEqual(normalizeCounts(undefined), {
    thinking: 0, read: 0, bash: 0, edit: 0, write: 0, tool: 0,
  });
  assert.deepEqual(normalizeCounts({ read: 2, bash: -1, edit: "3", tool: 1.5 }), {
    thinking: 0, read: 2, bash: 0, edit: 0, write: 0, tool: 1,
  });
});
```

- [ ] **Step 3: 运行测试确认失败**

Run: `node --test test/summary.test.ts`
Expected: FAIL，报找不到 `../summary.ts` 模块。

- [ ] **Step 4: 实现 `summary.ts`**

按 Interfaces 导出全部名字。规则：
- `CATEGORY_LABELS` 按固定顺序：`thinking/Thinking`、`read/Read`、`bash/Bash`、`edit/Edit`、`write/Write`、`tool/Tool`。
- `countTurn`：遍历 content；`type === "thinking"` 时若 `thinking` 为非空字符串且当前不在 thinking 分组中则 `counts.thinking++` 并进入分组（空字符串不退出分组）；任何非 `thinking` 块退出分组；`type === "toolCall"` 且 `name` 为字符串时取小写，命中 `read|bash|edit|write` 就计入对应类别，否则 `counts.tool++`。
- `summarySegments`：按 `CATEGORY_LABELS` 顺序取 `count > 0` 的项，返回 `{ key, label, count }`。
- `formatSummary`：segments 为空返回 `""`；否则每段为 `colors.title(label) + colors.dim(" × " + count)`，段间用 `colors.dim(" · ")` 连接。
- `normalizeCounts`：对 `TurnCounts` 每个键取 `Math.trunc` 后的有限正数，否则 0（非对象输入返回全 0）。

- [ ] **Step 5: 运行测试确认通过**

Run: `node --test test/summary.test.ts`
Expected: 7 个测试全部 PASS。

- [ ] **Step 6: 提交**

```bash
git add package.json summary.ts test/summary.test.ts
git commit -m "feat: add turn summary counting and formatting"
```

---

### Task 2: 扩展接线

**Files:**
- Create: `tool-collapse.ts`
- Create: `test/pi-hooks.mjs`
- Test: `test/tool-collapse.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `countTurn`、`formatSummary`、`normalizeCounts`、`TurnCounts`。
- Produces: `tool-collapse.ts` 默认导出 `(pi: ExtensionAPI) => void`；自定义 entry 类型字符串 `"tool-collapse"`；`data` 为 `TurnCounts`；会话编辑器工厂由 `ctx.ui.setEditorComponent` 接收，返回继承 `CustomEditor` 的实例。

- [ ] **Step 1: 写模块解析钩子 `test/pi-hooks.mjs`**

用 `node:module` 的 `registerHooks`（同步）拦截裸模块名：
- 通过 `execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", ["root", "-g"], { encoding: "utf8" })` 得到全局 `node_modules` 路径（不写死本机路径）。
- `@earendil-works/pi-coding-agent` → `<global>/@earendil-works/pi-coding-agent/dist/index.js`
- `@earendil-works/pi-tui` → `<global>/@earendil-works/pi-coding-agent/node_modules/@earendil-works/pi-tui/dist/index.js`
- 返回 `{ url: pathToFileURL(target).href, shortCircuit: true }`；其他 specifier 交给 `nextResolve`。

- [ ] **Step 2: 写失败的测试 `test/tool-collapse.test.ts`**

测试脚手架：一个记录注册项的假 `pi`（`on` 收集 handlers、`registerEntryRenderer` 收集 renderer、`registerToolRenderer` 收集 resolver、`getSettings` 返回 `{ hideThinkingBlock: true, outputPad: 1 }`），假 theme `{ fg: (token, text) => `<${token}>${text}</>` }`。

测试用例（断言内容固定）：
1. **隐藏工具行**：调用 `toolRenderers[0]("read", () => undefined)` 与 `toolRenderers[0]("mcp__x", () => undefined)`，返回对象 `renderShell === "self"`，`renderCall({}).render(80)` 与 `renderResult({}).render(80)` 均为 `[]`。
2. **entry 渲染行**：`entryRenderers.get("tool-collapse")` 传 `{ type: "custom", customType: "tool-collapse", data: { thinking: 2, read: 5, bash: 3, edit: 2, write: 1, tool: 1 } }`、`{ expanded: false }`、假 theme，`render(80)[0]` 等于 `" <toolTitle>Thinking</toolTitle><dim> × 2</dim><dim> · </dim>…"`（按 Task 1 格式加 theme 标记，前缀 1 个空格）；`outputPad: 3` 时前缀 3 个空格；`expanded: true` 输出不变；`data: undefined` 或 `{ read: 2 }` 时分别返回 `undefined` 或仅渲染 `Read × 2`；全 0 返回 `undefined`。
3. **turn_end 追加 entry**：assistant 消息含 thinking + read + bash 时返回 `{ entries: [...原有 entries, { type: "custom", customType: "tool-collapse", data: 对应 TurnCounts }] }`；`role: "user"` 消息或全 0（纯文本）消息返回 `undefined`。
4. **session_start（TUI）**：假 ctx `{ mode: "tui", ui: { setHiddenThinkingLabel, setEditorComponent, notify } }` → `setHiddenThinkingLabel` 收到 `""`，`setEditorComponent` 收到工厂函数，`notify` 未调用；当 `getSettings().hideThinkingBlock === false` 时 `notify` 被调用一次（类型 `"warning"`）；`ctx.mode === "rpc"` 时三个 ui 方法都未被调用。
5. **CollapseEditor 吞键**：用假 ctx 的 session_start 拿到工厂，构造 `new CollapseEditor({ requestRender() {} }, { borderColor: (s: string) => s }, keybindings)`；`keybindings.matches(data, id)` 定义 `app.tools.expand` ↔ `"\x0f"`、`app.thinking.toggle` ↔ `"\x14"`；用 `editor.onAction("app.tools.expand", fn)` / `onAction("app.thinking.toggle", fn)` 记录触发次数；`handleInput("\x0f")`、`handleInput("\x14")` 后触发次数为 0 且 `getText() === ""`；把 `app.tools.expand` 映射改成 `"x"` 后 `handleInput("x")` 也被吞且文本为空；`handleInput("a")` 后 `getText() === "a"`。
6. **session_shutdown**：TUI 模式下调用 `setEditorComponent(undefined)`；非 TUI 不调用。

- [ ] **Step 3: 运行测试确认失败**

Run: `node --import ./test/pi-hooks.mjs --test test/tool-collapse.test.ts`
Expected: FAIL，报找不到 `../tool-collapse.ts`。

- [ ] **Step 4: 实现 `tool-collapse.ts`**

- 导入：`{ CustomEditor, type ExtensionAPI }` 自 `@earendil-works/pi-coding-agent`；`{ Container, Text }` 自 `@earendil-works/pi-tui`；summary 函数自 `./summary.ts`。
- `const ENTRY_TYPE = "tool-collapse"`。
- `class CollapseEditor extends CustomEditor`：构造保存第三个参数 `keybindings`；`handleInput(data)` 中若 `keybindings.matches(data, "app.tools.expand") || keybindings.matches(data, "app.thinking.toggle")` 则直接 `return`，否则 `super.handleInput(data)`。
- 默认导出 `(pi) => { … }` 注册：
  - `pi.registerEntryRenderer(ENTRY_TYPE, (entry, _options, theme) => …)`：`counts = normalizeCounts(entry.data)`；`line = formatSummary(counts, { title: (t) => theme.fg("toolTitle", t), dim: (t) => theme.fg("dim", t) })`；`line === ""` 返回 `undefined`；否则 `new Text(line, pi.getSettings().outputPad ?? 1, 0)`。
  - `pi.registerToolRenderer(() => ({ renderShell: "self", renderCall: () => new Container(), renderResult: () => new Container() }))`。
  - `pi.on("turn_end", …)`：`event.message.role !== "assistant"` 返回 `undefined`；`counts = countTurn(event.message.content)`；`summarySegments(counts).length === 0` 返回 `undefined`；否则返回 `{ entries: [...event.entries, { type: "custom", customType: ENTRY_TYPE, data: counts }] }`。
  - `pi.on("session_start", (_event, ctx) => …)`：`ctx.mode !== "tui"` 返回；`ctx.ui.setHiddenThinkingLabel("")`；`!pi.getSettings().hideThinkingBlock` 时 `ctx.ui.notify("tool-collapse: hideThinkingBlock is false, thinking blocks stay visible", "warning")`；`ctx.ui.setEditorComponent((tui, theme, keybindings) => new CollapseEditor(tui, theme, keybindings))`。
  - `pi.on("session_shutdown", (_event, ctx) => …)`：`ctx.mode === "tui"` 时 `ctx.ui.setEditorComponent(undefined)`。

- [ ] **Step 5: 运行全部测试确认通过**

Run: `npm test`
Expected: `summary.test.ts` 与 `tool-collapse.test.ts` 全部 PASS。

- [ ] **Step 6: 提交**

```bash
git add tool-collapse.ts test/pi-hooks.mjs test/tool-collapse.test.ts
git commit -m "feat: fold turn thinking and tool calls into summary line"
```

---

### Task 3: 在 pi 中启用

**Files:**
- Modify: `C:\Users\Polyaris\.pi\agent\settings.json`（仓库外）

- [ ] **Step 1: 在 settings.json 顶层加入 extensions 路径**

```json
"extensions": [
  "C:\\Users\\Polyaris\\ai_workspace\\pi-tool-collapse\\tool-collapse.ts"
]
```

保留其余已有键不变。

- [ ] **Step 2: 验证扩展被发现**

Run: `pi list`
Expected: 列出 `tool-collapse.ts`（或 `pi-tool-collapse`）来源，无报错。

- [ ] **Step 3: 运行最终测试并确认工作区干净**

Run: `npm test` 与 `git status --short`
Expected: 测试全 PASS；工作区无未提交改动（settings.json 在仓库外）。

- [ ] **Step 4: 交互验证清单（交给用户 / 重启 pi 后）**

1. 重启 pi（或 `/reload`）。
2. 触发一轮含 thinking 和多种工具的对话：只见摘要行，工具行与 thinking 标签消失，行位置在该轮助手文字之后。
3. 按 `ctrl+o`、`ctrl+t`：无反应、无状态提示，thinking 设置不再被改动。
4. 恢复该会话：摘要行仍在。
5. 工具失败时：计数照常，无失败标记。
