// @ts-check

import { existsSync, readdirSync } from "node:fs";
import react from "@astrojs/react";
import sitemap from "@astrojs/sitemap";
import starlight from "@astrojs/starlight";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "astro/config";
import { docsRegionsPlugin } from "./src/lib/docs-regions.ts";

/** The reference pages, generated from the code (SHIP-354). Until one is there, the sidebar has no reference group. */
const REFERENCE = new URL("./src/content/docs/docs/reference/", import.meta.url);
const hasReference =
	existsSync(REFERENCE) &&
	readdirSync(REFERENCE, { recursive: true }).some((file) => /\.mdx?$/.test(String(file)));

/** The shell languages whose code blocks show as a terminal, as Expressive Code's frames plugin counts them. */
const TERMINAL = "sh,bash,shell,zsh,console";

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
			customCss: ["./src/styles/global.css", "./src/styles/docs.css"],
			components: {
				ThemeProvider: "./src/components/ThemeScript.astro",
				ThemeSelect: "./src/components/ThemeSwitch.astro",
				Header: "./src/components/docs/Header.astro",
				PageTitle: "./src/components/docs/PageTitle.astro",
				Footer: "./src/components/DocsFooter.astro",
				MobileMenuFooter: "./src/components/docs/MobileMenuFooter.astro",
			},
			editLink: { baseUrl: "https://github.com/oneneural/shipfr/edit/main/apps/site/" },
			// The groups' labels are lowercase on purpose: the design sets them in mono, as written.
			sidebar: [
				{
					label: "getting started",
					items: [
						{ label: "What is ShipFR", link: "/docs/" },
						"docs/install",
						"docs/quickstart",
						"docs/connect-an-agent",
					],
				},
				{
					label: "working with shipfr",
					items: [
						"docs/projects-and-repositories",
						"docs/issues",
						"docs/docs-and-decisions",
						"docs/claims-and-leases",
						"docs/review-and-handoffs",
						"docs/web-app",
						"docs/importing",
					],
				},
				...(hasReference
					? [{ label: "reference", items: [{ autogenerate: { directory: "docs/reference" } }] }]
					: []),
				{ label: "more", items: [{ label: "Changelog", link: "/changelog/" }] },
			],
			expressiveCode: {
				// Code blocks follow the page's theme. The dark theme is Starlight's `data-theme="dark"` only once the theme
				// script has run (`data-theme-choice`): without JavaScript, Starlight's static `data-theme="dark"` stays, and
				// a light system must still get the light theme, which Expressive Code's prefers-color-scheme rule gives
				// every root that isn't that dark selector.
				themeCssSelector: (theme) =>
					theme.type === "dark" ? "[data-theme='dark'][data-theme-choice]" : "[data-theme='light']",
				// A shell block is a terminal titled "terminal" (the design's header), and wraps on a narrow screen
				// rather than scrolling, its later lines indented.
				defaultProps: {
					overridesByLang: { [TERMINAL]: { title: "terminal", wrap: true, hangingIndent: 2 } },
				},
				styleOverrides: {
					borderRadius: "10px",
					borderColor: "var(--border)",
					codeFontSize: "0.84375rem",
					codeLineHeight: "1.75",
					codePaddingBlock: "0.875rem",
					codePaddingInline: "1rem",
					uiFontFamily: "var(--__sl-font-mono)",
					uiFontSize: "0.75rem",
					frames: {
						editorTabBarBackground: "var(--surface)",
						editorActiveTabBackground: "var(--surface)",
						editorActiveTabForeground: "var(--faint)",
						editorActiveTabIndicatorTopColor: "transparent",
						editorTabBarBorderBottomColor: "var(--border)",
						terminalTitlebarBackground: "var(--surface)",
						terminalTitlebarForeground: "var(--faint)",
						terminalTitlebarBorderBottomColor: "var(--border)",
						terminalTitlebarDotsOpacity: "0",
						inlineButtonForeground: "var(--muted-foreground)",
						inlineButtonBorderOpacity: "0",
					},
				},
			},
			// The site's own 404 page (src/pages/404.astro), with the landing pages' nav and footer.
			disable404Route: true,
		}),
		// Each docs table in a focusable, named region, and each <ComingSoon /> told its section (src/lib/docs-regions.ts):
		// a hast plugin on Astro's Markdown processor (Sätteri), added as Starlight adds its own, and after them.
		{
			name: "shipfr-docs-regions",
			hooks: {
				"astro:config:setup": ({ config }) => {
					config.markdown.processor.options.hastPlugins.push(docsRegionsPlugin());
				},
			},
		},
		react(),
		sitemap(),
	],
	vite: { plugins: [tailwindcss()] },
});
