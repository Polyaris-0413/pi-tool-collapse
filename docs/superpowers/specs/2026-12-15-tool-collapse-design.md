# 工具输出折叠扩展（tool-collapse）设计

日期：2026-12-15

## 意图与原因

把对话记录里每个 assistant 轮次的 thinking 提示和工具调用行折叠成一行计数摘要，减少刷屏。用户已选定按 assistant 轮次分组（方案 2）：摘要行出现在该轮助手文字之后、原工具调用行的位置。

```
  找到原因了，改完顺便跑测试。
  Thinking × 1 · Edit × 1 · Bash × 2
```

## 目标

- 每轮 assistant 的 thinking 与工具调用折叠为一行：`Thinking × 2 · Read × 5 · Bash × 3 · Edit × 2 · Write × 1 · Tool × 1`
- 固定顺序：Thinking、Read、Bash、Edit、Write、Tool；`Tool` 表示其余所有工具；计数为 0 的类别不显示；全部为 0 不产生该行。
- 摘要行在会话中持久化；恢复会话、切换分支后按持久化计数重新渲染。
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
- 禁用快捷键：`session_start`（TUI）用 `ctx.ui.setEditorComponent` 安装继承原生 `CustomEditor` 的子类，保存注入的 `keybindings`，`handleInput` 中命中 `app.tools.expand` / `app.thinking.toggle` 时吞掉，其余交给 `super`；`session_shutdown` 用 `setEditorComponent(undefined)` 恢复。
- 放置与启用：源码在 `C:\Users\Polyaris\ai_workspace\pi-tool-collapse\`（Git 仓库，含 `package.json` 的 `pi.extensions` 清单与测试）；在 `~/.pi/agent/settings.json` 的 `extensions` 数组加入 `tool-collapse.ts` 的绝对路径启用。

## 测试

- 纯函数（不依赖 pi 包，`node --test` 运行）：计数计算（thinking 分组、零值、大小写、未知工具归 `Tool`）、行文本生成（固定顺序、隐藏 0、全 0 返回空）。
- 集成验证（手动，`/reload` 后在 pi 里跑一轮）：摘要行文本与位置、工具行消失、`ctrl+o`/`ctrl+t` 无效、会话恢复后行仍在。

## 我做的取舍

- 只有 thinking 的轮次保留 `Thinking × 1` 行（用户已看过方案 2 演示）。
- 源码放在 `ai_workspace` 独立 Git 仓库，通过 `settings.json` 的 `extensions` 路径启用，不直接写入 `~/.pi/agent/extensions/`。
