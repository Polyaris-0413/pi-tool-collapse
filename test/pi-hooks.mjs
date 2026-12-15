import { existsSync, readFileSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import { delimiter, join } from "node:path";
import { pathToFileURL } from "node:url";

function findPackageDir(specifier, fromFile) {
	const nodeModulesPaths = createRequire(fromFile).resolve.paths(specifier) ?? [];
	for (const nodeModules of nodeModulesPaths) {
		const dir = join(nodeModules, specifier);
		if (existsSync(join(dir, "package.json"))) return dir;
	}
	return undefined;
}

function findGlobalPackage(specifier) {
	for (const dir of (process.env.PATH ?? "").split(delimiter).filter(Boolean)) {
		for (const base of [dir, join(dir, "..", "lib")]) {
			const packageDir = findPackageDir(specifier, join(base, "package.json"));
			if (packageDir) return packageDir;
		}
	}
	return undefined;
}

function packageEntry(packageDir, specifier) {
	const manifest = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"));
	const rootExport = manifest.exports?.["."] ?? manifest.exports;
	const entry =
		typeof rootExport === "string"
			? rootExport
			: (rootExport?.import ?? rootExport?.default ?? manifest.main ?? "index.js");
	const path = join(packageDir, entry);
	if (!existsSync(path)) throw new Error(`pi-hooks: ${specifier} entry not found at ${path}`);
	return path;
}

function resolveEntry(specifier, packageDir) {
	if (!packageDir) throw new Error(`pi-hooks: cannot locate ${specifier} in local or global npm roots`);
	return packageEntry(packageDir, specifier);
}

const PI_SPECIFIER = "@earendil-works/pi-coding-agent";
const TUI_SPECIFIER = "@earendil-works/pi-tui";

const piDir = findPackageDir(PI_SPECIFIER, import.meta.url) ?? findGlobalPackage(PI_SPECIFIER);
const piEntry = resolveEntry(PI_SPECIFIER, piDir);
const tuiDir =
	findPackageDir(TUI_SPECIFIER, piEntry) ??
	findPackageDir(TUI_SPECIFIER, import.meta.url) ??
	findGlobalPackage(TUI_SPECIFIER);
const tuiEntry = resolveEntry(TUI_SPECIFIER, tuiDir);

const targets = new Map([
	[PI_SPECIFIER, piEntry],
	[TUI_SPECIFIER, tuiEntry],
]);

registerHooks({
	resolve(specifier, context, nextResolve) {
		const target = targets.get(specifier);
		if (!target) return nextResolve(specifier, context);
		return { url: pathToFileURL(target).href, shortCircuit: true };
	},
});
