import {
	ACTIVITY_KINDS,
	type ActivityKind,
	type ActivityRetention,
	DEFAULT_RETENTION,
	type Outcome,
	RETENTION_SPECS,
	type Retention,
	type RetentionName,
	type TranscriptRefusedDetails,
} from "@shipfr/contracts";
import { failure } from "./outcome.ts";
import type { Ports, RetentionValue } from "./ports.ts";

// Retention (ADR 0033, SHIP-201, call 9-A): what activity records and keeps, and whether a write may put a transcript
// reference in a project file. `shipfr prune` is in prune.ts.

/** The retention settings in effect: the ports' source, or every default when there is none (tests). */
export function retentionOf(ports: Pick<Ports, "retention">): Retention {
	return ports.retention?.current() ?? DEFAULT_RETENTION;
}

/** What an activity answer reports of retention (ADR 0033): days, entries, whether it records, and which kinds. */
export function activityRetention(retention: Retention): ActivityRetention {
	return {
		days: retention.activity_days,
		entries: retention.activity_entries,
		recording: retention.activity_days > 0,
		kinds: retention.activity_kinds,
	};
}

/** Whether an entry of this kind is recorded: recording is on (`activity_days` above 0) and the kind is chosen. */
export function records(retention: Retention, kind: ActivityKind): boolean {
	if (retention.activity_days === 0) return false;
	return retention.activity_kinds === null || retention.activity_kinds.includes(kind);
}

/** A retention value parsed, or why it isn't one. */
export type RetentionParse =
	| { readonly ok: true; readonly value: RetentionValue }
	| { readonly ok: false; readonly message: string };

/**
 * A retention setting's value from what was given (a CLI string, or JSON's number, word or list), or a message when it
 * isn't one. Bounds are checked by the caller for a number.
 */
export function retentionValue(name: RetentionName, given: RetentionValue): RetentionParse {
	const spec = RETENTION_SPECS[name];
	if (spec.kind === "number") {
		if (typeof given === "number") {
			return Number.isInteger(given)
				? { ok: true, value: given }
				: { ok: false, message: `${given} is not a whole number` };
		}
		if (typeof given === "string" && /^\s*\d+\s*$/.test(given)) {
			return { ok: true, value: Number(given.trim()) };
		}
		return { ok: false, message: `"${String(given)}" is not a whole number of ${spec.unit}` };
	}
	if (spec.kind === "choice") {
		const word = typeof given === "string" ? given.trim().toLowerCase() : given;
		if (typeof word === "string" && (spec.choices as readonly string[]).includes(word)) {
			return { ok: true, value: word };
		}
		return {
			ok: false,
			message: `"${String(given)}" is not ${spec.choices.map((choice) => `"${choice}"`).join(" or ")}`,
		};
	}
	const list =
		typeof given === "string"
			? given
					.split(",")
					.map((kind) => kind.trim())
					.filter((kind) => kind !== "")
			: Array.isArray(given)
				? given
				: null;
	if (list === null || !list.every((kind) => typeof kind === "string")) {
		return { ok: false, message: "activity_kinds takes a list of activity kinds" };
	}
	if (list.length === 0) {
		return {
			ok: false,
			message:
				"activity_kinds needs at least one kind (to record nothing, set retention.activity_days 0)",
		};
	}
	const unknown = list.find((kind) => !(ACTIVITY_KINDS as readonly string[]).includes(kind));
	if (unknown !== undefined) return { ok: false, message: `"${unknown}" is not an activity kind` };
	// Each kind once, in the order ShipFR lists them.
	return { ok: true, value: ACTIVITY_KINDS.filter((kind) => list.includes(kind)) };
}

/**
 * Whether a link, an artifact or a file names a place outside the project (ADR 0033's transcript references), in any
 * form, anywhere in the text where a path can start (at its start, after a space, or inside a quote, bracket or a
 * Markdown link's parentheses):
 * - an absolute path: `/…`, `//host/…`, `\\host\…`, `\…`, and a Windows drive with or without a slash (`C:\…`,
 *   `C:/…`, `C:foo`);
 * - the home: `~/…`, `~\…`, or another user's, `~bob/…`;
 * - a `file:` URL;
 * - a relative path whose `..` segments leave the project root (`../notes.md`, `docs/../../x`).
 * A URL with `://` other than `file:` (`https:`, `http:`) never is.
 */
export function isTranscriptReference(text: string): boolean {
	if (TRANSCRIPT.test(text)) return true;
	for (const token of text.split(TOKEN_BREAK)) {
		if (token === "" || token.includes("://")) continue;
		let depth = 0;
		for (const segment of token.split(/[/\\]/)) {
			if (segment === "..") depth -= 1;
			else if (segment !== "" && segment !== ".") depth += 1;
			if (depth < 0) return true;
		}
	}
	return false;
}

/** A form that starts outside the project, where a path can start. */
const TRANSCRIPT =
	/(?:^|[\s("'`<[])(?:file:|~(?:[\p{L}_][\p{L}\p{N}._-]*)?[/\\]|[/\\](?=\S)|[a-z]:(?=\S))/iu;

/** What separates one path from the next in free text: spaces, quotes, brackets and parentheses. */
const TOKEN_BREAK = /[\s"'`()<>[\]]+/;

/** `retention.transcript_refused`: `field` named a place outside the project; never the value. */
function transcriptRefused<T>(field: string, index: number): Outcome<T> {
	const details: TranscriptRefusedDetails = { field, index };
	const which = field === "artifact" ? "The artifact" : `${field} item ${index + 1}`;
	return failure(
		"retention.transcript_refused",
		`${which} names a place outside the project (an absolute path, a home path, a file: URL or a path leaving the project with ..), and this machine's retention.transcripts is "refuse", so nothing was written.`,
		{
			hint: "Link to a file in the project or an https URL instead, or allow it with `shipfr settings set retention.transcripts keep`.",
			details: { ...details },
		},
	);
}

/**
 * The first item of `items` that is a transcript reference under `transcripts: "refuse"`, as the refusal; null when the
 * setting keeps them or none is.
 */
export function refuseTranscripts<T>(
	ports: Pick<Ports, "retention">,
	field: string,
	items: readonly string[],
): Outcome<T> | null {
	if (retentionOf(ports).transcripts !== "refuse") return null;
	const index = items.findIndex(isTranscriptReference);
	return index === -1 ? null : transcriptRefused(field, index);
}
