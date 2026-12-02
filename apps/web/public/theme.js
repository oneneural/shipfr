// Applies the chosen theme before the first paint, so the page never flashes the other one. A file, not an inline
// script, because the page's CSP runs only scripts from the service. The rule matches src/theme.ts (themeFromCookie
// and isDark); test/theme.test.ts checks the two agree.
{
	const chosen = /(?:^|;)\s*shipfr_theme=(light|dark)\s*(?:;|$)/.exec(document.cookie)?.[1];
	const dark =
		chosen === "dark" ||
		(chosen === undefined && matchMedia("(prefers-color-scheme: dark)").matches);
	document.documentElement.classList.toggle("dark", dark);
	document
		.querySelector('meta[name="color-scheme"]')
		?.setAttribute("content", dark ? "dark" : "light");
}
