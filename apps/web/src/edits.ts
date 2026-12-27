import {
	BLOCKED_TYPE_LABEL,
	type BlockedType,
	type EditIssueInput,
	type Estimate,
	type IssueDetail,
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
 * The fields the browser edits in place (ADR 0020); `parent`, `milestone`, `epic`, `cycle` and `release` are the
 * issue's `parent_uid`, `milestone_uid` (ADR 0017), `epic_uid`, `cycle_uid` and `release_uid` (ADR 0031), and `blocked`
 * is its block as one value (ADR 0012).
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
	| "release"
	| "type"
	| "parent"
	| "milestone"
	| "due"
	| "estimate"
	| "blocked";

/** Why an issue is blocked and what unblocks it (ADR 0012): a part is null when the file has none, or none ShipFR can read. */
export interface Block {
	readonly type: BlockedType | null;
	readonly reason: string | null;
	/** Who acts next. */
	readonly owner: string | null;
	/** What unblocks it. */
	readonly next: string | null;
}

/**
 * A field's value as the page holds it: a title or status, a priority, assignee or delegate (null for none), the
 * labels, an estimate, or a block (null while it isn't blocked).
 */
export type FieldValue = string | null | readonly string[] | Estimate | Block;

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
	type: "Type",
	parent: "Parent",
	milestone: "Milestone",
	due: "Due date",
	estimate: "Estimate",
	blocked: "Block",
};

/** An issue as the page has it: a list's row, or the full read, which has every field. */
type AnyIssue = IssueSummary & Partial<Pick<IssueDetail, DetailKey>>;
type DetailKey = "type" | "parent_uid" | "milestone_uid" | "due" | "estimate";

/** The fields a list's row doesn't have. */
const NOT_IN_A_ROW: readonly EditField[] = ["due", "estimate"];

/** Whether the issue, as it was read, says what `field` is: a list's row says nothing of a due date or an estimate. */
function tells(issue: IssueSummary, field: EditField): boolean {
	return !NOT_IN_A_ROW.includes(field) || field in issue;
}

/** Whether the issue, as it was read, has `value` in `field`. */
export function holdsValue(issue: IssueSummary, field: EditField, value: FieldValue): boolean {
	return tells(issue, field) && sameValue(fieldValue(issue, field), value);
}

export function fieldValue(issue: AnyIssue, field: EditField): FieldValue {
	switch (field) {
		case "type":
		case "due":
		case "estimate":
			return issue[field] ?? null;
		case "parent":
			return issue.parent_uid ?? null;
		case "milestone":
			return issue.milestone_uid ?? null;
		case "blocked":
			return blockOf(issue);
	}
	// An issue in no epic has no `epic_uid` key at all (ADR 0031).
	if (field === "epic") return epicUidOf(issue);
	if (field === "cycle") return cycleUidOf(issue);
	if (field === "release") return releaseUidOf(issue);
	return issue[field];
}

/** Why the issue is blocked; null while it isn't, whatever its file still has from an earlier block. */
export function blockOf(issue: IssueSummary): Block | null {
	if (!issue.blocked) return null;
	return {
		type: issue.blocked_type,
		reason: issue.blocked_reason,
		owner: issue.blocked_owner,
		next: issue.blocked_next_action,
	};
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

/**
 * The issue as it reads with `field` set to `value`: what the page shows while the write is on its way. A list's row
 * stays without a field it doesn't have.
 */
export function withField<T extends IssueSummary>(
	issue: T,
	field: EditField,
	value: FieldValue,
): T {
	if (!tells(issue, field)) return issue;
	if (field === "parent") return { ...issue, parent_uid: value };
	if (field === "milestone") return { ...issue, milestone_uid: value };
	if (field === "blocked") {
		const block = value as Block | null;
		return {
			...issue,
			blocked: block !== null,
			blocked_type: block?.type ?? null,
			blocked_reason: block?.reason ?? null,
			blocked_owner: block?.owner ?? null,
			blocked_next_action: block?.next ?? null,
		};
	}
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
	if (isRecord(a) && isRecord(b)) {
		const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
		return [...keys].every((key) => Reflect.get(a, key) === Reflect.get(b, key));
	}
	return a === b;
}

const isRecord = (value: FieldValue): value is Estimate | Block =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const BLOCK_KEYS = {
	type: "blocked_type",
	reason: "blocked_reason",
	owner: "blocked_owner",
	next: "blocked_next_action",
} as const satisfies Readonly<Record<keyof Block, keyof EditIssueInput>>;

/**
 * The edit's own key, as `editIssue` takes it: labels as the whole new list (ADR 0020), a parent, a milestone, an epic,
 * a cycle and a release by their UID or null (ADR 0017, ADR 0031). A new block is sent whole; of one that changed, only
 * the parts that differ from what the person `saw`, so a part of the file the page can't read stays as it is.
 */
export function editInput(
	field: EditField,
	value: FieldValue,
	saw: FieldValue = null,
): Partial<EditIssueInput> {
	if (field === "blocked") {
		if (value === null) return { blocked: false };
		const now = value as Block;
		const before = saw as Block | null;
		const parts = (Object.keys(BLOCK_KEYS) as (keyof Block)[]).filter(
			(part) => before === null || now[part] !== before[part],
		);
		return {
			blocked: true,
			...Object.fromEntries(parts.map((part) => [BLOCK_KEYS[part], now[part]])),
		};
	}
	return { [field]: value } as Partial<EditIssueInput>;
}

/** An estimate in words, as the CLI prints it. */
export function estimateText({ value, unit }: Estimate): string {
	return `${value} ${unit}`;
}

/** A block in words, on one line. */
function blockText({ type, reason, owner, next }: Block): string {
	const why = type === null ? "Type unspecified" : BLOCKED_TYPE_LABEL[type];
	return [
		reason === null ? why : `${why}: ${reason.replace(/\.$/, "")}`,
		...(next === null ? [] : [`Next action: ${next.replace(/\.$/, "")}`]),
		...(owner === null ? [] : [`Next by: ${owner}`]),
	].join(". ");
}

/** What each field says when it has no value. */
const NONE_TEXT: Readonly<Record<EditField, string>> = {
	title: "None",
	status: "None",
	priority: "No priority",
	assignee: "Unassigned",
	delegate: "No delegate",
	labels: "No labels",
	epic: "No epic",
	cycle: "No cycle",
	release: "No release",
	type: "No type",
	parent: "No parent",
	milestone: "No milestone",
	due: "No due date",
	estimate: "No estimate",
	blocked: "Not blocked",
};

/** A value in words, for the conflict view; `name` says what a record's UID stands for, when it is known. */
export function valueText(
	field: EditField,
	value: FieldValue,
	states: readonly WorkflowState[],
	name: (uid: string) => string | null = () => null,
): string {
	if (Array.isArray(value)) return value.length === 0 ? NONE_TEXT.labels : value.join(", ");
	if (value === null) return NONE_TEXT[field];
	if (field === "estimate") return estimateText(value as Estimate);
	if (field === "blocked") return blockText(value as Block);
	const text = value as string;
	if (field === "status") return statusLabel(text, states);
	if (field === "priority") return PRIORITY_LABEL[text as Priority] ?? text;
	return name(text) ?? text;
}

/** A type as the file will hold it: core takes one in any case and writes it in lowercase (ADR 0017). */
export function typeSlug(typed: string): string {
	return typed.trim().toLowerCase();
}

/** The types ADR 0017 names; the format has no list of them, and any other can be typed. */
const USUAL_TYPES = ["feature", "bug", "chore", "docs"] as const;

/** The types the picker offers: those the project's issues have, the most used first, then the usual ones. */
export function typeChoices(
	issues: readonly { readonly type?: string | null }[],
): readonly string[] {
	const uses = new Map<string, number>();
	for (const { type } of issues) if (type != null) uses.set(type, (uses.get(type) ?? 0) + 1);
	const used = [...uses]
		.sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
		.map(([type]) => type);
	return [...used, ...USUAL_TYPES.filter((type) => !uses.has(type))];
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
	// A list's row doesn't say, and "none" would write over a value the person never saw.
	if (!tells(server, field)) return { kind: "recheck" };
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

/** The words for a refused edit of `field` of `issue` (its ID). */
export function editRefusal(
	error: ShipfrError,
	issue: string,
	field: EditField = "status",
): EditRefusal {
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
			message: `${actor}${via} holds ${issue}'s claim, so only they can ${field === "blocked" ? "block or unblock it" : "change its status"}.`,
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
