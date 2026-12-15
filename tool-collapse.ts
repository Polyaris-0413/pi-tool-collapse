import { AssistantMessageComponent, CustomEditor, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Container, Text, type Component } from "@earendil-works/pi-tui";
import {
	CATEGORY_LABELS,
	countTurn,
	formatSummary,
	hasVisibleText,
	normalizeCounts,
	summarySegments,
	zeroCounts,
	type TurnCounts,
} from "./summary.ts";

const ENTRY_TYPE = "tool-collapse";
const LIVE_REVISION = 2;
const RELOAD_SESSION = Symbol.for("pi-tool-collapse.reloadSession");

// reload 时 pi 先用新扩展实例重建会话，再发 session_start；新实例在重建阶段只能从前一实例拿到 sessionManager。
type ReloadHolder = Record<symbol, ExtensionContext["sessionManager"] | undefined>;
const reloadHolder = (): ReloadHolder => globalThis as unknown as ReloadHolder;

// pi 在 /reload 的 resetExtensionUI 中先重置隐藏 thinking 标签并强制渲染一帧，早于扩展收到事件；
// 补丁使 hideThinkingBlock 开启时原生标签始终不渲染。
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
	const branchCache = new Map<string, { leafId: string | null | undefined; counts: TurnCounts | null }>();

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

	// 当前组已锚定过 entry 时，后续 assistant 消息复用该 entry；
	// 组内若有多条 entry（旧会话），只有最后一条返回组件，其余返回 undefined，
	// 否则 pi 会为每个返回组件的 entry 添加一个空行 Spacer。
	const hasOpenEntry = (): boolean => {
		const manager = ctxRef?.sessionManager ?? reloadHolder()[RELOAD_SESSION];
		const branch = manager?.getBranch() ?? [];
		for (let i = branch.length - 1; i >= 0; i--) {
			const entry = branch[i]!;
			if (isCollapseEntry(entry)) return true;
			if (isGroupEnd(entry)) return false;
		}
		return false;
	};

	const branchCountsFor = (entryId: string): TurnCounts | null => {
		const manager = ctxRef?.sessionManager ?? reloadHolder()[RELOAD_SESSION];
		const leafId = manager?.getLeafId();
		const cached = branchCache.get(entryId);
		if (cached && cached.leafId === leafId) return cached.counts;
		const branch = manager?.getBranch() ?? [];
		const index = branch.findIndex((entry) => entry.id === entryId);
		let counts: TurnCounts | null = zeroCounts();
		if (index !== -1) {
			let lastInGroup = true;
			for (let i = index + 1; i < branch.length; i++) {
				const entry = branch[i]!;
				if (isCollapseEntry(entry)) {
					lastInGroup = false;
					break;
				}
				if (isGroupEnd(entry)) break;
			}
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
					if (entry.type === "message") {
						const message = entry.message;
						if (message.role === "assistant") {
							const turn = countTurn(message.content);
							for (const [key] of CATEGORY_LABELS) counts[key] += turn[key];
							if (hasVisibleText(message.content)) break;
							continue;
						}
						if (message.role === "toolResult") continue;
						break;
					}
					if (entry.type === "custom_message" || entry.type === "compaction" || entry.type === "branch_summary") break;
				}
			}
		}
		branchCache.set(entryId, { leafId, counts });
		return counts;
	};

	pi.registerEntryRenderer(ENTRY_TYPE, (entry, _options, theme) => {
		const legacy = normalizeCounts(entry.data);
		const live = isLiveEntry(entry.data);
		const initial = branchCountsFor(entry.id);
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

	pi.on("message_start", (event, ctx) => {
		ctxRef = ctx;
		if (event.message.role !== "toolResult") appendedForMessage = false;
	});

	pi.on("message_update", (event, ctx) => {
		ctxRef = ctx;
		if (event.message.role !== "assistant") return;
		if (summarySegments(countTurn(event.message.content)).length === 0) return;
		appendedForMessage = true;
		if (hasOpenEntry()) return;
		pi.appendEntry(ENTRY_TYPE, { v: LIVE_REVISION });
	});

	pi.on("turn_end", (_event, ctx) => {
		ctxRef = ctx;
		if (appendedForMessage) tuiRef?.requestRender();
	});

	pi.on("agent_settled", (_event, ctx) => {
		ctxRef = ctx;
		if (appendedForMessage) tuiRef?.requestRender();
		appendedForMessage = false;
	});

	pi.on("session_start", (_event, ctx) => {
		ctxRef = ctx;
		reloadHolder()[RELOAD_SESSION] = undefined;
		appendedForMessage = false;
		branchCache.clear();
		if (ctx.mode !== "tui") return;
		ctx.ui.setHiddenThinkingLabel("");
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
		branchCache.clear();
	});

	pi.on("session_shutdown", (event, ctx) => {
		tuiRef = undefined;
		ctxRef = undefined;
		appendedForMessage = false;
		branchCache.clear();
		if (event.reason === "reload") {
			reloadHolder()[RELOAD_SESSION] = ctx.sessionManager;
			// reload 时 pi 已先 resetExtensionUI，再于重建会话前用该标签渲染；须在重建前恢复为空。
			if (ctx.mode === "tui") ctx.ui.setHiddenThinkingLabel("");
		}
	});
}
