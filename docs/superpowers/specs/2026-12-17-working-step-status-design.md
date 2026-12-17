# Working 行步骤计时设计

## 目标

长任务运行时，汇总计数无法给出进度感。把 Pi 的 working 行改为显示当前步骤及其已用时间：

```
Thinking · 15.3s
Replying · 2.1s
Using Write · 3.2s
```

## 非目标

- 不显示本轮累计时间（只要当前步骤）。
- 不动汇总计数行（`Thinking × N · ...`），两者并存。
- 不修改 Pi 本体。

## 归属

并入 `pi-tool-collapse`：该扩展已通过 `embedWorkingStatus: true` 把 working 行嵌进输入框上边框，且已持有 `message_update` 与 `ctx`。

## 行为规则

1. 步骤来源：
   - 流式思考增量（`thinking_delta`）→ `Thinking`
   - 流式正文增量（`text_delta`）→ `Replying`
   - 流式工具调用（`toolcall_start` / `toolcall_delta`）或 `tool_execution_start` → `Using <工具名>`；工具名为空或缺失时显示 `Using Tool`
   - 运行中的工具全部结束且尚无下一步骤 → 显示 `Waiting for response` 并计时，直到下一个步骤事件到达
2. 计时：显示某步骤起计时，切换显示步骤时归零；同一步骤的连续事件不重置。
3. 并行工具调用：按开始时间维护运行中工具集合，显示最早开始且尚未结束者；它结束后切到下一个，没有则显示 `Waiting for response`。
4. 刷新与格式：每 100ms 用 `ctx.ui.setWorkingMessage` 更新文本 `<步骤> · <时长>`。不足 60s 保留一位小数（`15.3s`），达到 60s 后为 `分:秒`（`1:15`）。
5. 清理：工具清空、`agent_settled`（Pi 的最终空闲边界，含重试/排队续跑之后）、`session_shutdown`、`/reload` 时停止计时并调用 `ctx.ui.setWorkingMessage()` 恢复 Pi 默认 `Working`，避免残留旧步骤文本。
6. 颜色沿用 Pi 原生 working 行；spinner 帧置空，仅显示步骤文字与计时。

## 实现位置

- 新增 `step-status.ts`：纯逻辑（事件到步骤的推导、计时格式化）。
- `tool-collapse.ts`：订阅 `tool_execution_start` / `tool_execution_end`、`message_update` 的 `assistantMessageEvent`，管理定时器并调用 `ctx.ui.setWorkingMessage`。
- 测试：`test/step-status.test.ts` 覆盖步骤切换、计时重置、并行工具与格式化；`test/tool-collapse.test.ts` 补 `setWorkingMessage` 调用与清理断言。

## 备选与取舍

- 只监听工具执行事件，不监听流式工具调用：模型生成工具参数期间会停留在 `Replying` / `Thinking`，故纳入 `toolcall_start` / `toolcall_delta`。
- 用 `setWidget` 自绘一行：working 行已自带显示/隐藏时机与边框嵌入，不必重造。
