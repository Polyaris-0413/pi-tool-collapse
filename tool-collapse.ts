import { AssistantMessageComponent, CustomEditor, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Container, Text, type Component } from "@earendil-works/pi-tui";
import {
	addCounts,
	countTurn,
	formatSummary,
	hasVisibleText,
	normalizeCounts,
	summarySegments,
	zeroCounts,
	type TurnCounts,
} from "./summary.ts";
import { StepTracker, formatStepStatus } from "./step-status.ts";

export const ENTRY_TYPE = "tool-collapse";
export const LIVE_REVISION = 2;
const RELOAD_SESSION = Symbol.for("pi-tool-collapse.reloadSession");

// /reload 重建会话时 ctx 尚未就绪，只能沿用旧实例的 sessionManager。
type ReloadHolder = Record<symbol, ExtensionContext["sessionManager"] | undefined>;
const reloadHolder = (): ReloadHolder => globalThis as unknown as ReloadHolder;

// /reload 时 pi 在扩展事件前重置隐藏 thinking 标签并强制渲染一帧，须在原生更新时拦截。
type NativeAssistantMessage = AssistantMessageComponent & { hideThinkingBlock: boolean; hiddenThinkingLabel: string };
const nativeUpdateContent = AssistantMessageComponent.prototype.updateContent;
AssistantMessageComponent.prototype.updateContent = function (
	this: NativeAssistantMessage,
	...args: Parameters<AssistantMessageComponent["updateContent"]>
): void {
	if (this.hideThinkingBlock) this.hiddenThinkingLabel = "";
	nativeUpdateContent.apply(this, args);
} as AssistantMessageComponent["updateContent"];

type EditorArgs = ConstructorParameters<typeof CustomEditor>;
type RenderTheme = { fg(token: string, text: string): string };
type BranchEntry = ReturnType<ExtensionContext["sessionManager"]["getBranch"]>[number];

class CollapseEditor extends CustomEditor {
	readonly bindings: EditorArgs[2];

	constructor(tui: EditorArgs[0], theme: EditorArgs[1], keybindings: EditorArgs[2]) {
		super(tui, theme, keybindings, { embedWorkingStatus: true });
		this.bindings = keybindings;
	}

	handleInput(data: string): void {
		if (this.bindings.matches(data, "app.tools.expand") || this.bindings.matches(data, "app.thinking.toggle")) {
			return;
		}
		super.handleInput(data);
	}
}

class SummaryLine implements Component {
	readonly readCounts: () => TurnCounts;
	readonly theme: RenderTheme;
	readonly pad: number;

	constructor(readCounts: () => TurnCounts, theme: RenderTheme, pad: number) {
		this.readCounts = readCounts;
		this.theme = theme;
		this.pad = pad;
	}

	render(width: number): readonly string[] {
		const line = formatSummary(this.readCounts(), {
			title: (text) => this.theme.fg("muted", text),
			dim: (text) => this.theme.fg("dim", text),
		});
		if (line === "") return [];
		return new Text(line, this.pad, 0).render(width);
	}
}

function isLiveEntry(data: unknown): boolean {
	return typeof data === "object" && data !== null && (data as { v?: unknown }).v === LIVE_REVISION;
}

export default function (pi: ExtensionAPI) {
	let ctxRef: ExtensionContext | undefined;
	let tuiRef: { requestRender(): void } | undefined;
	let appendedForMessage = false;
	let liveCounts: TurnCounts | null = null;
	const stepTracker = new StepTracker();
	let stepTicker: ReturnType<typeof setInterval> | undefined;
	let runActive = false;

	const stopStepTicker = (): void => {
		if (stepTicker === undefined) return;
		clearInterval(stepTicker);
		stepTicker = undefined;
	};

	const renderStep = (): void => {
		const snapshot = stepTracker.current();
		if (snapshot === null) {
			stopStepTicker();
			if (ctxRef?.mode === "tui") ctxRef.ui.setWorkingMessage();
			return;
		}
		if (ctxRef?.mode === "tui") ctxRef.ui.setWorkingMessage(formatStepStatus(snapshot.label, snapshot.elapsedMs));
		if (stepTicker === undefined) stepTicker = setInterval(renderStep, 100);
	};

	const syncStep = (): void => {
		if (runActive && stepTracker.current() === null) stepTracker.enterWaiting();
		renderStep();
	};
	const branchCache = new Map<
		string,
		{ leafId: string | null | undefined; counts: TurnCounts | null; openToTail: boolean }
	>();

	const isCollapseEntry = (entry: BranchEntry): boolean =>
		entry.type === "custom" && entry.customType === ENTRY_TYPE;

	const isGroupEnd = (entry: BranchEntry): boolean => {
		if (entry.type === "message") {
			const message = entry.message;
			if (message.role === "assistant") return hasVisibleText(message.content);
			return message.role !== "toolResult";
		}
		return entry.type === "custom_message" || entry.type === "compaction" || entry.type === "branch_summary";
	};

	const currentManager = (): ExtensionContext["sessionManager"] | undefined =>
		ctxRef?.sessionManager ?? reloadHolder()[RELOAD_SESSION];

	const hasOpenEntry = (): boolean => {
		const branch = currentManager()?.getBranch() ?? [];
		for (let i = branch.length - 1; i >= 0; i--) {
			const entry = branch[i]!;
			if (isCollapseEntry(entry)) return true;
			if (isGroupEnd(entry)) return false;
		}
		return false;
	};

	const branchCountsFor = (entryId: string): TurnCounts | null => {
		const manager = currentManager();
		const leafId = manager?.getLeafId();
		const cached = branchCache.get(entryId);
		let counts: TurnCounts | null;
		let openToTail = false;
		if (cached && cached.leafId === leafId) {
			counts = cached.counts;
			openToTail = cached.openToTail;
		} else {
			const branch = manager?.getBranch() ?? [];
			const index = branch.findIndex((entry) => entry.id === entryId);
			counts = zeroCounts();
			if (index !== -1) {
				let lastInGroup = true;
				let i = index + 1;
				for (; i < branch.length; i++) {
					const entry = branch[i]!;
					if (isCollapseEntry(entry)) {
						lastInGroup = false;
						break;
					}
					if (isGroupEnd(entry)) break;
				}
				openToTail = lastInGroup && i === branch.length;
				if (!lastInGroup) {
					counts = null;
				} else {
					let start = 0;
					for (let i = index - 1; i >= 0; i--) {
						if (isGroupEnd(branch[i]!)) {
							start = i + 1;
							break;
						}
					}
					for (let i = start; i < branch.length; i++) {
						const entry = branch[i]!;
						if (isCollapseEntry(entry)) continue;
						if (entry.type === "message" && entry.message.role === "assistant") {
							addCounts(counts, countTurn(entry.message.content));
						}
						if (isGroupEnd(entry)) break;
					}
				}
			}
			branchCache.set(entryId, { leafId, counts, openToTail });
		}
		if (counts === null || !openToTail || liveCounts === null) return counts;
		return addCounts({ ...counts }, liveCounts);
	};

	pi.registerEntryRenderer(ENTRY_TYPE, (entry, _options, theme) => {
		const legacy = normalizeCounts(entry.data);
		const live = isLiveEntry(entry.data);
		const initial = branchCountsFor(entry.id);
		// 同组非最后一条 entry 不能返回空组件，否则 pi 会为其追加空行 Spacer。
		if (initial === null) return undefined;
		if (!live && summarySegments(initial).length === 0 && summarySegments(legacy).length === 0) return undefined;
		return new SummaryLine(
			() => {
				const counts = branchCountsFor(entry.id);
				if (counts === null) return legacy;
				return summarySegments(counts).length > 0 ? counts : legacy;
			},
			theme,
			pi.getSettings().outputPad ?? 1,
		);
	});

	pi.registerToolRenderer(() => ({
		renderShell: "self" as const,
		renderCall: () => new Container(),
		renderResult: () => new Container(),
	}));

	pi.on("turn_start", (_event, ctx) => {
		ctxRef = ctx;
		runActive = true;
		syncStep();
	});

	pi.on("message_start", (event, ctx) => {
		ctxRef = ctx;
		if (event.message.role === "assistant") {
			liveCounts = null;
			stepTracker.endStream();
			syncStep();
		}
		if (event.message.role !== "toolResult") appendedForMessage = false;
	});

	pi.on("message_update", (event, ctx) => {
		ctxRef = ctx;
		if (event.message.role !== "assistant") return;
		const streamEvent = event.assistantMessageEvent;
		if (streamEvent?.type === "thinking_delta") stepTracker.streamPhase("thinking");
		else if (streamEvent?.type === "text_delta") stepTracker.streamPhase("text");
		else if (streamEvent?.type === "toolcall_start" || streamEvent?.type === "toolcall_delta") {
			const block = streamEvent.partial.content[streamEvent.contentIndex];
			if (block?.type === "toolCall") stepTracker.streamPhase("toolcall", { id: block.id, name: block.name });
		}
		syncStep();
		const turn = countTurn(event.message.content);
		if (summarySegments(turn).length === 0) {
			liveCounts = null;
			return;
		}
		liveCounts = turn;
		appendedForMessage = true;
		if (hasOpenEntry()) return;
		pi.appendEntry(ENTRY_TYPE, { v: LIVE_REVISION });
	});

	pi.on("message_end", (event, ctx) => {
		ctxRef = ctx;
		// pi 先发 message_end 扩展事件再持久化消息，须在分支计入前清除实时计数。
		if (event.message.role === "assistant") {
			liveCounts = null;
			stepTracker.endStream();
			syncStep();
		}
	});

	pi.on("tool_execution_start", (event, ctx) => {
		ctxRef = ctx;
		stepTracker.toolStart(event.toolCallId, event.toolName);
		syncStep();
	});

	pi.on("tool_execution_end", (event, ctx) => {
		ctxRef = ctx;
		stepTracker.toolEnd(event.toolCallId);
		syncStep();
	});

	pi.on("turn_end", (_event, ctx) => {
		ctxRef = ctx;
		if (appendedForMessage) tuiRef?.requestRender();
	});

	pi.on("agent_settled", (_event, ctx) => {
		ctxRef = ctx;
		if (appendedForMessage) tuiRef?.requestRender();
		appendedForMessage = false;
		runActive = false;
		stepTracker.reset();
		renderStep();
	});

	pi.on("session_start", (_event, ctx) => {
		ctxRef = ctx;
		reloadHolder()[RELOAD_SESSION] = undefined;
		appendedForMessage = false;
		liveCounts = null;
		branchCache.clear();
		runActive = false;
		stepTracker.reset();
		renderStep();
		if (ctx.mode !== "tui") return;
		ctx.ui.setHiddenThinkingLabel("");
		ctx.ui.setWorkingIndicator({ frames: [] });
		if (!pi.getSettings().hideThinkingBlock) {
			ctx.ui.notify("tool-collapse: hideThinkingBlock is false, thinking blocks stay visible", "warning");
		}
		ctx.ui.setEditorComponent((tui, theme, keybindings) => {
			tuiRef = tui;
			return new CollapseEditor(tui, theme, keybindings);
		});
	});

	pi.on("session_tree", (_event, ctx) => {
		ctxRef = ctx;
		liveCounts = null;
		branchCache.clear();
		runActive = false;
		stepTracker.reset();
		renderStep();
	});

	pi.on("session_shutdown", (event, ctx) => {
		stopStepTicker();
		runActive = false;
		stepTracker.reset();
		if (ctx.mode === "tui") ctx.ui.setWorkingMessage();
		tuiRef = undefined;
		ctxRef = undefined;
		appendedForMessage = false;
		liveCounts = null;
		branchCache.clear();
		if (event.reason === "reload") {
			reloadHolder()[RELOAD_SESSION] = ctx.sessionManager;
			// resetExtensionUI 会重置标签，pi 在重建会话前即渲染，故此处需重新置空。
			if (ctx.mode === "tui") ctx.ui.setHiddenThinkingLabel("");
		}
	});
}
