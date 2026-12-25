import { answerLost } from "@shipfr/client";
import type { BulkChange, IssueBulkEdit, IssueList, IssueStatus, Outcome } from "@shipfr/contracts";
import type { QueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { issuesQuery, NO_FOLDER, service } from "./api.ts";
import { newKey } from "./edits.ts";
import { findIssue } from "./issues.ts";
import { beginProjectSave } from "./saves.ts";
import {
	type BulkReport,
	type BulkScope,
	bulkCallFailed,
	bulkCalls,
	bulkReport,
	bulkScope,
	bulkUnread,
	joinReports,
	joinScopes,
	leftOutReport,
	reportFailed,
	reportText,
} from "./selection.ts";
import { viewStates } from "./statuses.ts";
import { beginMove, type MoveStep, moveKey, reopens } from "./undo.ts";

/**
 * A bulk edit from the web (ADR 0031, SHIP-337.10): the picked issues of a project's list or board changed at once
 * with `bulkEditIssues`, each item with the revision the view holds, so one that changed since the page read it fails
 * alone; more than the service takes in one call (BULK_MAX_ITEMS) go in several, in order. Each project's last one is
 * kept here for the list to show under its header: what changed, each failure with its reason, and Retry failed. One
 * runs at a time in a project; another project's doesn't wait for it.
 */
export interface BulkRun {
	readonly projectUid: string;
	readonly change: BulkChange;
	/** The change in words, as the palette's choice said it: `Change status to Done`. */
	readonly what: string;
	/** On its way; the report is null until the service answers. */
	readonly pending: boolean;
	readonly report: BulkReport | null;
}

const runs = new Map<string, BulkRun>();
const listeners = new Set<() => void>();

function set(projectUid: string, next: BulkRun | null): void {
	if (next === null) runs.delete(projectUid);
	else runs.set(projectUid, next);
	for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

/** The project's last bulk edit while its notice is up; null when there is none. */
export function bulkRunOf(projectUid: string | null): BulkRun | null {
	return projectUid === null ? null : (runs.get(projectUid) ?? null);
}

/** `bulkRunOf`, for a component: it renders again when the run changes. */
export function useBulkRun(projectUid: string | null): BulkRun | null {
	return useSyncExternalStore(subscribe, () => bulkRunOf(projectUid));
}

/** Takes the project's notice down; never while its edit is on its way. */
export function dismissBulk(projectUid: string): void {
	if (runs.get(projectUid)?.pending === false) set(projectUid, null);
}

/** Sends the input, and once more with the same key when the answer was lost: each item applies at most once. */
async function send(
	input: Parameters<typeof service.bulkEditIssues>[0],
): Promise<Outcome<IssueBulkEdit>> {
	const outcome = await service.bulkEditIssues(input);
	return answerLost(outcome) ? service.bulkEditIssues(input) : outcome;
}

/** The project's issues read again, or why they couldn't be. */
async function readAgain(
	queryClient: QueryClient,
	projectUid: string,
): Promise<{ readonly list: IssueList } | { readonly error: { readonly message: string } }> {
	try {
		return { list: await queryClient.fetchQuery({ ...issuesQuery(projectUid), staleTime: 0 }) };
	} catch (error) {
		const message =
			typeof error === "object" && error !== null && "message" in error
				? String(error.message)
				: "The service didn't answer.";
		return { error: { message } };
	}
}

/**
 * Changes the issues `refs` names (the list's refs, in the order shown) in `projectUid` with `change`, at once. The
 * revisions are the list's as the page holds it; `fresh` reads the list again first (Retry failed), and if that read
 * fails sends nothing and keeps every issue to retry. A ref the list no longer has, and a row ShipFR won't write, are
 * reported, never sent. Each call has its own key; a call refused as a whole stops the rest, which its refusal
 * covers. Changed rows take the answer's values, then the project is read again. The status bar shows the save; the
 * notice the result. While one runs in the project, another is refused there (the palette hides its commands).
 */
export async function runBulk(
	queryClient: QueryClient,
	projectUid: string,
	refs: readonly string[],
	change: BulkChange,
	what: string,
	fresh = false,
): Promise<void> {
	if (refs.length === 0 || runs.get(projectUid)?.pending === true) return;
	set(projectUid, { projectUid, change, what, pending: true, report: null });
	const done = (report: BulkReport): void =>
		set(projectUid, { projectUid, change, what, pending: false, report });
	const listKey = issuesQuery(projectUid).queryKey;
	let rows: IssueList["issues"];
	if (fresh) {
		const read = await readAgain(queryClient, projectUid);
		if ("error" in read) {
			beginProjectSave().failed(read.error.message);
			done(bulkUnread(refs, read.error));
			return;
		}
		rows = read.list.issues;
	} else {
		rows = queryClient.getQueryData<IssueList>(listKey)?.issues ?? [];
	}
	const found = refs.map((ref) => ({ ref, row: findIssue(rows, ref) }));
	const scope = bulkScope(
		found.flatMap(({ row }) => (row === undefined ? [] : [row])),
		projectUid,
	);
	const gone: BulkScope["skipped"] = found
		.filter(({ row }) => row === undefined)
		.map(({ ref }) => ({
			ref,
			label: ref,
			message: `${ref} isn't in this project's list any more, so it wasn't changed.`,
		}));
	const scoped: BulkScope = { ...scope, skipped: [...scope.skipped, ...gone] };
	if (scoped.items.length === 0) {
		done(leftOutReport(scoped));
		return;
	}
	const save = beginProjectSave();
	// A bulk status change is one move, which the list or board can undo (`undo.ts`).
	const tracked = change.status === undefined ? null : beginMove(projectUid);
	const moved: MoveStep[] = [];
	const states = viewStates(queryClient.getQueryData<IssueList>(listKey)?.states);
	const calls = bulkCalls(scoped);
	const reports: BulkReport[] = [];
	let lost = false;
	for (const [index, call] of calls.entries()) {
		const outcome = await send({
			scope: { cwd: NO_FOLDER, project: projectUid },
			items: call.items,
			change,
			idempotency_key: newKey(),
		});
		if (!outcome.ok) {
			// The rest would meet the same refusal (the change, the limit, the service down): it covers them, said once.
			reports.push(bulkCallFailed(joinScopes(calls.slice(index)), outcome.error));
			lost = answerLost(outcome);
			break;
		}
		reports.push(bulkReport(outcome.value, call));
		if (change.status !== undefined) {
			moved.push(...movedSteps(outcome.value, rows, change.status, states));
		}
		patchRows(queryClient, listKey, outcome.value);
	}
	tracked?.landed(moved);
	const report = joinReports(reports);
	void queryClient.invalidateQueries({ queryKey: ["project", projectUid] });
	if (!reportFailed(report)) save.saved();
	else save.failed(reportText(report), lost);
	done(report);
}

/** The status moves a bulk edit made, from the rows as the page held them: what an undo takes back. */
function movedSteps(
	result: IssueBulkEdit,
	rows: IssueList["issues"],
	status: IssueStatus,
	states: IssueList["states"] & object,
): MoveStep[] {
	const byUid = new Map(rows.map((row) => [row.uid, row]));
	return result.items.flatMap((item) => {
		const now = item.issue;
		const row = now?.uid == null ? undefined : byUid.get(now.uid);
		if (item.result !== "changed" || now === null || row === undefined) return [];
		const rank = now.rank ?? null;
		return [
			{
				issue: moveKey(row),
				uid: row.uid,
				label: row.id ?? item.ref,
				from: { status: row.status, rank },
				to: { status, rank },
				order: null,
				// The bulk's answer doesn't name a reopen's review: the move says whether there was one.
				reopened: reopens(states, row.status, status) ? { review: null } : null,
			},
		];
	});
}

/** The changed rows show their new values and revisions at once; the read after brings the rest (an epic, a cycle). */
function patchRows(
	queryClient: QueryClient,
	listKey: ReturnType<typeof issuesQuery>["queryKey"],
	result: IssueBulkEdit,
): void {
	const changed = new Map(
		result.items.flatMap((item) =>
			item.result === "changed" && item.issue?.uid != null ? [[item.issue.uid, item.issue]] : [],
		),
	);
	if (changed.size === 0) return;
	queryClient.setQueryData<IssueList>(listKey, (data) =>
		data === undefined
			? data
			: {
					...data,
					issues: data.issues.map((row) => {
						const issue = row.uid === null ? undefined : changed.get(row.uid);
						return issue === undefined ? row : { ...row, ...issue };
					}),
				},
	);
}

/** Sends the project's last bulk edit's failed items again, read afresh, so each goes with the revision it has now. */
export function retryFailed(queryClient: QueryClient, projectUid: string): void {
	const run = runs.get(projectUid);
	if (run === undefined || run.pending || run.report === null || run.report.retry.length === 0)
		return;
	void runBulk(queryClient, projectUid, run.report.retry, run.change, run.what, true);
}
