import type { BulkItemInput, IssueBulkEdit, IssueListItem, ShipfrError } from "@shipfr/contracts";
import { editRefusal } from "./edits.ts";
import { issueRef } from "./issues.ts";

/**
 * The issues picked in a project's list or board for a bulk edit (ADR 0031, SHIP-337.10), by the list's refs
 * (`issueRef`). `X` toggles a row and sets the anchor; Shift-click and Shift with an arrow select from the anchor to a
 * row, over what was picked when the anchor was set (`base`), so the range grows and shrinks as the person moves;
 * Mod+A picks every visible row; Esc clears. Pure, so its rules are tested without a page.
 */
export interface Selection {
	readonly picked: ReadonlySet<string>;
	/** Where a range starts: the row last toggled, or the first of a range; null when none is. */
	readonly anchor: string | null;
	/** What was picked when the anchor was set: a range is laid over it. */
	readonly base: ReadonlySet<string>;
}

export const NO_SELECTION: Selection = { picked: new Set(), anchor: null, base: new Set() };

/** Picks the row, or unpicks it when it is picked; either way it is the anchor of the next range. */
export function toggle(selection: Selection, key: string): Selection {
	const picked = new Set(selection.picked);
	if (picked.has(key)) picked.delete(key);
	else picked.add(key);
	return { picked, anchor: key, base: withoutKey(picked, key) };
}

function withoutKey(set: ReadonlySet<string>, key: string): ReadonlySet<string> {
	const rest = new Set(set);
	rest.delete(key);
	return rest;
}

/**
 * Picks every row from the anchor to `key`, in `order` (the rows as shown), over the base: a later range from the
 * same anchor replaces this one. With no anchor in view, `from` is the anchor (the row the keyboard was on), else `key`.
 */
export function selectRange(
	selection: Selection,
	order: readonly string[],
	key: string,
	from: string | null = null,
): Selection {
	const to = order.indexOf(key);
	if (to < 0) return selection;
	const anchored = selection.anchor !== null && order.includes(selection.anchor);
	const anchor = anchored
		? (selection.anchor as string)
		: from !== null && order.includes(from)
			? from
			: key;
	const base = anchored ? selection.base : selection.picked;
	const at = order.indexOf(anchor);
	const [low, high] = at <= to ? [at, to] : [to, at];
	const picked = new Set(base);
	for (const each of order.slice(low, high + 1)) picked.add(each);
	return { picked, anchor, base };
}

/** Every row in view. */
export function selectAll(order: readonly string[]): Selection {
	return { picked: new Set(order), anchor: null, base: new Set(order) };
}

/**
 * Only the rows still in view: a filter, a view, a delete or a row that moved out of the filter leaves the selection,
 * so a bulk edit never reaches an issue the person can't see. The same selection when nothing left.
 */
export function pruneSelection(selection: Selection, order: readonly string[]): Selection {
	const shown = new Set(order);
	const gone = [...selection.picked, ...selection.base].some((key) => !shown.has(key));
	const anchorGone = selection.anchor !== null && !shown.has(selection.anchor);
	if (!gone && !anchorGone) return selection;
	return {
		picked: new Set([...selection.picked].filter((key) => shown.has(key))),
		anchor: anchorGone ? null : selection.anchor,
		base: new Set([...selection.base].filter((key) => shown.has(key))),
	};
}

/** The picked refs in the order shown. */
export function pickedInOrder(selection: Selection, order: readonly string[]): readonly string[] {
	return order.filter((key) => selection.picked.has(key));
}

/** A row the bulk edit leaves out, and why: ShipFR doesn't write its file. */
interface Skipped {
	readonly ref: string;
	readonly label: string;
	readonly message: string;
}

/** What one bulk edit sends: an item per row ShipFR would write, by its list ref, and the rows it leaves out. */
export interface BulkScope {
	readonly items: readonly BulkItemInput[];
	/** Each item's list ref, in the items' order. */
	readonly refs: readonly string[];
	/** Each item's ID (or UID), as the notice names it. */
	readonly labels: readonly string[];
	readonly skipped: readonly Skipped[];
}

type ScopedRow = Pick<
	IssueListItem,
	"id" | "uid" | "file" | "revision" | "valid" | "state" | "title"
>;

/** An issue as a notice names it: its ID, else its UID, else its file. */
function rowLabel(row: Pick<IssueListItem, "id" | "uid" | "file">): string {
	return row.id ?? row.uid ?? row.file;
}

/**
 * The bulk edit's items for the picked rows, in the order given (ADR 0031): each by its ID (or UID), in its project
 * (`projectUid`), with the revision the view holds, so an issue that changed since the page read it fails alone with
 * `conflict.stale_revision`. A row ShipFR won't write (invalid, read-only, unreadable, with neither ID nor UID) is
 * left out and said so.
 */
export function bulkScope(rows: readonly ScopedRow[], projectUid: string): BulkScope {
	const items: BulkItemInput[] = [];
	const refs: string[] = [];
	const labels: string[] = [];
	const skipped: Skipped[] = [];
	for (const row of rows) {
		const ref = row.id ?? row.uid;
		const label = rowLabel(row);
		if (ref === null || !row.valid || row.state !== "ok" || row.revision === null) {
			skipped.push({
				ref: issueRef(row),
				label,
				message:
					row.state === "read_only"
						? `${label} is read-only, so ShipFR doesn't change it.`
						: `${label} has problems ShipFR must not write over, so it wasn't changed.`,
			});
			continue;
		}
		items.push({ ref, project: projectUid, expected_revision: row.revision });
		refs.push(issueRef(row));
		labels.push(label);
	}
	return { items, refs, labels, skipped };
}

/** One item the bulk edit didn't change, with why. */
interface BulkFailure {
	/** Its list ref, for Retry failed. */
	readonly ref: string;
	readonly label: string;
	readonly code: string;
	readonly message: string;
	/** Each reason a gate gave that the message doesn't say. */
	readonly reasons: readonly string[];
}

/** What a bulk edit did, in the notice's words. */
export interface BulkReport {
	/** How many issues were asked for, those left out included. */
	readonly total: number;
	readonly changed: number;
	readonly unchanged: number;
	/** The items refused, those never reached and the rows left out, in the order shown. */
	readonly failures: readonly BulkFailure[];
	/** Of `failures`, the refs Retry failed sends again: all but the rows ShipFR doesn't write. */
	readonly retry: readonly string[];
}

/** The words for an item's failure: a stale revision says what to do, a gate its reasons, the rest its message. */
function failureOf(
	ref: string,
	label: string,
	error: { readonly code: string; readonly message: string; readonly details?: unknown },
): BulkFailure {
	if (error.code === "conflict.stale_revision") {
		return {
			ref,
			label,
			code: error.code,
			message: `${label} changed since this page read it.`,
			reasons: [],
		};
	}
	const refusal = editRefusal(error as ShipfrError, label);
	return { ref, label, code: error.code, message: refusal.message, reasons: refusal.reasons };
}

/** The report of a bulk edit's answer, for the items `scope` sent. */
export function bulkReport(result: IssueBulkEdit, scope: BulkScope): BulkReport {
	const failures: BulkFailure[] = [];
	result.items.forEach((item, index) => {
		const ref = scope.refs[index] ?? item.ref;
		const label = scope.labels[index] ?? item.ref;
		if (item.result === "failed" && item.error !== null) {
			failures.push(failureOf(ref, label, item.error));
		} else if (item.result === "not_reached") {
			failures.push({
				ref,
				label,
				code: "not_reached",
				message: `${label} wasn't tried: the bulk edit stopped before it.`,
				reasons: [],
			});
		}
	});
	return {
		total: scope.items.length + scope.skipped.length,
		changed: result.counts.changed,
		unchanged: result.counts.unchanged,
		failures: [
			...failures,
			...scope.skipped.map((each) => ({
				ref: each.ref,
				label: each.label,
				code: "skipped",
				message: each.message,
				reasons: [],
			})),
		],
		retry: failures.map((each) => each.ref),
	};
}

/** The report of a bulk edit that failed as a whole (the service refused the call, or couldn't be reached). */
export function bulkCallFailed(scope: BulkScope, error: ShipfrError): BulkReport {
	const refusal = editRefusal(error, "the issues");
	return {
		total: scope.items.length + scope.skipped.length,
		changed: 0,
		unchanged: 0,
		failures: [
			...scope.refs.map((ref, index) => ({
				ref,
				label: scope.labels[index] ?? ref,
				code: error.code,
				message: refusal.message,
				reasons: refusal.reasons,
			})),
			...scope.skipped.map((each) => ({
				ref: each.ref,
				label: each.label,
				code: "skipped",
				message: each.message,
				reasons: [],
			})),
		],
		retry: scope.refs,
	};
}

/** A count of issues: `1 issue`, `4 issues`. */
function issuesText(count: number): string {
	return `${count} ${count === 1 ? "issue" : "issues"}`;
}

/**
 * The notice's headline: `Changed 4 issues.`, `Changed 3 of 4 issues. 1 failed.`, with those that already had the
 * change said apart, so a count never claims a write that didn't happen.
 */
export function reportText(report: BulkReport): string {
	const failed = report.failures.length;
	const parts = [
		failed === 0 && report.unchanged === 0
			? `Changed ${issuesText(report.changed)}.`
			: `Changed ${report.changed} of ${issuesText(report.total)}.`,
	];
	if (report.unchanged > 0) {
		parts.push(`${report.unchanged} already had it.`);
	}
	if (failed > 0) parts.push(`${failed} failed.`);
	return parts.join(" ");
}
