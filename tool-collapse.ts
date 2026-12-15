import { CustomEditor, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Container, Text } from "@earendil-works/pi-tui";
import { countTurn, formatSummary, normalizeCounts, summarySegments } from "./summary.ts";

const ENTRY_TYPE = "tool-collapse";

type EditorArgs = ConstructorParameters<typeof CustomEditor>;

class CollapseEditor extends CustomEditor {
	readonly bindings: EditorArgs[2];

	constructor(tui: EditorArgs[0], theme: EditorArgs[1], keybindings: EditorArgs[2]) {
		super(tui, theme, keybindings);
		this.bindings = keybindings;
	}

	handleInput(data: string): void {
		if (this.bindings.matches(data, "app.tools.expand") || this.bindings.matches(data, "app.thinking.toggle")) {
			return;
		}
		super.handleInput(data);
	}
}

export default function (pi: ExtensionAPI) {
	pi.registerEntryRenderer(ENTRY_TYPE, (entry, _options, theme) => {
		const line = formatSummary(normalizeCounts(entry.data), {
			title: (text) => theme.fg("toolTitle", text),
			dim: (text) => theme.fg("dim", text),
		});
		if (line === "") return undefined;
		return new Text(line, pi.getSettings().outputPad ?? 1, 0);
	});

	pi.registerToolRenderer(() => ({
		renderShell: "self" as const,
		renderCall: () => new Container(),
		renderResult: () => new Container(),
	}));

	pi.on("turn_end", (event) => {
		if (event.message.role !== "assistant") return;
		const counts = countTurn(event.message.content);
		if (summarySegments(counts).length === 0) return;
		return {
			entries: [...event.entries, { type: "custom" as const, customType: ENTRY_TYPE, data: counts }],
		};
	});

	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		ctx.ui.setHiddenThinkingLabel("");
		if (!pi.getSettings().hideThinkingBlock) {
			ctx.ui.notify("tool-collapse: hideThinkingBlock is false, thinking blocks stay visible", "warning");
		}
		ctx.ui.setEditorComponent((tui, theme, keybindings) => new CollapseEditor(tui, theme, keybindings));
	});

	pi.on("session_shutdown", (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		ctx.ui.setEditorComponent(undefined);
	});
}
