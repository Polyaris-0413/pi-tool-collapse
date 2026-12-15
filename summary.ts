export interface TurnCounts {
	thinking: number;
	read: number;
	bash: number;
	edit: number;
	write: number;
	tool: number;
}

export interface ContentBlock {
	type: string;
	thinking?: string;
	text?: string;
	name?: string;
}

export interface SummaryColors {
	title(text: string): string;
	dim(text: string): string;
}

export const CATEGORY_LABELS: ReadonlyArray<readonly [keyof TurnCounts, string]> = [
	["thinking", "Thinking"],
	["read", "Read"],
	["bash", "Bash"],
	["edit", "Edit"],
	["write", "Write"],
	["tool", "Tool"],
];

export interface SummarySegment {
	key: keyof TurnCounts;
	label: string;
	count: number;
}

type ToolCategory = Exclude<keyof TurnCounts, "thinking" | "tool">;

const TOOL_CATEGORIES = new Set<ToolCategory>(
	CATEGORY_LABELS.map(([key]) => key).filter((key): key is ToolCategory => key !== "thinking" && key !== "tool"),
);

export function zeroCounts(): TurnCounts {
	return { thinking: 0, read: 0, bash: 0, edit: 0, write: 0, tool: 0 };
}

function isNonBlank(value: unknown): value is string {
	return typeof value === "string" && value.trim().length > 0;
}

export function hasVisibleText(content: readonly ContentBlock[]): boolean {
	return content.some((block) => block.type === "text" && isNonBlank(block.text));
}

export function countTurn(content: readonly ContentBlock[]): TurnCounts {
	const counts = zeroCounts();
	let inThinkingRun = false;
	for (const block of content) {
		if (block.type === "thinking") {
			if (isNonBlank(block.thinking) && !inThinkingRun) {
				counts.thinking++;
				inThinkingRun = true;
			}
			continue;
		}
		inThinkingRun = false;
		if (block.type === "toolCall" && typeof block.name === "string") {
			const name = block.name.toLowerCase() as ToolCategory;
			if (TOOL_CATEGORIES.has(name)) counts[name]++;
			else counts.tool++;
		}
	}
	return counts;
}

export function summarySegments(counts: TurnCounts): SummarySegment[] {
	const segments: SummarySegment[] = [];
	for (const [key, label] of CATEGORY_LABELS) {
		const count = counts[key];
		if (count > 0) segments.push({ key, label, count });
	}
	return segments;
}

export function formatSummary(counts: TurnCounts, colors: SummaryColors): string {
	const segments = summarySegments(counts);
	if (segments.length === 0) return "";
	return segments
		.map((segment) => `${colors.title(segment.label)}${colors.dim(` × ${segment.count}`)}`)
		.join(colors.dim(" · "));
}

export function addCounts(target: TurnCounts, source: TurnCounts): TurnCounts {
	for (const [key] of CATEGORY_LABELS) target[key] += source[key];
	return target;
}

export function normalizeCounts(data: unknown): TurnCounts {
	const source = typeof data === "object" && data !== null ? (data as Record<string, unknown>) : {};
	const counts = zeroCounts();
	for (const [key] of CATEGORY_LABELS) {
		const value = source[key];
		counts[key] = typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;
	}
	return counts;
}
