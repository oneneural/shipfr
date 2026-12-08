import {
	type Change,
	type Diagnostic,
	type Outcome,
	SECRET_PATTERN_LABELS,
	type SecretDetails,
} from "@shipfr/contracts";
import { failure } from "./outcome.ts";
import {
	type EventSink,
	PortFailure,
	type Ports,
	type SourceRead,
	type WrittenText,
} from "./ports.ts";
import { findSecrets, newSecrets, type SecretMatch } from "./secrets.ts";

/**
 * How one call's writes treat a secret they would add (ADR 0033): refused unless the call said `allow_secret`, which
 * then warns `content.secret_allowed` on the result and marks the call's changes, so their activity entries record it.
 */
export interface SecretPolicy {
	readonly allow: boolean;
	/** ShipFR's own live credentials the detector looks for: the service token, the call's holder token. */
	readonly credentials: readonly string[];
	/** The allowed secrets' warnings, gathered as the call writes. */
	readonly allowed: Diagnostic[];
	/** False for a write that can't say `allow_secret` (ShipFR's own, or a method outside `SECRET_WRITE_METHODS`). */
	readonly allowable?: boolean;
}

/** What a write's journal knows of the file it checks: whose it is, for the message. */
export interface SecretSubject {
	/** The issue the write is about, when the file is its own (`.shipfr/issues/`). */
	readonly issueId: string | null;
	/**
	 * Text the write moves rather than adds (a document's rename, ADR 0027): a secret it already held is not new in the
	 * file the write makes.
	 */
	readonly held?: Uint8Array | null;
}

const decoder = new TextDecoder("utf-8", { fatal: false });

export const SECRET_HINT =
	"Remove it, or send the write again with allow_secret if it is meant to be there.";

/** The hint for a write that can't say `allow_secret`: the secret has to go. */
const SECRET_HINT_REMOVE =
	"Remove it: this write never puts a secret in a project file, so keep it outside the project.";

/** The hint a refusal gives: `allow_secret` only where the write accepts it. */
function hintOf(policy: Pick<SecretPolicy, "allowable">): string {
	return policy.allowable === false ? SECRET_HINT_REMOVE : SECRET_HINT;
}

/**
 * Checks what a write would leave in a file before anything is written: a secret the file didn't hold refuses it with
 * `content.secret` (thrown as a `PortFailure`, which stops the writer untouched), unless the policy allows it, which
 * records a `content.secret_allowed` warning instead.
 */
export function checkWrittenText(
	policy: SecretPolicy,
	text: WrittenText,
	subject: SecretSubject,
): void {
	const after = decoder.decode(text.after);
	const before = beforeOf(text.before, subject.held);
	const added = newSecrets(before, after, policy.credentials);
	const [first] = added;
	if (first === undefined) return;
	const details = detailsOf(text.path, after, first, policy.credentials);
	const where = whereOf(text.path, details.field ?? "body", subject.issueId);
	if (!policy.allow) {
		const more = added.length > 1 ? ` and ${added.length - 1} more` : "";
		throw new PortFailure({
			code: "content.secret",
			message: `${where} would hold a secret (${first.pattern}, line ${first.line})${more}, so nothing was written.`,
			hint: hintOf(policy),
			details: { ...details },
		});
	}
	// A create that numbers again checks the same text twice: one warning is enough.
	if (
		policy.allowed.some(
			(each) =>
				each.details !== undefined &&
				"pattern" in each.details &&
				(each.details as SecretDetails).path === details.path &&
				each.line === first.line,
		)
	) {
		return;
	}
	policy.allowed.push({
		code: "content.secret_allowed",
		severity: "warning",
		message: `${where} now holds a secret (${first.pattern}, line ${first.line}), written because the write said allow_secret.`,
		line: first.line,
		details,
	});
}

/**
 * Checks a new file a write makes outside the write journal (a descriptor written by `project create` or `project add
 * --init`), before it is made: the same rule as `checkWrittenText`, from the ports' policy.
 */
export function checkNewFile(ports: Ports, path: string, lines: readonly string[]): void {
	checkWrittenText(
		policyOf(ports),
		{ path, before: null, after: new TextEncoder().encode(`${lines.join("\n")}\n`) },
		{ issueId: null },
	);
}

/**
 * Refuses text a write will add to a file before the write starts, for a write that changes another file first (a
 * submit moves the issue before its Submitted entry): a secret in it is `content.secret` unless the policy allows it.
 * The entry's own write checks again and warns `content.secret_allowed` when allowed.
 */
export function refusedText(
	policy: SecretPolicy,
	where: { readonly label: string; readonly path: string; readonly field: string },
	text: string,
): Outcome<never> | null {
	if (policy.allow) return null;
	const [first] = findSecrets(text, policy.credentials);
	if (first === undefined) return null;
	return failure(
		"content.secret",
		`${where.label} would hold a secret (${first.pattern}, line ${first.line}), so nothing was written.`,
		{
			hint: hintOf(policy),
			details: { path: where.path, field: where.field, pattern: first.pattern, line: first.line },
		},
	);
}

function beforeOf(before: Uint8Array | null, held: Uint8Array | null | undefined): string | null {
	const parts = [before, held ?? null].filter((part): part is Uint8Array => part !== null);
	if (parts.length === 0) return null;
	return parts.map((part) => decoder.decode(part)).join("\n");
}

/** Where a secret is, never what it is. */
export function detailsOf(
	path: string,
	text: string,
	match: SecretMatch,
	credentials: readonly string[] = [],
): SecretDetails {
	return {
		path,
		field: fieldAt(text, match.line, credentials),
		pattern: match.pattern,
		line: match.line,
	};
}

/**
 * The part of a file a line is in: the top-level frontmatter key whose value holds it, or `body`. A file with no
 * frontmatter is all body.
 */
export function fieldAt(text: string, line: number, credentials: readonly string[] = []): string {
	const lines = text.split("\n");
	if (lines[0]?.replace(/\r$/, "") !== "---") return "body";
	let close = -1;
	for (let i = 1; i < lines.length; i++) {
		const each = lines[i]?.replace(/\r$/, "");
		if (each === "---" || each === "...") {
			close = i;
			break;
		}
	}
	const index = line - 1;
	if (close === -1 || index <= 0 || index >= close) return "body";
	for (let i = index; i > 0; i--) {
		const key = /^([^\s#'"-][^:]*):(?:\s|$)/.exec(lines[i] ?? "");
		if (key?.[1] !== undefined) return keyName(key[1].trim(), credentials);
	}
	return "frontmatter";
}

/** A frontmatter key as a field name, or `frontmatter` when the key itself holds a secret: never the value. */
function keyName(key: string, credentials: readonly string[] = []): string {
	return findSecrets(key, credentials).length > 0 ? "frontmatter" : key;
}

/** Where the secret is, for a person: `ATL-42's body` for an issue's own file, else `The body of <path>`. */
function whereOf(path: string, field: string, issueId: string | null): string {
	if (issueId !== null && path.startsWith(".shipfr/issues/")) return `${issueId}'s ${field}`;
	return `The ${field} of ${path}`;
}

/** A parsed project file, as the views read it. */
interface ParsedFile {
	readonly data: Readonly<Record<string, unknown>>;
	readonly keyLines: ReadonlyMap<string, number>;
	readonly body: string;
	readonly bodyLine: number;
}

/**
 * The `content.secret_suspected` warnings for a parsed project file (ADR 0033): its body's secrets on their own lines,
 * and each frontmatter value that holds one on its key's line. Never the value, and never a key that is one.
 * `credentials` are ShipFR's live ones, when the caller has them; `keep` picks the matches to warn about.
 */
export function suspectedInSource(
	path: string,
	source: ParsedFile,
	credentials: readonly string[] = [],
	keep: (match: SecretMatch) => boolean = () => true,
): Diagnostic[] {
	const warnings: Diagnostic[] = [];
	for (const [key, value] of Object.entries(source.data)) {
		const texts = [...(findSecrets(key, credentials).some(keep) ? [key] : []), ...stringsOf(value)];
		if (texts.length === 0) continue;
		const [match] = findSecrets(texts.join("\n"), credentials).filter(keep);
		if (match === undefined) continue;
		const line = source.keyLines.get(key) ?? 1;
		warnings.push(
			suspected({ path, field: keyName(key, credentials), pattern: match.pattern, line }),
		);
	}
	for (const match of findSecrets(source.body, credentials).filter(keep)) {
		const line = source.bodyLine + match.line - 1;
		warnings.push(suspected({ path, field: "body", pattern: match.pattern, line }));
	}
	return warnings;
}

/**
 * The warnings for ShipFR's own live credentials in a parsed project file, which only a call that has them (a show
 * through the service) can look for: the views warn of the patterns alone.
 */
function suspectedCredentials(
	path: string,
	source: ParsedFile,
	credentials: readonly string[],
): Diagnostic[] {
	if (credentials.length === 0) return [];
	return suspectedInSource(
		path,
		source,
		credentials,
		(match) => match.pattern === "shipfr_credential",
	);
}

/** The `content.secret_suspected` warnings for a file read as text (a mounted document), each on its own line. */
export function suspectedInText(path: string, text: string): Diagnostic[] {
	return findSecrets(text).map((match) =>
		suspected({ path, field: fieldAt(text, match.line), pattern: match.pattern, line: match.line }),
	);
}

function suspected(details: SecretDetails): Diagnostic {
	return {
		code: "content.secret_suspected",
		severity: "warning",
		message: `${details.path} holds what looks like a ${SECRET_PATTERN_LABELS[details.pattern]} (${details.pattern}) on line ${details.line}.`,
		line: details.line,
		...(details.field === "body" || details.field === undefined ? {} : { key: details.field }),
		details,
	};
}

/** Every string in a frontmatter value, however deep. */
function stringsOf(value: unknown): string[] {
	if (typeof value === "string") return [value];
	if (Array.isArray(value)) return value.flatMap(stringsOf);
	if (typeof value === "object" && value !== null) return Object.values(value).flatMap(stringsOf);
	return [];
}

/** The call's policy, or for a write outside any call's (ShipFR's own): a secret refuses, unallowed. */
export function policyOf(ports: Pick<Ports, "secrets" | "credentials">): SecretPolicy {
	return (
		ports.secrets ?? {
			allow: false,
			credentials: ports.credentials?.live() ?? [],
			allowed: [],
			allowable: false,
		}
	);
}

/** The new policy for one call, or `invalid_input` for an `allow_secret` that isn't a boolean. */
export function secretPolicy(
	ports: Pick<Ports, "credentials">,
	input: { readonly allow_secret?: unknown; readonly holder?: unknown },
): Outcome<SecretPolicy> {
	const allow = input.allow_secret;
	if (allow !== undefined && typeof allow !== "boolean") {
		return failure("invalid_input", "allow_secret must be true or false.", {
			details: { field: "allow_secret" },
		});
	}
	const credentials = [...(ports.credentials?.live() ?? [])];
	const holder = input.holder;
	if (typeof holder === "object" && holder !== null && "token" in holder) {
		const token = (holder as { readonly token: unknown }).token;
		if (typeof token === "string") credentials.push(token);
	}
	return { ok: true, value: { allow: allow === true, credentials, allowed: [] }, warnings: [] };
}

/**
 * A call's ports under its secret policy: its writes check what they add, and once one has written an allowed secret,
 * each change it publishes says `allow_secret`, so its activity entry records it (ADR 0033).
 */
export function underPolicy<P extends { readonly events?: EventSink | undefined }>(
	ports: P,
	policy: SecretPolicy,
): P & { readonly secrets: SecretPolicy } {
	const { events } = ports;
	return {
		...ports,
		secrets: policy,
		...(events === undefined
			? {}
			: {
					events: {
						publish: (change: Change): void =>
							events.publish(
								policy.allowed.length > 0 ? { ...change, allow_secret: true } : change,
							),
					},
				}),
	};
}

/** A call's outcome with the warnings of the secrets it was allowed to write; a failure wrote none. */
export function withAllowed<T>(outcome: Outcome<T>, policy: SecretPolicy): Outcome<T> {
	if (!outcome.ok || policy.allowed.length === 0) return outcome;
	return { ...outcome, warnings: [...outcome.warnings, ...policy.allowed] };
}

/**
 * The warnings for ShipFR's live credentials in one file a show read (ADR 0033), read again only when there are live
 * credentials (through the service): none when the file can't be read or parsed, whose problem the view already says.
 */
export async function credentialsIn(
	credentials: Ports["credentials"],
	path: string,
	read: () => Promise<SourceRead>,
): Promise<Diagnostic[]> {
	const live = credentials?.live() ?? [];
	if (live.length === 0) return [];
	const got = await read();
	if (got.kind !== "read" || !got.source.ok) return [];
	return suspectedCredentials(path, got.source, live);
}
