import { useSyncExternalStore } from "react";
import { boundLegacy, privateValue, subscribePrivate, updatePrivate } from "./private-cookies.ts";

/**
 * Who "you" are for My work (SHIP-299.4): the names this browser's person goes by, as an assignee or a claim's holder
 * (a person's name, a CLI actor, their agents' names). A private preference, kept sealed in a cookie
 * (`private-cookies.ts`, ADR 0033), read only to choose which issues My work lists; it never names who writes (the
 * service does, ADR 0020).
 */

/** The cookie that kept the names before ADR 0033; now sealed as `shipfr_me_sealed`, holding the same text. */
const ME_COOKIE = "shipfr_me";

/** The most names kept, and the longest one. */
const MAX_NAMES = 20;
const MAX_NAME = 100;
/** The most bytes the kept text may take before sealing, so the sealed cookie stays under 4,000 (as the recent lists'). */
export const MAX_ME_BYTES = 2800;

/** The names a cookie's text keeps: each once (ignoring case), trimmed, in the order chosen. */
export function meFromValue(raw: string | undefined): readonly string[] {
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

/**
 * The text that keeps these names (only characters a cookie value may hold), at most `MAX_ME_BYTES`: the first names
 * that fit, in the order chosen. Null when there are none.
 */
export function meValue(names: readonly string[]): string | null {
	const kept: string[] = [];
	for (const name of cleanNames(names)) {
		if (encodeURIComponent([...kept, name].join("\n")).length > MAX_ME_BYTES) break;
		kept.push(name);
	}
	return kept.length === 0 ? null : encodeURIComponent(kept.join("\n"));
}

// An old plain cookie kept names under no byte bound: it is sealed within this one.
boundLegacy(ME_COOKIE, (text) => meValue(meFromValue(text)));

let cached: { readonly value: string | undefined; readonly names: readonly string[] } | null = null;

function read(): readonly string[] {
	const value = privateValue(ME_COOKIE);
	if (cached === null || cached.value !== value) cached = { value, names: meFromValue(value) };
	return cached.names;
}

/** The names you go by, kept current as they change. */
export function useMe(): readonly string[] {
	return useSyncExternalStore(subscribePrivate, read);
}

/** Keeps the names you go by. */
export function setMe(names: readonly string[]): void {
	void updatePrivate(ME_COOKIE, () => meValue(names));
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
