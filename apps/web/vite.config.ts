import { realpathSync } from "node:fs";
import { join, resolve } from "node:path";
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
function bundledFiles(): Plugin {
	let root = "";
	const files = new Set<string>();
	const add = (id: string): void => {
		const path = resolve(root, id.replace(/[?#].*$/, ""));
		if (path.includes("/node_modules/")) files.add(path);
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

export default defineConfig({
	// First, so it reads each stylesheet before Tailwind compiles it.
	plugins: [bundledFiles(), react(), tailwindcss()],
	build: {
		outDir,
		emptyOutDir: true,
		assetsInlineLimit: 0,
		sourcemap: false,
		// One bundle is right for an app served from this machine: nothing to gain from splitting it. About 835 kB
		// since the code highlighter's pinned grammars (SHIP-13.5, about 73 kB).
		chunkSizeWarningLimit: 900,
	},
});
