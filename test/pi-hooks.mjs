import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { delimiter, join } from "node:path";
import { pathToFileURL } from "node:url";

function findPiRoot() {
	const pathDirs = (process.env.PATH ?? "").split(delimiter);
	for (const dir of pathDirs) {
		if (!dir) continue;
		for (const root of [join(dir, "node_modules"), join(dir, "..", "lib", "node_modules")]) {
			const piRoot = join(root, "@earendil-works", "pi-coding-agent");
			if (existsSync(join(piRoot, "dist", "index.js"))) return piRoot;
		}
	}
	throw new Error("pi-hooks: cannot locate @earendil-works/pi-coding-agent in global npm roots");
}

const piRoot = findPiRoot();
const piTui = join(piRoot, "node_modules", "@earendil-works", "pi-tui");
const piTuiRoot = existsSync(join(piTui, "dist", "index.js")) ? piTui : join(piRoot, "..", "pi-tui");

const targets = new Map([
	["@earendil-works/pi-coding-agent", join(piRoot, "dist", "index.js")],
	["@earendil-works/pi-tui", join(piTuiRoot, "dist", "index.js")],
]);

registerHooks({
	resolve(specifier, context, nextResolve) {
		const target = targets.get(specifier);
		if (!target) return nextResolve(specifier, context);
		if (!existsSync(target)) throw new Error(`pi-hooks: ${specifier} not found at ${target}`);
		return { url: pathToFileURL(target).href, shortCircuit: true };
	},
});
