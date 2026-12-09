import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { bundledFiles, stubbed } from "./vite.config.ts";

/**
 * The static site's renderer (ADR 0034): `src/static/render.tsx` built for Node into one file beside the `shipfr` app's
 * code, which loads it only for `shipfr export site` (`../static/render.js` from `dist/`). React, react-dom's server
 * renderer and the Markdown pipeline go in it; mermaid doesn't, since a static page shows a diagram as its source.
 */
const outDir = fileURLToPath(new URL("../shipfr/static/", import.meta.url));

export default defineConfig({
	plugins: [bundledFiles(), react()],
	resolve: {
		alias: [
			...stubbed,
			{
				find: /^\.\.\/diagram-render\.ts$/,
				replacement: fileURLToPath(new URL("src/stubs/diagram-render.ts", import.meta.url)),
			},
		],
	},
	// Nothing from `public/`: the renderer is code only.
	publicDir: false,
	ssr: { noExternal: true, target: "node" },
	build: {
		ssr: "src/static/render.tsx",
		outDir,
		emptyOutDir: true,
		sourcemap: false,
		// For `.vite/bundled.json`, which the pack reads to name every package in the notices.
		ssrEmitAssets: true,
		minify: true,
		target: "node24",
		rolldownOptions: {
			output: { entryFileNames: "render.js", format: "es", codeSplitting: false },
		},
	},
});
