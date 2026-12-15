import assert from "node:assert/strict";
import test from "node:test";
import { addCounts, countTurn, formatSummary, hasVisibleText, normalizeCounts, summarySegments } from "../summary.ts";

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

test("hasVisibleText 仅非空白 text 块视为可见正文", () => {
  assert.equal(hasVisibleText([{ type: "text", text: "hi" }]), true);
  assert.equal(hasVisibleText([{ type: "thinking", thinking: "hi" }, { type: "text", text: "  x " }]), true);
  assert.equal(hasVisibleText([{ type: "text", text: "   " }]), false);
  assert.equal(hasVisibleText([{ type: "text", text: "" }]), false);
  assert.equal(hasVisibleText([{ type: "text" }]), false);
  assert.equal(hasVisibleText([{ type: "thinking", thinking: "x" }, { type: "toolCall", name: "read" }]), false);
});

test("addCounts 按所有类别累加并返回目标对象", () => {
  const target = { thinking: 1, read: 2, bash: 0, edit: 0, write: 0, tool: 3 };
  const result = addCounts(target, { thinking: 2, read: 0, bash: 1, edit: 0, write: 1, tool: 4 });
  assert.equal(result, target);
  assert.deepEqual(target, { thinking: 3, read: 2, bash: 1, edit: 0, write: 1, tool: 7 });
});

test("normalizeCounts 兜底损坏数据", () => {
  assert.deepEqual(normalizeCounts(undefined), {
    thinking: 0, read: 0, bash: 0, edit: 0, write: 0, tool: 0,
  });
  assert.deepEqual(normalizeCounts({ read: 2, bash: -1, edit: "3", tool: 1.5 }), {
    thinking: 0, read: 2, bash: 0, edit: 0, write: 0, tool: 1,
  });
});
