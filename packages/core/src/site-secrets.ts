import type {
	Diagnostic,
	Outcome,
	SiteAllowedSecretAt,
	SitePage,
	SiteRendered,
} from "@shipfr/contracts";
import { plainText } from "@shipfr/markdown";
import { compare } from "./export-archive.ts";
import { failure, success } from "./outcome.ts";
import { fieldAt } from "./secret-writes.ts";
import { findSecrets } from "./secrets.ts";

// The secrets a static site would publish (ADR 0034, call 12, and its amendment of 2026-12-28): every one, in the
// files the pages come from, in every field of every page, and in each page as rendered, which is what a reader sees.
// So a token is found however its Markdown writes it (an escape, an entity, emphasis inside it), wherever it is. One
// found only as shown is traced back to the line that writes it. A value is held to compare and never given out.

/** A project file a page shows, as text: an issue's, a comment's or a document's. */
export interface SiteSource {
	/** The page that shows it, relative to the site's folder. */
	readonly page: string;
	/** The file, relative to the project root. */
	readonly path: string;
	readonly text: string;
}

/** The secrets of one kind on one line, for one page. */
interface Found extends Omit<SiteAllowedSecretAt, "count"> {
	readonly count: number;
	/** Where the page's own field holds it, for one found there: what the warning's details name. */
	readonly shownIn: { readonly field: string; readonly line: number } | null;
	/** True for one the site is named for already by another page: the index repeats every page's text. */
	readonly repeats: boolean;
}

/** The most secrets a refusal's message names; its details hold every one. */
const NAMED_MAX = 10;

const HINT =
	"Leave it out of the selection, remove the secret, or give --allow-secret if it is meant to be shared.";
const HINT_MANY =
	"Leave them out of the selection, remove the secrets, or give --allow-secret if every one is meant to be shared.";

/**
 * Looks for every secret the site would hold. Refused with `content.secret`, naming each by its file, kind and line,
 * unless `allow`, which lists each in `allowed_secrets` and warns `content.secret_allowed` for it.
 */
export function checkSiteSecrets(
	sources: readonly SiteSource[],
	pages: readonly SitePage[],
	rendered: readonly SiteRendered[],
	credentials: readonly string[],
	allow: boolean | undefined,
): Outcome<{
	readonly allowed: readonly SiteAllowedSecretAt[];
	readonly warnings: readonly Diagnostic[];
}> {
	const found = secretsOf(sources, pages, rendered, credentials);
	if (found.length === 0) return success({ allowed: [], warnings: [] });
	if (allow !== true) return refusal(found);
	const allowed = found
		.map(
			({ path, pattern, field, line, source, count }): SiteAllowedSecretAt => ({
				path,
				pattern,
				field,
				line,
				source,
				...(count === 1 ? {} : { count }),
			}),
		)
		.sort(
			(a, b) =>
				compare(a.path, b.path) ||
				compare(a.pattern, b.pattern) ||
				compare(a.source ?? "", b.source ?? "") ||
				a.line - b.line ||
				compare(a.field, b.field),
		);
	return success({ allowed, warnings: found.map(warningOf) });
}

function secretsOf(
	sources: readonly SiteSource[],
	pages: readonly SitePage[],
	rendered: readonly SiteRendered[],
	credentials: readonly string[],
): Found[] {
	const found = new Map<
		string,
		{ readonly each: Omit<Found, "count">; readonly marks: Set<string> }
	>();
	/** One line of a kind is one entry, and `marks` its secrets: one written there two times is one. */
	const add = (each: Omit<Found, "count">, mark: string): void => {
		const { path, source, field, pattern, line } = each;
		const key = [path, source ?? "", source === null ? field : "", pattern, line].join("\n");
		const known = found.get(key);
		if (known === undefined) found.set(key, { each, marks: new Set([mark]) });
		else known.marks.add(mark);
	};
	for (const { page, path, text } of sources) {
		for (const { pattern, line, start, end } of findSecrets(text, credentials)) {
			const field = fieldAt(text, line, credentials);
			const mark = markOf(text.slice(start, end), pattern);
			add({ path: page, pattern, field, line, source: path, shownIn: null, repeats: false }, mark);
		}
	}

	const trace = tracer(sources);
	/** The secrets each page is named for as shown, so one its body and its rendering both hold is looked at once. */
	const shown = new Map(pages.map((page) => [page.path, new Set<string>()]));
	/** The secrets no selected file writes, each named once and then repeated by the other pages that show it. */
	const untraced = new Set<string>();
	const look = (page: string, field: string, text: string): void => {
		for (const { pattern, line, start, end } of findSecrets(text, credentials)) {
			const mark = markOf(text.slice(start, end), pattern);
			const seen = shown.get(page);
			if (seen === undefined || seen.has(`${pattern}\n${mark}`)) continue;
			seen.add(`${pattern}\n${mark}`);
			const shownIn = { field, line };
			const lines = trace(mark);
			const own = lines.filter(({ source }) => source.page === page);
			// Another page's text on this one: the index's titles and search text, a child's title on its parent.
			const from = own.length > 0 ? own : lines.slice(0, 1);
			for (const { source, line: at } of from) {
				const its = fieldAt(source.text, at, credentials);
				const repeats = own.length === 0;
				add(
					{ path: page, pattern, field: its, line: at, source: source.path, shownIn, repeats },
					mark,
				);
			}
			if (from.length > 0) continue;
			const repeats = untraced.has(`${pattern}\n${mark}`);
			untraced.add(`${pattern}\n${mark}`);
			add({ path: page, pattern, field, line, source: null, shownIn, repeats }, mark);
		}
	};
	for (const page of pages)
		for (const [field, text] of fieldsOf(page)) look(page.path, field, text);
	for (const page of rendered) look(page.path, "text", shownText(page.html));
	return [...found.values()].map(({ each, marks }) => ({ ...each, count: marks.size }));
}

/** Finds the lines of the files that write a secret, given as `markOf` gives it; the files are read for it once. */
function tracer(
	sources: readonly SiteSource[],
): (mark: string) => readonly { readonly source: SiteSource; readonly line: number }[] {
	let written:
		| readonly { readonly source: SiteSource; readonly forms: readonly string[] }[]
		| null = null;
	return (mark) => {
		// Each file as its lines' letters: as written, and once a line's Markdown is read.
		written ??= sources.map((source) => {
			const lines = source.text.split("\n");
			return {
				source,
				forms: [
					lines.map((line) => lettersOf(decoded(line))).join("\n"),
					lines.map((line) => lettersOf(plainText(line).text)).join("\n"),
				],
			};
		});
		return written.flatMap(({ source, forms }) => {
			const lines = new Set(forms.flatMap((form) => linesHolding(form, mark)));
			return [...lines].sort((a, b) => a - b).map((line) => ({ source, line }));
		});
	};
}

/** The 1-based lines of `text` that hold `mark`. */
function linesHolding(text: string, mark: string): number[] {
	const lines: number[] = [];
	let line = 1;
	let counted = 0;
	for (let at = text.indexOf(mark); at !== -1; ) {
		for (; counted < at; counted++) if (text.charCodeAt(counted) === 10) line++;
		lines.push(line);
		const next = text.indexOf("\n", at);
		at = next === -1 ? -1 : text.indexOf(mark, next);
	}
	return lines;
}

/** Every string of a page, by its field (`milestone`, `children.0.title`, `search.2.text`). */
function fieldsOf(page: SitePage): (readonly [string, string])[] {
	const texts: [string, string][] = [];
	const walk = (value: unknown, field: string): void => {
		if (typeof value === "string") texts.push([field, value]);
		else if (Array.isArray(value)) {
			for (const [i, each] of value.entries()) walk(each, `${field}.${i}`);
		} else if (value !== null && typeof value === "object") {
			for (const [key, each] of Object.entries(value)) {
				walk(each, field === "" ? key : `${field}.${key}`);
			}
		}
	};
	walk(page, "");
	return texts;
}

/** The elements that sit inside a line of text: a token that crosses one still reads as one. */
const INLINE =
	/<\/?(?:a|b|code|del|em|i|ins|kbd|mark|q|s|small|span|strong|sub|sup|u|var|wbr)(?:\s[^<>]*)?\/?>/gi;

/**
 * What a rendered page shows, as text: its text with the inline elements gone and every other a line break, then its
 * attributes' values (an address, an alt text), a line each. The renderer writes `<`, `>`, `&` and quotes in text as
 * entities, so a tag is what stands between `<` and `>`.
 */
function shownText(html: string): string {
	// The page's own style and script are ShipFR's, and the index's data is its `search` field.
	const body = html.replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, "");
	const text = body.replace(INLINE, "").replace(/<[^<>]*>/g, "\n");
	const values = [...body.matchAll(/\s[a-z][a-z0-9-]*="([^"]*)"/gi)].map((match) => match[1] ?? "");
	return decoded([text, ...values].join("\n"));
}

const NAMED: Readonly<Record<string, string>> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
	lowbar: "_",
	UnderBar: "_",
	period: ".",
};

/** Character references read as their characters; one of another name is dropped. */
function decoded(text: string): string {
	return text.replace(
		/&(?:#x([0-9a-f]{1,6})|#([0-9]{1,7})|([a-z][a-z0-9]*));/gi,
		(_, hex, decimal, name) => {
			if (name !== undefined) return Object.hasOwn(NAMED, name) ? (NAMED[name] as string) : "";
			const code = hex === undefined ? Number(decimal) : Number.parseInt(hex, 16);
			return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
		},
	);
}

/** A secret as it is looked for in Markdown: its letters and digits alone, since any mark between may be written another way. */
function markOf(value: string, pattern: string): string {
	return lettersOf(pattern === "private_key" ? (value.split("\n")[0] ?? "") : value);
}

function lettersOf(text: string): string {
	return text.replace(/[^A-Za-z0-9]/g, "");
}

/** `github_token, line 12`, or `2 of github_token, line 12`. */
function kindAndLine({ pattern, line, count }: Found): string {
	return `${count === 1 ? "" : `${count} of `}${pattern}, line ${line}`;
}

function warningOf(each: Found): Diagnostic {
	const { path, pattern, field, line, source, shownIn } = each;
	const message =
		source === null
			? `${path} shows a secret in its ${field} (${kindAndLine(each)}), written because of --allow-secret.`
			: `${path} holds a secret from ${source} (${kindAndLine(each)}), written because of --allow-secret.`;
	return {
		code: "content.secret_allowed",
		severity: "warning",
		message,
		line,
		details:
			source === null || each.repeats
				? { path, field: shownIn?.field ?? field, pattern, line: shownIn?.line ?? line }
				: { path: source, field, pattern, line },
	};
}

/** `content.secret`: every secret by its file, kind and line, the first in the keys one alone always had. */
function refusal(found: readonly Found[]): Outcome<never> {
	// The index repeats the other pages' text: what it holds is named with the page it is from.
	const own = found.filter((each) => !each.repeats);
	const named = own.length > 0 ? own : found;
	const [first] = named as [Found];
	const secrets = named.map((each) => ({
		path: each.source ?? each.path,
		field: each.field,
		pattern: each.pattern,
		line: each.line,
		page: each.path,
		...(each.count === 1 ? {} : { count: each.count }),
	}));
	const total = named.reduce((sum, each) => sum + each.count, 0);
	const { path, field, pattern, line } = secrets[0] as (typeof secrets)[number];
	const details = { path, field, pattern, line, secrets };
	if (total === 1) {
		return failure(
			"content.secret",
			first.source === null
				? `${first.path} would show a secret in its ${field} (${pattern}), so no site was written.`
				: `${path} holds a secret (${pattern}, line ${line}), so no site was written.`,
			{ hint: HINT, details },
		);
	}
	const files = new Map<string, string[]>();
	for (const each of named.slice(0, NAMED_MAX)) {
		const from = each.source ?? `${each.path} in its ${each.field}`;
		files.set(from, [...(files.get(from) ?? []), kindAndLine(each)]);
	}
	const listed = [...files].map(([from, kinds]) => `${from} (${kinds.join("; ")})`).join(", ");
	const left = named.slice(NAMED_MAX).reduce((sum, each) => sum + each.count, 0);
	return failure(
		"content.secret",
		`The site would hold ${total} secrets, so none was written: ${listed}${left === 0 ? "" : `, and ${left} more, which --json lists`}.`,
		{ hint: HINT_MANY, details },
	);
}
