import { useSyncExternalStore } from "react";
import { cookieText, cookieValue, writeCookie } from "./lib/cookies.ts";

/**
 * Who "you" are for My work (SHIP-299.4): the names this browser's person goes by, as an assignee or a claim's holder
 * (a person's name, a CLI actor, their agents' names). A preference kept in a cookie like the theme (`lib/cookies.ts`),
 * read only to choose which issues My work lists; it never names who writes (the service does, ADR 0020).
 */

export const ME_COOKIE = "shipfr_me";

/** The most names kept, and the longest one. */
const MAX_NAMES = 20;
const MAX_NAME = 100;

/** The names a cookie keeps: each once (ignoring case), trimmed, in the order chosen. */
export function meFromCookie(cookies: string): readonly string[] {
	const raw = cookieValue(cookies, ME_COOKIE);
	if (raw === undefined || raw === "") return [];
	let text: string;
	try {
		text = decodeURIComponent(raw);
	} catch {
		return [];
	}
	return cleanNames(text.split("\n"));
}

/** Names as kept: trimmed, single lines, not empty, each once ignoring case, at most `MAX_NAMES`. */
export function cleanNames(names: readonly string[]): readonly string[] {
	const kept: string[] = [];
	for (const name of names) {
		const clean = name
			.replace(/[\r\n]/g, " ")
			.trim()
			.slice(0, MAX_NAME);
		if (clean === "" || kept.some((each) => each.toLowerCase() === clean.toLowerCase())) continue;
		kept.push(clean);
		if (kept.length === MAX_NAMES) break;
	}
	return kept;
}

/** The cookie that keeps these names; none clears it. */
export function meCookie(names: readonly string[]): string {
	const kept = cleanNames(names);
	return cookieText(ME_COOKIE, kept.length === 0 ? null : encodeURIComponent(kept.join("\n")));
}

const listeners = new Set<() => void>();
let cached: { readonly cookies: string; readonly names: readonly string[] } | null = null;

function read(): readonly string[] {
	const cookies = document.cookie;
	if (cached === null || cached.cookies !== cookies)
		cached = { cookies, names: meFromCookie(cookies) };
	return cached.names;
}

/** The names you go by, kept current as they change. */
export function useMe(): readonly string[] {
	return useSyncExternalStore((listener) => {
		listeners.add(listener);
		return () => listeners.delete(listener);
	}, read);
}

/** Keeps the names you go by. */
export function setMe(names: readonly string[]): void {
	writeCookie(meCookie(names));
	for (const listener of listeners) listener();
}

/**
 * The names to suggest: the assignees and claim holders the projects use, and the agent profiles', each once, by how
 * many issues name them, then alphabetically; those already chosen are left out.
 */
export function nameSuggestions(
	names: readonly (string | null | undefined)[],
	chosen: readonly string[],
): readonly string[] {
	const counts = new Map<string, { name: string; n: number }>();
	for (const name of names) {
		const clean = name?.trim() ?? "";
		if (clean === "") continue;
		const key = clean.toLowerCase();
		const seen = counts.get(key);
		if (seen === undefined) counts.set(key, { name: clean, n: 1 });
		else seen.n += 1;
	}
	const taken = new Set(chosen.map((name) => name.toLowerCase()));
	return [...counts.entries()]
		.filter(([key]) => !taken.has(key))
		.sort(([, a], [, b]) => b.n - a.n || a.name.localeCompare(b.name))
		.map(([, { name }]) => name);
}
