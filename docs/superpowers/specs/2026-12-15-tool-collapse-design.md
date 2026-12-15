# 工具输出折叠扩展（tool-collapse）设计

日期：2026-12-15

## 意图与原因

把每组连续 assistant 消息（以含可见 text 块的消息结尾）里的 thinking 提示和工具调用行累计折叠成一行计数摘要，减少刷屏。没有 text 块的中间 assistant 消息（只有 thinking/toolCall）不单独占行，计数并入同组；摘要行视觉上紧挨该组正文上方。

```
  Thinking × 6 · Read × 7 · Bash × 6
  已修复登录页样式问题，测试通过。
```

```
  Thinking × 2 · Read × 3
  第一段文字
  Thinking × 1 · Bash × 1
  第二段文字
```

## 目标

- 每组 assistant 消息的 thinking 与工具调用累计为一行：`Thinking × 2 · Read × 5 · Bash × 3 · Edit × 2 · Write × 1 · Tool × 1`
- 固定顺序：Thinking、Read、Bash、Edit、Write、Tool；`Tool` 表示其余所有工具；计数为 0 的类别不显示；全部为 0 不产生该行。
- 摘要行在会话中持久化；恢复会话、切换分支后按分支中 entry 之后的 assistant 消息重新汇总渲染（兼容旧版 `data` 计数兜底）。
- 计数来源：每组流式首次出现 thinking/toolCall 时立即追加一条带版本标记的自定义 entry（流式期间 pi 会插到当前 assistant 组件之前，持久化顺序也在该消息之前）；同组后续 assistant 消息复用该 entry，不再追加。渲染时以「可见 text」划分组：assistant 消息存在 trim 后非空的 `text` 块即为组尾；组从上一个组尾 assistant 消息（或用户消息等边界）之后开始，到下一个组尾 assistant 消息（含该消息）或边界为止；同组仅最后一个 entry 渲染该组全部 assistant 消息的计数；旧会话遗留的同组更早 entry 由渲染器返回 undefined（不返回空行组件）；组内没有可见 text 时（如被中止），仍渲染累计行；整组无折叠内容则不产生行。无折叠内容的消息不追加 entry。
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

1. **流式首现折叠内容时追加自定义 entry + 自定义渲染器**（选中）：每组首条出现 thinking/toolCall 的 assistant 消息在 `message_update` 时追加 `{ type: "custom", customType: "tool-collapse", data: { v: 2 } }`（从分支末尾向前扫描，若当前组已有 `tool-collapse` entry 则复用不追加），用 `pi.registerEntryRenderer` 渲染成一行（组件每次渲染按分支实时汇总计数，`turn_end`/`agent_settled` 触发重绘）；工具行用 `pi.registerToolRenderer` 返回空 `self` shell 渲染器隐藏。
2. 用 `pi.sendMessage` 发自定义消息显示摘要：会进入模型上下文，丢弃。
3. 把摘要挂在某个工具行的渲染器上：无工具调用的轮次无处显示，重绘联动也不可靠，丢弃。

## 设计细节

- 计数来源：按分支顺序把 assistant 消息分组。边界为含非空 `text` 块的 assistant 消息（作为当前组的组尾，同时结束该组）以及用户消息、`custom_message`/`compaction`/`branch_summary`；`toolResult`、`tool-collapse` entry 与无 `text` 的 assistant 消息在组内透明。组内最后一个 `tool-collapse` entry 负责渲染该组从组首到组尾的全部 assistant `message.content` 计数；旧会话同组更早的 entry 由渲染器返回 `undefined`，不返回渲染为空的组件——pi 的 `CustomEntryComponent` 对每个返回组件的 entry 都会添加一个 `Spacer(1)`，返回空行组件会为每个被合并的旧 entry 留下一个空行。
  - `thinking`：连续非空 thinking 块构成的分组数，与原生 `AssistantMessageComponent` 折叠后的隐藏标签数量一致。
  - `read` / `bash` / `edit` / `write`：按 `toolCall.name` 小写精确匹配；其他工具全部计入 `tool`。
  - 只统计 assistant 消息里的顶层 `toolCall`（嵌套调用原生也不单独显示）。
  - 流式中的 assistant 消息尚未持久化进分支，其计数由 `message_update` 实时计算并叠加到当前延伸至分支末尾的组摘要上，`message_end` 时清除，避免与持久化后的分支计数重复。
- 行渲染：原生 `Text`（`@earendil-works/pi-tui`）+ `theme.fg`；名称用 `muted`，` × N` 与 ` · ` 用 `dim`；左内边距取 `pi.getSettings().outputPad ?? 1`；忽略 `expanded`。字符使用 `×`（U+00D7）与 `·`（U+00B7）。
- 隐藏工具行：`registerToolRenderer` 返回 `renderShell: "self"`、空 `Container` 的 `renderCall` / `renderResult`（原生零行高隐藏路径）。
- 隐藏 thinking：`session_start`（TUI）调用 `ctx.ui.setHiddenThinkingLabel("")`；若 `hideThinkingBlock` 为 false 则提示一次。另在模块加载时包装原生 `AssistantMessageComponent.prototype.updateContent`，当 `hideThinkingBlock` 为 true 时强制隐藏标签为空：pi 的 `/reload` 流程会先 `resetExtensionUI` 重置标签并强制渲染一帧，早于任何扩展事件，仅靠扩展回调无法拦住这一帧的原生 Thinking 标签行。
- 禁用快捷键：`session_start`（TUI）用 `ctx.ui.setEditorComponent` 安装继承原生 `CustomEditor` 的子类，保存注入的 `keybindings`，`handleInput` 中命中 `app.tools.expand` / `app.thinking.toggle` 时吞掉，其余交给 `super`；构造时传入 `{ embedWorkingStatus: true }` 保持原生把 Working 指示器嵌入编辑器边框；`session_shutdown` 只清空扩展内部状态，不调用 `setEditorComponent`（pi 在 reload / 退出 / 切换会话时会自行 resetExtensionUI；reload 期间还会在编辑器位置显示 reloadBox，扩展回调会误清该框造成画面跳动）；reload 时在 `session_shutdown` 重新 `setHiddenThinkingLabel("")`，因为 pi 的 `resetExtensionUI` 会把标签重置为默认值并在 `session_start` 之前用该标签重建会话（否则重建瞬间闪现全部 Thinking 标签）；同时旧实例在 `session_shutdown(reason="reload")` 把 `sessionManager` 存入 `globalThis[Symbol.for("pi-tool-collapse.reloadSession")]`，新实例在 `session_start` 前重建会话渲染摘要行时用它作为后备（`session_start` 后清除），否则摘要行会因 `ctx` 未就绪而空一帧。
- 放置与启用：源码在 `C:\Users\Polyaris\ai_workspace\pi-tool-collapse\`（Git 仓库，含 `package.json` 的 `pi.extensions` 清单与测试）；在 `~/.pi/agent/settings.json` 的 `extensions` 数组加入 `tool-collapse.ts` 的绝对路径启用。

## 测试

- 纯函数（不依赖 pi 包，`node --test` 运行）：计数计算（thinking 分组、零值、大小写、未知工具归 `Tool`）、行文本生成（固定顺序、隐藏 0、全 0 返回空）。
- 扩展接线（解析钩子 + 假 pi，`node --test` 运行）：工具行隐藏、entry 按组计数渲染（含旧会话同组仅最后一条返回组件、较早 entry 返回 `undefined`、可见 text 结束组、纯空白 text 不结束组、无可见 text 的组仍渲染、边界截止、缓存失效、旧版数据兜底）、同组复用 entry 且同一条消息只追加一次、可见 text/用户消息/`custom_message` 边界后追加新 entry、`turn_end`/`agent_settled` 重绘、非 TUI 不调 UI、快捷键吞键与 `embedWorkingStatus`。
- 集成验证（手动，`/reload` 后在 pi 里跑一轮）：每组可见正文上方出现一行累计摘要、无正文的中间消息不单独占行、工具行消失、`ctrl+o`/`ctrl+t` 无效、Working 指示器仍在编辑器边框内、会话恢复后行仍在。

## 我做的取舍

- 计数按可见 text 划分的组累计，摘要行锚定在该组首个 entry 上（旧会话同组多条 entry 时取最后一条渲染），计数随该组消息完成刷新。
- 源码放在 `ai_workspace` 独立 Git 仓库，通过 `settings.json` 的 `extensions` 路径启用，不直接写入 `~/.pi/agent/extensions/`。
