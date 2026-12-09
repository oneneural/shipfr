// @ts-check
import react from "@astrojs/react";
import sitemap from "@astrojs/sitemap";
import starlight from "@astrojs/starlight";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "astro/config";

// shipfr.dev: static pages for Cloudflare Workers' static assets (wrangler.jsonc). Starlight serves /docs/ from
// src/content/docs/docs/; the landing pages and the 404 page are src/pages/, in layouts/Site.astro.
export default defineConfig({
	site: "https://shipfr.dev",
	output: "static",
	trailingSlash: "ignore",
	integrations: [
		starlight({
			title: "ShipFR",
			description:
				"Issues, docs and decisions in one place. A powerful agent harness for solo developers building complex software.",
			favicon: "/favicon.svg",
			head: [
				{
					tag: "link",
					attrs: { rel: "icon", href: "/favicon-32.png", sizes: "32x32", type: "image/png" },
				},
			],
			customCss: ["./src/styles/global.css"],
			components: {
				ThemeProvider: "./src/components/ThemeScript.astro",
				ThemeSelect: "./src/components/ThemeSwitch.astro",
				Footer: "./src/components/DocsFooter.astro",
			},
			// The site's own 404 page (src/pages/404.astro), with the landing pages' nav and footer.
			disable404Route: true,
		}),
		react(),
		sitemap(),
	],
	vite: { plugins: [tailwindcss()] },
});
