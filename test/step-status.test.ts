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

test("工具开始执行后流式步骤不再回显，最后一个工具结束回到无步骤", () => {
	const now = { value: 0 };
	const tracker = makeTracker(now);
	tracker.streamPhase("thinking");
	tracker.toolStart("a", "Bash");
	now.value = 400;
	tracker.toolEnd("a");
	assert.equal(tracker.current(), null);
});

test("等待状态单独计时，被真实步骤替换后不回显", () => {
	const now = { value: 0 };
	const tracker = makeTracker(now);
	tracker.enterWaiting();
	now.value = 400;
	assert.deepEqual(tracker.current(), { label: "Waiting for response", elapsedMs: 400 });
	tracker.streamPhase("thinking");
	assert.deepEqual(tracker.current(), { label: "Thinking", elapsedMs: 0 });
	tracker.endStream();
	assert.equal(tracker.current(), null);
	tracker.enterWaiting();
	now.value = 900;
	assert.deepEqual(tracker.current(), { label: "Waiting for response", elapsedMs: 500 });
});
