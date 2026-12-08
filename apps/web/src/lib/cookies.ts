/**
 * The page's own preferences live in cookies, not localStorage: the service picks a new port at each start
 * (ADR 0003), and localStorage belongs to one origin, port included, so it would be lost at every restart. A cookie
 * belongs to the host, so every port on 127.0.0.1 shares it, and so does every other server there, another user's
 * included. Values written plainly here say nothing private (the theme, the layout); the names you go by and where you
 * were in each project are sealed first (`private-cookies.ts`, ADR 0033).
 */

/** 400 days, the longest a browser keeps a cookie. */
const MAX_AGE = 400 * 24 * 60 * 60;

/** The value of one cookie in `document.cookie`, or undefined when it isn't there. */
export function cookieValue(cookies: string, name: string): string | undefined {
	for (const pair of cookies.split(";")) {
		const at = pair.indexOf("=");
		if (at > 0 && pair.slice(0, at).trim() === name) return pair.slice(at + 1).trim();
	}
	return undefined;
}

/** The cookie that keeps `value` under `name` for this host, or clears it (null). */
export function cookieText(name: string, value: string | null): string {
	return value === null
		? `${name}=; Path=/; Max-Age=0; SameSite=Strict`
		: `${name}=${value}; Path=/; Max-Age=${MAX_AGE}; SameSite=Strict`;
}

/** Keeps a cookie made by `cookieText`. */
export function writeCookie(text: string): void {
	// biome-ignore lint/suspicious/noDocumentCookie: cookieText builds the value from fixed words and numbers, and the synchronous write is what public/theme.js reads before the first paint (the Cookie Store API is async and only in Safari 18.4 and later).
	document.cookie = text;
}
