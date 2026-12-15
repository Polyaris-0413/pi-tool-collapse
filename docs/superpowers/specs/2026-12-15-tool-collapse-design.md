# 工具输出折叠扩展（tool-collapse）设计

日期：2026-12-15

## 意图与原因

把每次回复（一次用户消息触发、直到 agent 结束，含被中止）里的 thinking 提示和工具调用行累计折叠成一行计数摘要，减少刷屏。一次回复内可能有多个 assistant 轮次（每次模型请求 + 工具执行），但只产生一行，追加在该次回复末尾（最后一段助手文字之后）。

```
  已修复登录页样式问题，测试通过。
  Thinking × 3 · Read × 2 · Bash × 2
```

## 目标

- 每次回复的 thinking 与工具调用累计为一行：`Thinking × 2 · Read × 5 · Bash × 3 · Edit × 2 · Write × 1 · Tool × 1`
- 固定顺序：Thinking、Read、Bash、Edit、Write、Tool；`Tool` 表示其余所有工具；计数为 0 的类别不显示；全部为 0 不产生该行。
- 摘要行在会话中持久化；恢复会话、切换分支后按持久化计数重新渲染。
- 计数来源：`turn_end` 把该轮计数累加到本次回复，`agent_settled`（含中止）时追加一条自定义 entry 并清空；累计全为 0 时不追加。
- 不提供展开态；`ctrl+o`、`ctrl+t` 失效；不显示失败标记（失败的调用照常计数）。

## 非目标

- 不改动工具的模型可见结果与上下文。
- 不为安装前已有的历史轮次补摘要。
- 不隐藏工具结果里的图片（原生图片渲染仍生效，已知限制）。
- 不与其他自定义编辑器组件共存（会覆盖其编辑器替换）。

## 约束与前提

- 依赖 `hideThinkingBlock: true`（当前 `settings.json` 已为 true）；若为 false，仅发一次提示，不修改用户设置。
- 仅 TUI 模式启用界面相关逻辑；RPC / print / JSON 模式无影响。

## 方案

1. **回合结束追加自定义 entry + 自定义渲染器**（选中）：`turn_end` 时把计数作为自定义 entry 追加（`{ type: "custom", customType: "tool-collapse", data }`），用 `pi.registerEntryRenderer` 渲染成一行；工具行用 `pi.registerToolRenderer` 返回空 `self` shell 渲染器隐藏。
2. 用 `pi.sendMessage` 发自定义消息显示摘要：会进入模型上下文，丢弃。
3. 把摘要挂在某个工具行的渲染器上：无工具调用的轮次无处显示，重绘联动也不可靠，丢弃。

## 设计细节

- 计数来源：`turn_end` 的 assistant `message.content`。
  - `thinking`：连续非空 thinking 块构成的分组数，与原生 `AssistantMessageComponent` 折叠后的隐藏标签数量一致。
  - `read` / `bash` / `edit` / `write`：按 `toolCall.name` 小写精确匹配；其他工具全部计入 `tool`。
  - 只统计 assistant 消息里的顶层 `toolCall`（嵌套调用原生也不单独显示）。
- 行渲染：原生 `Text`（`@earendil-works/pi-tui`）+ `theme.fg`；名称用 `toolTitle`，` × N` 与 ` · ` 用 `dim`；左内边距取 `pi.getSettings().outputPad ?? 1`；忽略 `expanded`。字符使用 `×`（U+00D7）与 `·`（U+00B7）。
- 隐藏工具行：`registerToolRenderer` 返回 `renderShell: "self"`、空 `Container` 的 `renderCall` / `renderResult`（原生零行高隐藏路径）。
- 隐藏 thinking：`session_start`（TUI）调用 `ctx.ui.setHiddenThinkingLabel("")`；若 `hideThinkingBlock` 为 false 则提示一次。
- 禁用快捷键：`session_start`（TUI）用 `ctx.ui.setEditorComponent` 安装继承原生 `CustomEditor` 的子类，保存注入的 `keybindings`，`handleInput` 中命中 `app.tools.expand` / `app.thinking.toggle` 时吞掉，其余交给 `super`；构造时传入 `{ embedWorkingStatus: true }` 保持原生把 Working 指示器嵌入编辑器边框；`session_shutdown` 用 `setEditorComponent(undefined)` 恢复。
- 放置与启用：源码在 `C:\Users\Polyaris\ai_workspace\pi-tool-collapse\`（Git 仓库，含 `package.json` 的 `pi.extensions` 清单与测试）；在 `~/.pi/agent/settings.json` 的 `extensions` 数组加入 `tool-collapse.ts` 的绝对路径启用。

## 测试

- 纯函数（不依赖 pi 包，`node --test` 运行）：计数计算（thinking 分组、零值、大小写、未知工具归 `Tool`）、行文本生成（固定顺序、隐藏 0、全 0 返回空）。
- 扩展接线（解析钩子 + 假 pi，`node --test` 运行）：工具行隐藏、entry 渲染、跨轮累计与 `agent_settled` 单次追加、中止仍追加、空回复不追加、非 TUI 不调 UI、快捷键吞键与 `embedWorkingStatus`。
- 集成验证（手动，`/reload` 后在 pi 里跑一轮）：一次回复只出现一行、位于回复末尾、工具行消失、`ctrl+o`/`ctrl+t` 无效、Working 指示器仍在编辑器边框内、会话恢复后行仍在。

## 我做的取舍

- 计数按整次回复累计，回复结束时才出现一行（不再每轮即时出现）。
- 源码放在 `ai_workspace` 独立 Git 仓库，通过 `settings.json` 的 `extensions` 路径启用，不直接写入 `~/.pi/agent/extensions/`。
