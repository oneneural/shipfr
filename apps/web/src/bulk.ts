import { answerLost } from "@shipfr/client";
import type { BulkChange, IssueBulkEdit, IssueList, Outcome } from "@shipfr/contracts";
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
	bulkReport,
	bulkScope,
	reportText,
} from "./selection.ts";

/**
 * A bulk edit from the web (ADR 0031, SHIP-337.10): the picked issues of a project's list or board changed at once
 * with one `bulkEditIssues`, each item with the revision the view holds, so one that changed since the page read it
 * fails alone. The last one's notice is kept here, by project, for the list to show under its header: what changed,
 * each failure with its reason, and Retry failed.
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

let current: BulkRun | null = null;
const listeners = new Set<() => void>();

function set(next: BulkRun | null): void {
	current = next;
	for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

/** The project's last bulk edit while its notice is up; null for another project's or none. */
export function useBulkRun(projectUid: string): BulkRun | null {
	const run = useSyncExternalStore(subscribe, () => current);
	return run?.projectUid === projectUid ? run : null;
}

/** Takes the notice down. */
export function dismissBulk(): void {
	if (current !== null && !current.pending) set(null);
}

/** Sends the input, and once more with the same key when the answer was lost: each item applies at most once. */
async function send(
	input: Parameters<typeof service.bulkEditIssues>[0],
): Promise<Outcome<IssueBulkEdit>> {
	const outcome = await service.bulkEditIssues(input);
	return answerLost(outcome) ? service.bulkEditIssues(input) : outcome;
}

/**
 * Changes the issues `refs` names (the list's refs, in the order shown) in `projectUid` with `change`, at once. The
 * revisions are the list's as the page holds it; `fresh` reads the list again first (Retry failed). A ref the list no
 * longer has, and a row ShipFR won't write, are reported, never sent. Changed rows take the answer's values, then the
 * project is read again. The status bar shows the save; the notice the result.
 */
export async function runBulk(
	queryClient: QueryClient,
	projectUid: string,
	refs: readonly string[],
	change: BulkChange,
	what: string,
	fresh = false,
): Promise<void> {
	if (refs.length === 0 || current?.pending === true) return;
	set({ projectUid, change, what, pending: true, report: null });
	const listKey = issuesQuery(projectUid).queryKey;
	const list = fresh
		? await queryClient
				.fetchQuery({ ...issuesQuery(projectUid), staleTime: 0 })
				.catch(() => undefined)
		: queryClient.getQueryData<IssueList>(listKey);
	const rows = list?.issues ?? [];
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
		set({
			projectUid,
			change,
			what,
			pending: false,
			report: {
				total: refs.length,
				changed: 0,
				unchanged: 0,
				failures: scoped.skipped.map((each) => ({
					...each,
					code: "skipped",
					reasons: [],
				})),
				retry: [],
			},
		});
		return;
	}
	const save = beginProjectSave();
	const outcome = await send({
		scope: { cwd: NO_FOLDER, project: projectUid },
		items: scoped.items,
		change,
		idempotency_key: newKey(),
	});
	if (!outcome.ok) {
		const report = bulkCallFailed(scoped, outcome.error);
		save.failed(report.failures[0]?.message ?? outcome.error.message, answerLost(outcome));
		set({ projectUid, change, what, pending: false, report });
		void queryClient.invalidateQueries({ queryKey: ["project", projectUid] });
		return;
	}
	const report = bulkReport(outcome.value, scoped);
	// The changed rows show their new values and revisions at once; the read after brings the rest (an epic, a cycle).
	const changed = new Map(
		outcome.value.items.flatMap((item) =>
			item.result === "changed" && item.issue?.uid != null ? [[item.issue.uid, item.issue]] : [],
		),
	);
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
	void queryClient.invalidateQueries({ queryKey: ["project", projectUid] });
	if (report.failures.length === 0) save.saved();
	else save.failed(reportText(report));
	set({ projectUid, change, what, pending: false, report });
}

/** Sends the last bulk edit's failed items again, read afresh, so each goes with the revision its file has now. */
export function retryFailed(queryClient: QueryClient): void {
	const run = current;
	if (run === null || run.pending || run.report === null || run.report.retry.length === 0) return;
	void runBulk(queryClient, run.projectUid, run.report.retry, run.change, run.what, true);
}
