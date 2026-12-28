// The static site's stylesheet (ADR 0034), inline in every page: DESIGN.md's colour tokens in light and dark, chosen
// by `prefers-color-scheme`, and system fonts, so a page loads nothing. It styles elements and the few classes the
// static rendering adds (`align-*`, `ref-status`, `sr-only`); the board's utility classes in the markup do nothing here.

export const SITE_CSS = `:root {
	color-scheme: light dark;
	--background: oklch(0.99 0.003 120);
	--surface: oklch(1 0 0);
	--muted: oklch(0.96 0.006 120);
	--border: oklch(0 0 0 / 8%);
	--input: oklch(0 0 0 / 12%);
	--foreground: oklch(0.261 0.025 131);
	--muted-foreground: oklch(0.5 0.015 128);
	--primary: oklch(0.46 0.12 132);
	--status-done: oklch(0.52 0.13 150);
	--code-comment: oklch(0.52 0.015 128);
	--code-keyword: oklch(0.5 0.17 300);
	--code-string: oklch(0.48 0.12 145);
	--code-number: oklch(0.52 0.14 55);
	--code-title: oklch(0.48 0.13 250);
	--code-type: oklch(0.5 0.12 200);
	--code-deletion: oklch(0.52 0.19 25);
	--callout-note: oklch(0.5 0.13 250);
	--callout-tip: oklch(0.5 0.12 150);
	--callout-important: oklch(0.5 0.17 300);
	--callout-warning: oklch(0.52 0.12 70);
	--callout-caution: oklch(0.52 0.19 25);
}
@media (prefers-color-scheme: dark) {
	:root {
		--background: oklch(0.17 0.01 128);
		--surface: oklch(0.202 0.017 129);
		--muted: oklch(0.24 0.012 128);
		--border: oklch(1 0 0 / 8%);
		--input: oklch(1 0 0 / 12%);
		--foreground: oklch(0.97 0.015 123);
		--muted-foreground: oklch(0.7 0.015 125);
		--primary: oklch(0.913 0.18 124);
		--status-done: oklch(0.72 0.15 150);
		--code-comment: oklch(0.66 0.015 125);
		--code-keyword: oklch(0.78 0.12 300);
		--code-string: oklch(0.82 0.13 135);
		--code-number: oklch(0.8 0.12 65);
		--code-title: oklch(0.8 0.1 240);
		--code-type: oklch(0.8 0.09 195);
		--code-deletion: oklch(0.74 0.15 25);
		--callout-note: oklch(0.78 0.1 245);
		--callout-tip: oklch(0.8 0.13 145);
		--callout-important: oklch(0.78 0.12 300);
		--callout-warning: oklch(0.82 0.13 80);
		--callout-caution: oklch(0.74 0.15 25);
	}
}
* { box-sizing: border-box; }
html { background: var(--background); color: var(--foreground); }
body {
	margin: 0;
	font: 14px/1.6 system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
	-webkit-font-smoothing: antialiased;
}
code, pre, .font-mono, .id { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace; }
a { color: var(--foreground); text-decoration: underline; text-decoration-color: color-mix(in oklch, var(--muted-foreground) 60%, transparent); text-underline-offset: 4px; }
a:hover { text-decoration-color: var(--foreground); }
a:focus-visible, input:focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; }
.top { border-bottom: 1px solid var(--border); padding: 12px 24px; display: flex; gap: 16px; align-items: baseline; }
.top a { font-weight: 600; text-decoration: none; }
.top .meta { color: var(--muted-foreground); font-size: 12px; }
main { max-width: 860px; margin: 0 auto; padding: 24px; }
h1.title { font-size: 22px; line-height: 30px; margin: 0 0 4px; font-weight: 600; }
.subtitle { color: var(--muted-foreground); margin: 0 0 16px; font-size: 13px; }
.id { color: var(--muted-foreground); font-size: 12px; }
dl.fields { display: grid; grid-template-columns: max-content 1fr; gap: 4px 16px; margin: 0 0 24px; padding: 12px 16px; border: 1px solid var(--border); border-radius: 6px; background: var(--surface); font-size: 13px; }
dl.fields dt { color: var(--muted-foreground); }
dl.fields dd { margin: 0; }
dl.fields ul { margin: 0; padding: 0; list-style: none; }
.left-out { color: var(--muted-foreground); }
section.part { margin-top: 32px; }
section.part > h2 { font-size: 13px; text-transform: none; color: var(--muted-foreground); font-weight: 600; margin: 0 0 8px; border-bottom: 1px solid var(--border); padding-bottom: 4px; }
ul.list { list-style: none; margin: 0; padding: 0; }
ul.list li { display: flex; gap: 8px; align-items: baseline; padding: 4px 0; border-bottom: 1px solid var(--border); }
ul.list .status { margin-left: auto; color: var(--muted-foreground); font-size: 12px; white-space: nowrap; }
.search { margin: 16px 0 8px; }
.search input { width: 100%; font: inherit; color: inherit; background: var(--surface); border: 1px solid var(--input); border-radius: 6px; padding: 8px 10px; }
.search-status { color: var(--muted-foreground); font-size: 12px; margin: 0 0 8px; min-height: 1em; }
.selection { color: var(--muted-foreground); font-size: 13px; margin: 0; padding-left: 18px; }
article.comment { border: 1px solid var(--border); border-radius: 6px; padding: 8px 12px; margin: 8px 0; background: var(--surface); }
article.comment header { color: var(--muted-foreground); font-size: 12px; }
.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
.body { overflow-wrap: anywhere; }
.body.document { font-size: 15px; line-height: 26px; }
.body h1, .body h2, .body h3, .body h4, .body h5, .body h6 { line-height: 1.3; margin: 1.4em 0 0.5em; font-weight: 600; }
.body h1 { font-size: 1.6em; } .body h2 { font-size: 1.3em; } .body h3 { font-size: 1.1em; } .body h4, .body h5, .body h6 { font-size: 1em; }
.body > div > :first-child { margin-top: 0; }
.body p { margin: 0.6em 0; }
.body .undrawn { white-space: pre-wrap; }
.body ul, .body ol { margin: 0.5em 0; padding-left: 1.4em; }
.body li[data-checked], .body li:has(> p:first-child > input[type="checkbox"]) { list-style: none; position: relative; }
.body ul.contains-task-list { padding-left: 0.4em; }
.body li[data-criterion] > span:nth-child(2), .body li[data-criterion] .font-mono { color: var(--muted-foreground); font-size: 12px; margin-right: 6px; }
.body li[data-removed="true"] { text-decoration: line-through; color: var(--muted-foreground); }
.body input[type="checkbox"] { margin: 0 6px 0 0; vertical-align: -2px; accent-color: var(--status-done); }
.body li > span:first-child:has(input) { display: inline; position: static; }
.body li svg { display: none; }
.body blockquote { margin: 0.8em 0; padding-left: 12px; border-left: 2px solid var(--border); color: var(--muted-foreground); }
.body [data-callout] { margin: 0.8em 0; padding: 8px 12px; border-left: 2px solid; border-radius: 0 4px 4px 0; }
.body [data-callout] > p:first-child { font-weight: 500; margin-top: 0; display: flex; gap: 6px; align-items: center; }
.body [data-callout="note"] { border-color: var(--callout-note); } .body [data-callout="note"] > p:first-child { color: var(--callout-note); }
.body [data-callout="tip"] { border-color: var(--callout-tip); } .body [data-callout="tip"] > p:first-child { color: var(--callout-tip); }
.body [data-callout="important"] { border-color: var(--callout-important); } .body [data-callout="important"] > p:first-child { color: var(--callout-important); }
.body [data-callout="warning"] { border-color: var(--callout-warning); } .body [data-callout="warning"] > p:first-child { color: var(--callout-warning); }
.body [data-callout="caution"] { border-color: var(--callout-caution); } .body [data-callout="caution"] > p:first-child { color: var(--callout-caution); }
.body svg { width: 14px; height: 14px; flex-shrink: 0; }
.body details { margin: 0.8em 0; padding: 6px 12px; border: 1px solid var(--border); border-radius: 4px; }
.body summary { cursor: pointer; font-weight: 500; }
.body summary svg { display: none; }
.body hr { border: 0; border-top: 1px solid var(--border); margin: 1.4em 0; }
.body code { background: var(--muted); border-radius: 4px; padding: 1px 4px; font-size: 12px; }
.body pre { background: color-mix(in oklch, var(--muted) 50%, transparent); border: 1px solid var(--border); border-radius: 4px; padding: 12px; overflow-x: auto; font-size: 12px; line-height: 20px; }
.body pre code { background: transparent; padding: 0; }
.body table { border-collapse: collapse; width: 100%; font-size: 13px; margin: 0.8em 0; display: block; overflow-x: auto; }
.body th, .body td { border-bottom: 1px solid var(--border); padding: 6px 8px; text-align: left; }
.body th { color: var(--muted-foreground); font-weight: 500; }
.body .align-left { text-align: left; } .body .align-center { text-align: center; } .body .align-right { text-align: right; }
.body del { color: var(--muted-foreground); }
.body img { max-width: 100%; height: auto; border: 1px solid var(--border); border-radius: 4px; vertical-align: middle; }
.body [data-image-left-out] { display: inline-block; border: 1px solid var(--border); border-radius: 4px; padding: 0 6px; color: var(--muted-foreground); font-size: 12px; }
.body [data-left-out] { color: var(--muted-foreground); text-decoration: underline dotted; text-underline-offset: 4px; cursor: help; }
.body .ref-status { color: var(--muted-foreground); }
.body [data-wiki-broken] { color: var(--muted-foreground); }
.hljs-comment, .hljs-quote { color: var(--code-comment); }
.hljs-keyword, .hljs-selector-tag, .hljs-literal, .hljs-built_in, .hljs-meta .hljs-keyword { color: var(--code-keyword); }
.hljs-string, .hljs-regexp, .hljs-addition, .hljs-symbol, .hljs-template-tag { color: var(--code-string); }
.hljs-number, .hljs-variable, .hljs-template-variable, .hljs-attr, .hljs-attribute { color: var(--code-number); }
.hljs-title, .hljs-section, .hljs-name, .hljs-selector-id, .hljs-selector-class { color: var(--code-title); }
.hljs-type, .hljs-params, .hljs-meta, .hljs-tag, .hljs-bullet { color: var(--code-type); }
.hljs-deletion { color: var(--code-deletion); }
.hljs-emphasis { font-style: italic; }
.hljs-strong { font-weight: 600; }
footer.foot { max-width: 860px; margin: 0 auto; padding: 24px; color: var(--muted-foreground); font-size: 12px; }
@media (max-width: 600px) { main, footer.foot { padding: 16px; } dl.fields { grid-template-columns: 1fr; } }
`;
