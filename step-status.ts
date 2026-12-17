export type StreamPhase = "thinking" | "text" | "toolcall";

export interface ToolIdentity {
	id?: string;
	name?: string;
}

export interface StepSnapshot {
	label: string;
	elapsedMs: number;
}

interface DisplayStep {
	key: string;
	label: string;
}

const WAITING_STEP: DisplayStep = { key: "waiting", label: "Waiting for response" };

function toolLabel(name?: string): string {
	const trimmed = name?.trim();
	return `Using ${trimmed ? trimmed : "Tool"}`;
}

export function formatElapsed(ms: number): string {
	const safe = Math.max(0, ms);
	if (safe < 60_000) return `${(Math.floor(safe / 100) / 10).toFixed(1)}s`;
	const totalSeconds = Math.floor(safe / 1000);
	const minutes = Math.floor(totalSeconds / 60);
	const seconds = String(totalSeconds % 60).padStart(2, "0");
	return `${minutes}:${seconds}`;
}

export function formatStepStatus(label: string, elapsedMs: number): string {
	return `${label} · ${formatElapsed(elapsedMs)}`;
}

export class StepTracker {
	private clock: () => number;
	private running: Array<{ id: string; name?: string }> = [];
	private stream: DisplayStep | null = null;
	private waiting = false;
	private startedKey: string | null = null;
	private startedAt = 0;

	constructor(clock: () => number = Date.now) {
		this.clock = clock;
	}

	streamPhase(phase: StreamPhase, tool?: ToolIdentity): void {
		this.waiting = false;
		if (phase === "thinking") this.stream = { key: "thinking", label: "Thinking" };
		else if (phase === "text") this.stream = { key: "text", label: "Replying" };
		else this.stream = { key: `tool:${tool?.id ?? ""}`, label: toolLabel(tool?.name) };
		this.touch();
	}

	endStream(): void {
		this.stream = null;
		this.touch();
	}

	enterWaiting(): void {
		this.waiting = true;
		this.touch();
	}

	toolStart(id: string, name?: string): void {
		this.stream = null;
		this.waiting = false;
		const existing = this.running.find((tool) => tool.id === id);
		if (existing) {
			if (name) existing.name = name;
		} else {
			this.running.push({ id, name });
		}
		this.touch();
	}

	toolEnd(id: string): void {
		this.running = this.running.filter((tool) => tool.id !== id);
		this.touch();
	}

	reset(): void {
		this.running = [];
		this.stream = null;
		this.waiting = false;
		this.startedKey = null;
		this.startedAt = 0;
	}

	current(): StepSnapshot | null {
		const displayed = this.displayed();
		if (!displayed) return null;
		return { label: displayed.label, elapsedMs: Math.max(0, this.clock() - this.startedAt) };
	}

	private displayed(): DisplayStep | null {
		const first = this.running[0];
		if (first) return { key: `tool:${first.id}`, label: toolLabel(first.name) };
		if (this.stream) return this.stream;
		return this.waiting ? WAITING_STEP : null;
	}

	private touch(): void {
		const displayed = this.displayed();
		if (!displayed) {
			this.startedKey = null;
			return;
		}
		if (displayed.key !== this.startedKey) {
			this.startedKey = displayed.key;
			this.startedAt = this.clock();
		}
	}
}
