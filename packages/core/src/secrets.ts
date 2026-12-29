import type { SecretPattern } from "@shipfr/contracts";
import { plainText } from "@shipfr/markdown";

/**
 * One secret found in a text (ADR 0033): its pattern and where it is, never its value. `start` and `end` are UTF-16
 * offsets, for a caller that masks or compares; `line` and `column` are 1-based.
 */
export interface SecretMatch {
	readonly pattern: SecretPattern;
	readonly line: number;
	readonly column: number;
	readonly start: number;
	readonly end: number;
}

interface Shape {
	readonly pattern: SecretPattern;
	/** Global and sticky-free; the look-arounds keep a match standing alone. */
	readonly regex: RegExp;
}

/**
 * The patterns, each standing alone: not preceded or followed by a character of its own set, so a longer word holding a
 * prefix doesn't match. Placeholders such as `ghp_<token>` never match, and nothing is guessed from entropy.
 */
const SHAPES: readonly Shape[] = [
	{ pattern: "aws_access_key", regex: /(?<![A-Za-z0-9])(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Za-z0-9])/g },
	{
		pattern: "github_token",
		regex:
			/(?<![A-Za-z0-9_])(?:gh[pousr]_[A-Za-z0-9]{36}(?![A-Za-z0-9])|github_pat_[A-Za-z0-9_]{82}(?![A-Za-z0-9_]))/g,
	},
	{ pattern: "gitlab_token", regex: /(?<![A-Za-z0-9_-])glpat-[A-Za-z0-9_-]{20}(?![A-Za-z0-9_-])/g },
	{ pattern: "slack_token", regex: /(?<![A-Za-z0-9_-])xox[abprs]-[A-Za-z0-9-]{10,}/g },
	{ pattern: "stripe_key", regex: /(?<![A-Za-z0-9_])[sr]k_live_[A-Za-z0-9]{24,}/g },
	{ pattern: "anthropic_key", regex: /(?<![A-Za-z0-9_-])sk-ant-[A-Za-z0-9_-]{32,}/g },
	{
		pattern: "openai_key",
		regex: /(?<![A-Za-z0-9_-])(?:sk-proj-[A-Za-z0-9_-]{32,}|sk-[A-Za-z0-9]{48}(?![A-Za-z0-9_-]))/g,
	},
	{ pattern: "npm_token", regex: /(?<![A-Za-z0-9_])npm_[A-Za-z0-9]{36}(?![A-Za-z0-9])/g },
	{ pattern: "google_api_key", regex: /(?<![A-Za-z0-9_-])AIza[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])/g },
	{
		pattern: "jwt",
		regex:
			/(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{7,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?![A-Za-z0-9_-])/g,
	},
];

/** A private key block's first line; the label (`RSA `, `OPENSSH `, `ENCRYPTED `) is short, so its run is bounded. */
const PRIVATE_KEY_HEADER = /-----BEGIN ([A-Z ]{0,40})PRIVATE KEY-----/g;

/** How far after its header a private key block's END line is looked for. */
const PRIVATE_KEY_SPAN = 16_384;

/**
 * Each private key block: its header, through its END line when one follows within `PRIVATE_KEY_SPAN` and before the
 * next header, so the index masks the key itself too. Linear: the END is found with `indexOf`, never by backtracking.
 */
function privateKeys(
	text: string,
	found: { pattern: SecretPattern; start: number; end: number }[],
): void {
	PRIVATE_KEY_HEADER.lastIndex = 0;
	const headers = [...text.matchAll(PRIVATE_KEY_HEADER)];
	for (const [i, header] of headers.entries()) {
		const start = header.index;
		const after = start + header[0].length;
		const limit = Math.min(headers[i + 1]?.index ?? text.length, after + PRIVATE_KEY_SPAN);
		const close = `-----END ${header[1] ?? ""}PRIVATE KEY-----`;
		const at = text.slice(after, limit).indexOf(close);
		const end = at === -1 ? after : after + at + close.length;
		found.push({ pattern: "private_key", start, end });
	}
}

/** A credential shorter than this is never looked for: it would match ordinary words. */
const CREDENTIAL_MIN = 16;

/**
 * Every secret in `text`: the patterns, where each stands alone, and each of `credentials` (ShipFR's own live ones,
 * passed in by the caller) wherever it appears, even inside a longer word: 16 or more random characters are never an
 * ordinary word, and a token run into other text (`id_<token>`) is still the token. Sorted by position; where two overlap, the first (the longer at a tie) is kept.
 */
export function findSecrets(text: string, credentials: readonly string[] = []): SecretMatch[] {
	const found: { pattern: SecretPattern; start: number; end: number }[] = [];
	if (mayHold(text, "private_key")) privateKeys(text, found);
	for (const { pattern, regex } of SHAPES) {
		// Cheap first: most texts hold no prefix at all.
		if (!mayHold(text, pattern)) continue;
		regex.lastIndex = 0;
		for (const match of text.matchAll(regex)) {
			found.push({ pattern, start: match.index, end: match.index + match[0].length });
		}
	}
	for (const credential of new Set(credentials.flatMap(credentialForms))) {
		if (credential.length < CREDENTIAL_MIN) continue;
		let at = text.indexOf(credential);
		while (at !== -1) {
			const end = at + credential.length;
			found.push({ pattern: "shipfr_credential", start: at, end });
			at = text.indexOf(credential, end);
		}
	}
	if (found.length === 0) return [];
	found.sort((a, b) => a.start - b.start || b.end - a.end);
	const kept: SecretMatch[] = [];
	let lastEnd = -1;
	let line = 1;
	let lineStart = 0;
	let scanned = 0;
	for (const each of found) {
		if (each.start < lastEnd) continue;
		lastEnd = each.end;
		for (; scanned < each.start; scanned++) {
			if (text.charCodeAt(scanned) === 10) {
				line++;
				lineStart = scanned + 1;
			}
		}
		kept.push({ ...each, line, column: each.start - lineStart + 1 });
	}
	return kept;
}

/**
 * A live credential as written, and each form a body's plain text (`plainText`, what the search index holds) can leave
 * of it: a base64url token's `_` runs at its edges, or beside a `-`, read as emphasis marks and dropped. Each edge is
 * dropped or kept by what stands beside it, so the four ways are all looked for: a token that starts or ends with `_`
 * is still found, and masked, in the index (ADR 0033).
 */
function credentialForms(credential: string): readonly string[] {
	const known = FORMS.get(credential);
	if (known !== undefined) return known;
	const plain = (text: string): string => plainText(text).text;
	const forms = [
		...new Set([
			credential,
			plain(credential),
			plain(`${credential}a`).slice(0, -1),
			plain(`a${credential}`).slice(1),
			plain(`a${credential}a`).slice(1, -1),
		]),
	];
	// A service's credentials change only at a start: a few kept is every one in use.
	if (FORMS.size >= 16) FORMS.clear();
	FORMS.set(credential, forms);
	return forms;
}

const FORMS = new Map<string, readonly string[]>();

const PREFIXES: Readonly<Record<Exclude<SecretPattern, "shipfr_credential">, readonly string[]>> = {
	private_key: ["PRIVATE KEY-----"],
	aws_access_key: ["AKIA", "ASIA"],
	github_token: ["gh", "github_pat_"],
	gitlab_token: ["glpat-"],
	slack_token: ["xox"],
	stripe_key: ["_live_"],
	anthropic_key: ["sk-ant-"],
	openai_key: ["sk-"],
	npm_token: ["npm_"],
	google_api_key: ["AIza"],
	jwt: ["eyJ"],
};

function mayHold(text: string, pattern: SecretPattern): boolean {
	if (pattern === "shipfr_credential") return true;
	return PREFIXES[pattern].some((prefix) => text.includes(prefix));
}

/** The mask character: `•` in place of each character of a secret, so offsets, lines and lengths stay true. */
const SECRET_MASK = "•";

/**
 * `text` with every secret replaced by `•` of the same length (line breaks inside a private key block kept), so heading
 * positions and lines stay true and no part of the value is left (ADR 0033, the search index).
 */
export function maskSecrets(text: string, credentials: readonly string[] = []): string {
	const matches = findSecrets(text, credentials);
	if (matches.length === 0) return text;
	let out = "";
	let at = 0;
	for (const { start, end } of matches) {
		out += text.slice(at, start);
		out += text.slice(start, end).replace(/[^\r\n]/g, SECRET_MASK);
		at = end;
	}
	return out + text.slice(at);
}

/**
 * `text` with every secret replaced by `[redacted:<pattern>]` (ADR 0033): for what leaves ShipFR, a log line, a
 * diagnostics bundle or a pack to share. A private key block with no END line is masked to the end: what follows its
 * header is the key.
 */
export function redactSecrets(text: string, credentials: readonly string[] = []): string {
	const matches = findSecrets(text, credentials);
	if (matches.length === 0) return text;
	let out = "";
	let at = 0;
	for (const { pattern, start, end } of matches) {
		out += `${text.slice(at, start)}[redacted:${pattern}]`;
		at = end;
		if (pattern === "private_key" && !text.slice(start, end).includes("-----END ")) return out;
	}
	return out + text.slice(at);
}

/** Every string of a JSON value, not its keys, through `redactSecrets`. */
export function redactValue<T>(value: T, credentials: readonly string[] = []): T {
	return cleanValue(value, (text) => redactSecrets(text, credentials));
}

/**
 * What is said of a refused `input`, every secret it holds masked (ADR 0033): a message can quote a value with its tab
 * or line break escaped, which leaves a letter right before a token, so each is looked for as it stands in the input.
 */
export function redactRefusal<T>(value: T, input: unknown, credentials: readonly string[]): T {
	const given = new Map<string, SecretPattern>();
	cleanValue(input, (text) => {
		for (const { pattern, start, end } of findSecrets(text, credentials)) {
			given.set(text.slice(start, end), pattern);
		}
		return text;
	});
	if (given.size === 0) return redactValue(value, credentials);
	return cleanValue(value, (text) => {
		let out = redactSecrets(text, credentials);
		for (const [secret, pattern] of given) out = out.replaceAll(secret, `[redacted:${pattern}]`);
		return out;
	});
}

/** A JSON value with each of its strings, not its keys, as `clean` gives it. */
function cleanValue<T>(value: T, cleanText: (text: string) => string): T {
	const clean = (item: unknown): unknown => {
		if (typeof item === "string") return cleanText(item);
		if (Array.isArray(item)) return item.map(clean);
		if (typeof item === "object" && item !== null) {
			return Object.fromEntries(Object.entries(item).map(([key, inner]) => [key, clean(inner)]));
		}
		return item;
	};
	return clean(value) as T;
}

/**
 * The secrets of `after` that `before` didn't hold (ADR 0033: only a new secret refuses a write): a match whose value
 * appears nowhere in `before` among its own matches. A secret the file already held (added outside ShipFR) doesn't
 * count, wherever it moved.
 */
export function newSecrets(
	before: string | null,
	after: string,
	credentials: readonly string[] = [],
): SecretMatch[] {
	const found = findSecrets(after, credentials);
	if (found.length === 0 || before === null) return found;
	const held = new Set(
		findSecrets(before, credentials).map(({ start, end }) => before.slice(start, end)),
	);
	return found.filter(({ start, end }) => !held.has(after.slice(start, end)));
}
