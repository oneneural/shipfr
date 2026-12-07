import {
	type EditIssueInput,
	type IssueEdit,
	type IssueStatus,
	type IssueSummary,
	PRIORITY_LABEL,
	type Priority,
	type ShipfrError,
	type WorkflowState,
} from "@shipfr/contracts";
import { statusLabel } from "./statuses.ts";

/**
 * The fields the browser edits in place (ADR 0020); `epic`, `cycle` and `release` are the issue's `epic_uid`,
 * `cycle_uid` and `release_uid` (ADR 0031).
 */
export type EditField =
	| "title"
	| "status"
	| "priority"
	| "assignee"
	| "delegate"
	| "labels"
	| "epic"
	| "cycle"
	| "release";

/**
 * A field's value as the page holds it: a title or status, a priority, assignee or delegate (null for none), or the
 * labels.
 */
export type FieldValue = string | null | readonly string[];

export const FIELD_LABEL: Readonly<Record<EditField, string>> = {
	title: "Title",
	status: "Status",
	priority: "Priority",
	assignee: "Assignee",
	delegate: "Delegate",
	labels: "Labels",
	epic: "Epic",
	cycle: "Cycle",
	release: "Release",
};

export function fieldValue(issue: IssueSummary, field: EditField): FieldValue {
	// An issue in no epic has no `epic_uid` key at all (ADR 0031).
	if (field === "epic") return epicUidOf(issue);
	if (field === "cycle") return cycleUidOf(issue);
	if (field === "release") return releaseUidOf(issue);
	return issue[field];
}

/** The UID of the epic an issue is in, or null: a list row and a full read carry it, absent when none (ADR 0031). */
export function epicUidOf(issue: IssueSummary): string | null {
	return (issue as IssueSummary & { readonly epic_uid?: string | null }).epic_uid ?? null;
}

/** The UID of the cycle an issue is in, or null: absent from a list row and a full read when none (ADR 0031). */
export function cycleUidOf(issue: IssueSummary): string | null {
	return (issue as IssueSummary & { readonly cycle_uid?: string | null }).cycle_uid ?? null;
}

/**
 * The UID of the release an issue is planned for, or null: a list row and a full read carry it, absent when none
 * (ADR 0031).
 */
export function releaseUidOf(issue: IssueSummary): string | null {
	return (issue as IssueSummary & { readonly release_uid?: string | null }).release_uid ?? null;
}

/** The issue as it reads with `field` set to `value`: what the page shows while the write is on its way. */
export function withField<T extends IssueSummary>(
	issue: T,
	field: EditField,
	value: FieldValue,
): T {
	if (field === "epic") {
		const { epic_uid: _left, ...rest } = issue as T & { readonly epic_uid?: string | null };
		return (value === null ? rest : { ...rest, epic_uid: value }) as unknown as T;
	}
	if (field === "cycle") {
		const { cycle_uid: _left, ...rest } = issue as T & { readonly cycle_uid?: string | null };
		return (value === null ? rest : { ...rest, cycle_uid: value }) as unknown as T;
	}
	if (field === "release") {
		const { release_uid: _left, ...rest } = issue as T & { readonly release_uid?: string | null };
		return (value === null ? rest : { ...rest, release_uid: value }) as unknown as T;
	}
	return { ...issue, [field]: value };
}

export function sameValue(a: FieldValue, b: FieldValue): boolean {
	if (Array.isArray(a) || Array.isArray(b)) {
		if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
		return a.every((entry, index) => entry === b[index]);
	}
	return a === b;
}

/**
 * The edit's own key, as `editIssue` takes it: labels as the whole new list (ADR 0020), the epic and the release by
 * their UID or null (ADR 0031).
 */
export function editInput(field: EditField, value: FieldValue): Partial<EditIssueInput> {
	return { [field]: value } as Partial<EditIssueInput>;
}

/** A value in words, for the conflict view. */
export function valueText(
	field: EditField,
	value: FieldValue,
	states: readonly WorkflowState[],
): string {
	if (Array.isArray(value)) return value.length === 0 ? "No labels" : value.join(", ");
	if (value === null) {
		if (field === "delegate") return "No delegate";
		if (field === "epic") return "No epic";
		if (field === "cycle") return "No cycle";
		if (field === "release") return "No release";
		return field === "priority" ? "No priority" : field === "assignee" ? "Unassigned" : "None";
	}
	const text = value as string;
	if (field === "status") return statusLabel(text, states);
	if (field === "priority") return PRIORITY_LABEL[text as Priority] ?? text;
	return text;
}

/**
 * The states a status menu offers (ADR 0020): the current one and those its `next` allows, in workflow order. A status
 * the workflow doesn't have (or none) offers every state, so the issue can be moved back into the workflow.
 */
export function allowedMoves(
	states: readonly WorkflowState[],
	current: IssueStatus | null,
): readonly WorkflowState[] {
	const here = states.find((state) => state.slug === current);
	if (here === undefined || here.next === "any") return states;
	const next = here.next;
	return states.filter((state) => state.slug === current || next.includes(state.slug));
}

/**
 * What to do after `conflict.stale_revision`, given the value the person saw, the value they chose, and the value in
 * the file now (answer 1-A): send again when the field is as they saw it (another field changed), stop when the file
 * already has their value, and show a conflict when it changed to something else.
 */
export function afterStale(
	seen: FieldValue,
	chosen: FieldValue,
	now: FieldValue,
): "resend" | "done" | "conflict" {
	if (sameValue(now, seen)) return "resend";
	if (sameValue(now, chosen)) return "done";
	return "conflict";
}

/**
 * How an edit's first send starts (ADR 0020), from the issue as the server last gave it (its reads and the page's own
 * answered writes, never a pending value laid over them): with that revision when the field there is what the person
 * saw; a check against a fresh read (`afterStale`) when it isn't, so a change the person never saw is never written
 * over; and nothing at all without a revision, since an edit is never sent unconditionally.
 */
export function firstSend(
	server: IssueSummary | null,
	field: EditField,
	seen: FieldValue,
):
	| { readonly kind: "send"; readonly revision: string }
	| { readonly kind: "recheck" | "no_revision" } {
	if (server === null || server.revision === null) return { kind: "no_revision" };
	if (!sameValue(fieldValue(server, field), seen)) return { kind: "recheck" };
	return { kind: "send", revision: server.revision };
}

/** A refused edit, as the page says it beside the field. */
export interface EditRefusal {
	/** Why an edit didn't land; or `reopened`, a move that landed and reopened the issue (ADR 0026), with what it did. */
	readonly kind: "refused" | "claimed" | "failed" | "reopened";
	readonly message: string;
	/** Each reason a gate gave (`workflow.transition_refused`), or each consequence of a reopen, for a list under the message. */
	readonly reasons: readonly string[];
}

/** What a move that reopened `issue` (its ID) did (ADR 0026, Reopening): its review, then each consequence. */
export function reopenNotice(
	reopen: NonNullable<IssueEdit["reopen"]>,
	issue: string,
	target: string | null = null,
): EditRefusal {
	return {
		kind: "reopened",
		message: `Reopened ${issue}${target === null ? "" : `, moving it to ${target}`}${reopen.review === null ? "" : `: ${reopen.review} records it`}.`,
		reasons: reopen.consequences,
	};
}

/** The words for a refused edit of `issue` (its ID). */
export function editRefusal(error: ShipfrError, issue: string): EditRefusal {
	if (error.code === "workflow.transition_refused") {
		const reasons = Array.isArray(error.details?.reasons)
			? (error.details.reasons as readonly { readonly message?: unknown }[])
					.map((reason) => reason.message)
					.filter((message): message is string => typeof message === "string")
					// The message already says a single reason: list only the ones it doesn't.
					.filter((message) => !error.message.includes(message.replace(/\.$/, "")))
			: [];
		return { kind: "refused", message: error.message, reasons };
	}
	if (error.code === "conflict.claim_held") {
		const actor = typeof error.details?.actor === "string" ? error.details.actor : "someone";
		const via = typeof error.details?.via === "string" ? ` (${error.details.via})` : "";
		return {
			kind: "claimed",
			message: `${actor}${via} holds ${issue}'s claim, so only they can change its status.`,
			reasons: [],
		};
	}
	return { kind: "failed", message: unreachableText(error) ?? error.message, reasons: [] };
}

/**
 * A write the service never got, in words (SHIP-289.7): the client's own sentence names the service's address, which
 * is the page's own and empty here. Null for every other error.
 */
export function unreachableText(error: ShipfrError): string | null {
	if (error.code !== "service.unavailable" || error.details?.sent !== false) return null;
	return "ShipFR can't be reached, so nothing was sent.";
}

/**
 * A new idempotency key for one intended change (ADR 0020): `web-` and a version 4 UUID. Made from
 * `crypto.getRandomValues`, because `crypto.randomUUID` exists only in a secure context, and the board opened at a
 * network address (`http://192.168.1.20:<port>`) is not one (ADR 0023).
 */
export function newKey(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(16));
	bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
	bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
	const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
	return `web-${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * What a picker suggests: the values the project's issues use and, for the assignee and the delegate, the agent
 * profiles' names; once each, sorted, without those already chosen.
 */
export function suggestions(
	issues: readonly IssueSummary[],
	field: "assignee" | "delegate" | "labels",
	agents: readonly string[],
	chosen: readonly string[],
): readonly string[] {
	const found = new Set<string>(field === "labels" ? [] : agents);
	for (const issue of issues) {
		if (field === "assignee" && issue.assignee !== null) found.add(issue.assignee);
		if (field === "delegate" && issue.delegate !== null) found.add(issue.delegate);
		if (field === "labels") for (const label of issue.labels) found.add(label);
	}
	for (const value of chosen) found.delete(value);
	return [...found].sort((a, b) => a.localeCompare(b));
}
