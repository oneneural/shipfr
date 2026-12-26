import { Buffer } from "node:buffer";
import { realpathSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

/** Where the built app goes: beside the `shipfr` app's code, which serves it from `../web/` (ADR 0007). */
const outDir = fileURLToPath(new URL("../shipfr/web/", import.meta.url));

/**
 * Writes `.vite/bundled.json`: every file from `node_modules` that went into the build (code, CSS read by Tailwind,
 * fonts), so the pack can name each package with its license and refuse one outside the allowlist. The pack leaves
 * `.vite/` out of the tarball.
 */
export function bundledFiles(): Plugin {
	let root = "";
	const files = new Set<string>();
	const add = (id: string): void => {
		const path = resolve(root, id.replace(/[?#].*$/, ""));
		if (path.includes(`${sep}node_modules${sep}`)) files.add(path);
	};
	return {
		name: "shipfr-bundled-files",
		apply: "build",
		enforce: "pre",
		configResolved(config) {
			root = config.root;
		},
		// Tailwind reads the packages a stylesheet imports (tailwindcss, tw-animate-css) itself, so they never
		// become modules: note each package by its manifest.
		transform(code, id) {
			if (!id.endsWith(".css")) return;
			for (const [, spec] of code.matchAll(/@import\s+["']([^"'./][^"']*)["']/g)) {
				const parts = (spec ?? "").split("/");
				const name = parts[0]?.startsWith("@") ? parts.slice(0, 2) : parts.slice(0, 1);
				add(realpathSync(join(root, "node_modules", ...name, "package.json")));
			}
		},
		generateBundle(_options, bundle) {
			for (const id of this.getModuleIds()) add(id);
			for (const output of Object.values(bundle)) {
				if (output.type === "asset") for (const name of output.originalFileNames) add(name);
			}
			this.emitFile({
				type: "asset",
				fileName: ".vite/bundled.json",
				source: `${JSON.stringify([...files].sort(), null, "\t")}\n`,
			});
		},
	};
}

/**
 * The most JavaScript a first load may fetch, in bytes as built (minified, before compression): the entry chunk and
 * every chunk it imports statically, so before any screen's own chunk (SHIP-148, docs/performance.md). It is Vite's
 * chunk-size warning; past it the build fails, naming the size and the chunks.
 */
const FIRST_LOAD_BUDGET = 900_000;

/** Fails the build when the first load's JavaScript is over `FIRST_LOAD_BUDGET`. */
function firstLoadBudget(): Plugin {
	return {
		name: "shipfr-first-load-budget",
		apply: "build",
		generateBundle(_options, bundle) {
			const chunks = new Map<string, { code: string; imports: readonly string[] }>();
			const entries: string[] = [];
			for (const output of Object.values(bundle)) {
				if (output.type !== "chunk") continue;
				chunks.set(output.fileName, output);
				if (output.isEntry) entries.push(output.fileName);
			}
			const first = new Set<string>();
			const visit = (name: string): void => {
				if (first.has(name)) return;
				first.add(name);
				for (const imported of chunks.get(name)?.imports ?? []) visit(imported);
			};
			for (const entry of entries) visit(entry);
			const size = (name: string): number => Buffer.byteLength(chunks.get(name)?.code ?? "");
			const total = [...first].reduce((sum, name) => sum + size(name), 0);
			if (total <= FIRST_LOAD_BUDGET) return;
			const kB = (bytes: number): string => `${(bytes / 1000).toFixed(1)} kB`;
			const parts = [...first].map((name) => `${name} ${kB(size(name))}`).join(", ");
			this.error(
				`The first load is ${kB(total)} of JavaScript, over its ${kB(FIRST_LOAD_BUDGET)} budget (${parts}). ` +
					"Load what the first view doesn't need on demand (src/lazy.ts), as docs/performance.md says.",
			);
		},
	};
}

/**
 * Packages mermaid imports that never enter the build (SHIP-305.4): elkjs, whose license is outside the pack's
 * allowlist (diagrams use dagre instead), and KaTeX, which mermaid only calls for math in HTML labels, which are off.
 * Each is swapped for a stub that throws if it is ever reached.
 */
export const stubbed = [
	{
		find: /^elkjs\/lib\/elk\.bundled\.js$/,
		replacement: fileURLToPath(new URL("src/stubs/elk.ts", import.meta.url)),
	},
	{ find: /^katex$/, replacement: fileURLToPath(new URL("src/stubs/katex.ts", import.meta.url)) },
];

export default defineConfig({
	// First, so it reads each stylesheet before Tailwind compiles it.
	plugins: [bundledFiles(), react(), tailwindcss(), firstLoadBudget()],
	resolve: { alias: stubbed },
	build: {
		outDir,
		emptyOutDir: true,
		assetsInlineLimit: 0,
		sourcemap: false,
		// The entry holds the frame (React, the router, the query cache, Base UI, the sidebar and palette); each screen,
		// the open issue with its Markdown renderer, the document editor and the diagram renderer (mermaid, about 3.6 MB)
		// are chunks loaded when first shown (src/lazy.ts). `firstLoadBudget` fails the build past this size.
		chunkSizeWarningLimit: 900,
	},
});
