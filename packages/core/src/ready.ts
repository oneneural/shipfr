import {
	type Diagnostic,
	type IssueDetail,
	type Outcome,
	PRIORITIES,
	type ProjectDetail,
	READY_PAGE_DEFAULT,
	READY_PAGE_MAX,
	type ReadyExclusion,
	type ReadyIssue,
	type ReadyIssuesInput,
	type ReadyList,
	stateLabel,
	type WorkflowState,
} from "@shipfr/contracts";
import { type LiveClaims, liveClaims } from "./claims.ts";
import {
	type LinkedSet,
	linkedProjectsOf,
	loadLinked,
	resolveCrossPrerequisite,
} from "./cross-projects.ts";
import { compareNumbers, isNumberPath, numbersOfId } from "./issue-ids.ts";
import type { IssueFile } from "./issue-view.ts";
import { loadProjectIssues, refOf } from "./issues.ts";
import { failure, success } from "./outcome.ts";
import type { ClaimReader, Clock, ContentReader, RegistryReader } from "./ports.ts";
import { type IssuesByUid, isFinished, issuesByUid, resolvePrerequisite } from "./prerequisites.ts";
import { isRank, numberKey } from "./rank.ts";
import { checkWorkflowValid, type ProjectWorkflow, statesOf } from "./workflow.ts";

/**
 * Where a ready issue sorts (ADR 0013, Order; ADR 0018): its priority's place (urgent 0 to low 3, none 4), its place in
 * the manual order (its rank, else its number key; null, last, for a number too long to have one), its readable ID's
 * numbers (`282` or `282.5`: dotted digits, no leading zeros, ADR 0017) and its UID.
 */
type SortKey = readonly [priority: number, place: string | null, number: string, uid: string];

/**
 * A project's ready work (ADR 0013, SHIP-273.3): every issue that is valid, in an `unstarted` state, not blocked,
 * waiting on no open prerequisite, with no open sub-issue (SHIP-286) and held by no live claim, in order, one page
 * after the cursor's key. The other issues are counted under their first reason. Reads only: the issue files, and the
 * live claims in one read that never creates or migrates the runtime store.
 */
export async function readyIssues(
	content: ContentReader,
	claims: { readonly reader: ClaimReader; readonly clock: Clock },
	project: ProjectDetail,
	ask: Omit<ReadyIssuesInput, "scope">,
	/** Where other projects are, for cross-project prerequisites (ADR 0013); read only when an entry names one. */
	registry?: RegistryReader,
): Promise<Outcome<ReadyList>> {
	const limit = ask.limit ?? READY_PAGE_DEFAULT;
	if (!(Number.isSafeInteger(limit) && limit >= 1 && limit <= READY_PAGE_MAX)) {
		return failure(
			"invalid_input",
			`The limit must be a whole number from 1 to ${READY_PAGE_MAX}.`,
			{ details: { field: "limit", value: ask.limit } },
		);
	}
	let after: SortKey | null = null;
	if (ask.cursor !== undefined) {
		after = typeof ask.cursor === "string" ? decodeCursor(ask.cursor, project.uid) : null;
		if (after === null) {
			return failure("invalid_input", "The cursor isn't one this project's ready work gave.", {
				hint: "Leave out the cursor to start the ready work again.",
				details: { field: "cursor" },
			});
		}
	}

	const work = await readyWork(content, claims, project, registry);
	if (!work.ok) return work;
	const { excluded, states } = work.value;
	// An archived project offers no work (ADR 0013): no rows, and a warning that says why.
	if (project.archived_at !== null) {
		return success(
			{ project: refOf(project), issues: [], ready: 0, excluded, next_cursor: null, states },
			[...work.warnings, archivedWarning(project)],
		);
	}
	const { ready } = work.value;
	const rest = after === null ? ready : ready.filter(({ key }) => compareKeys(key, after) > 0);
	const page = rest.slice(0, limit);
	const last = page.at(-1);
	return success(
		{
			project: refOf(project),
			issues: page.map(({ row }) => row),
			ready: ready.length,
			excluded,
			next_cursor:
				rest.length > page.length && last !== undefined
					? encodeCursor(project.uid, last.key)
					: null,
			states,
		},
		work.warnings,
	);
}

/** One ready issue as core keeps it: where it sorts, its row, and its file's name in `.shipfr/issues/`. */
export interface ReadyEntry {
	readonly key: SortKey;
	readonly row: ReadyIssue;
	/** The agent profile the issue is delegated to (ADR 0029), for `issue next`'s skip; null when none. */
	readonly delegate: string | null;
	readonly name: string;
	/** Relative to the project root. */
	readonly file: string;
}

/** A project's whole ready work, in order, with what was left out, and the warnings of reading its claims. */
export interface ReadyWork {
	readonly ready: readonly ReadyEntry[];
	readonly excluded: Readonly<Record<ReadyExclusion, number>>;
	readonly states: readonly WorkflowState[];
}

/**
 * Every ready issue of a project in order, and the others counted under their first reason (ADR 0013): the one
 * judgement `readyIssues` pages and `nextIssue` takes the first of. Reads the issue files and the live claims once,
 * never creating or migrating the runtime store.
 */
export async function readyWork(
	content: ContentReader,
	claims: { readonly reader: ClaimReader; readonly clock: Clock },
	project: ProjectDetail,
	/** Where other projects are (ADR 0013): each project an entry names is read once; none is read without one. */
	registry?: RegistryReader,
): Promise<Outcome<ReadyWork>> {
	const loaded = await loadProjectIssues(content, project);
	if (!loaded.ok) return loaded;
	return judgeReady({ content, registry }, project, loaded.value, () =>
		liveClaims(claims.reader, claims.clock, project.uid),
	);
}

/** `readyWork` over issue files the caller has read, as `loadProjectIssues` gives them; the claims only when it needs them. */
export async function judgeReady(
	from: { readonly content: ContentReader; readonly registry: RegistryReader | undefined },
	project: ProjectDetail,
	{ files, workflow }: { readonly files: readonly IssueFile[]; readonly workflow: ProjectWorkflow },
	claims: () => Promise<LiveClaims>,
): Promise<Outcome<ReadyWork>> {
	// With no categories, nothing can be judged ready (ADR 0013).
	const valid = checkWorkflowValid(project, workflow);
	if (!valid.ok) return valid;
	const states = statesOf(workflow);
	const live = await claims();
	const issues = issuesByUid(files);
	const parents = withOpenSubIssues(files, states);
	const linked = await loadLinked(from, project, linkedProjectsOf(files));

	const excluded: Record<ReadyExclusion, number> = {
		invalid: 0,
		state: 0,
		blocked: 0,
		waiting: 0,
		sub_issues: 0,
		claimed: 0,
	};
	const ready: ReadyEntry[] = [];
	for (const { name, detail } of files) {
		const judged = judge(detail, states, issues, linked, parents, live.claims);
		if (judged.ok) {
			ready.push({
				key: judged.key,
				row: judged.row,
				name,
				file: detail.file,
				delegate: detail.delegate,
			});
		} else excluded[judged.reason] += 1;
	}
	ready.sort((a, b) => compareKeys(a.key, b.key));
	return success({ ready, excluded, states }, live.warnings.map(readyWarning));
}

type Judged =
	| { readonly ok: true; readonly key: SortKey; readonly row: ReadyIssue }
	| { readonly ok: false; readonly reason: ReadyExclusion };

/** The first reason an issue isn't ready, in the order of ADR 0013 (call 5), or its row and sort key. */
function judge(
	detail: IssueDetail,
	states: readonly WorkflowState[],
	issues: IssuesByUid,
	linked: LinkedSet,
	parents: ReadonlySet<string>,
	claims: ReadonlyMap<string, unknown>,
): Judged {
	const { uid, id, title, status, revision } = detail;
	if (
		!detail.valid ||
		uid === null ||
		id === null ||
		title === null ||
		status === null ||
		revision === null
	) {
		return { ok: false, reason: "invalid" };
	}
	const state = states.find((s) => s.slug === status);
	if (state?.category !== "unstarted") return { ok: false, reason: "state" };
	if (detail.blocked) return { ok: false, reason: "blocked" };
	if (
		detail.blocked_by.some((entry) => !resolvePrerequisite(entry, issues, states).done) ||
		(detail.cross_project_blocked_by ?? []).some(
			(entry) => !resolveCrossPrerequisite(entry, linked).done,
		)
	) {
		return { ok: false, reason: "waiting" };
	}
	if (parents.has(uid.toLowerCase())) return { ok: false, reason: "sub_issues" };
	if (claims.has(uid)) return { ok: false, reason: "claimed" };
	const priority =
		detail.priority === null ? PRIORITIES.length : PRIORITIES.indexOf(detail.priority);
	return {
		ok: true,
		key: [priority, detail.rank ?? numberKey(id), numbersOfId(id).join("."), uid],
		row: rowOf({ ...detail, uid, id, title, status, revision }, states),
	};
}

/** An issue's row as `issue ready` gives it, for an issue whose values are all there, ready or not. */
function rowOf(
	detail: IssueDetail & {
		readonly uid: string;
		readonly id: string;
		readonly title: string;
		readonly status: string;
		readonly revision: string;
	},
	states: readonly WorkflowState[],
): ReadyIssue {
	return {
		uid: detail.uid,
		id: detail.id,
		title: detail.title,
		status: detail.status,
		status_label: stateLabel(states, detail.status),
		priority: detail.priority,
		labels: detail.labels,
		criteria_progress: detail.criteria_progress,
		revision: detail.revision,
		prerequisites: detail.blocked_by.length + (detail.cross_project_blocked_by?.length ?? 0),
		rank: detail.rank ?? null,
	};
}

/**
 * An issue's row as it is now, ready or not (ADR 0030: `issue next` returning the attempt a dispatch key names). A
 * file missing a value it needs is `validation.failed`.
 */
export async function issueRow(
	content: ContentReader,
	project: ProjectDetail,
	uid: string,
): Promise<Outcome<ReadyIssue>> {
	const loaded = await loadProjectIssues(content, project);
	if (!loaded.ok) return loaded;
	const detail = loaded.value.files.find((file) => file.detail.uid === uid)?.detail;
	if (
		detail?.id == null ||
		detail.title === null ||
		detail.status === null ||
		detail.revision === null
	) {
		return failure(
			"validation.failed",
			`The issue ${detail?.id ?? uid} that the dispatch key's attempt is at has no valid id, title or status now, so it can't be listed.`,
			{ details: { uid } },
		);
	}
	return success(
		rowOf(
			{
				...detail,
				uid,
				id: detail.id,
				title: detail.title,
				status: detail.status,
				revision: detail.revision,
			},
			statesOf(loaded.value.workflow),
		),
	);
}

/**
 * The lowercase UIDs of the issues with a sub-issue (an issue whose `parent_uid` names it) that isn't done or
 * canceled, by the prerequisite rule's categories: such a parent waits for its sub-issues (SHIP-286, founder
 * 2026-12-04).
 */
function withOpenSubIssues(
	files: readonly { readonly detail: IssueDetail }[],
	states: readonly WorkflowState[],
): ReadonlySet<string> {
	const open = new Set<string>();
	for (const { detail } of files) {
		const parent = detail.parent_uid?.toLowerCase();
		if (parent === undefined || parent === detail.uid?.toLowerCase()) continue;
		if (!isFinished(detail.status, states)) open.add(parent);
	}
	return open;
}

function compareKeys(a: SortKey, b: SortKey): number {
	if (a[0] !== b[0]) return a[0] - b[0];
	if (a[1] !== b[1]) {
		if (a[1] === null) return 1;
		if (b[1] === null) return -1;
		return a[1] < b[1] ? -1 : 1;
	}
	// The ID's numbers left to right (ADR 0017): 42, 42.1, 42.2, 42.10, 43.
	if (a[2] !== b[2]) return compareNumbers(a[2].split("."), b[2].split("."));
	if (a[3] === b[3]) return 0;
	return a[3] < b[3] ? -1 : 1;
}

/** The runtime store couldn't be read: say what that means for ready work, which then can't see claims. */
function readyWarning(warning: Diagnostic): Diagnostic {
	if (warning.code !== "claims.unavailable") return warning;
	const cause = warning.message.slice(warning.message.indexOf(": ") + 2);
	return {
		...warning,
		message: `Claims can't be read, so an issue someone holds may be listed as ready: ${cause}`,
	};
}

/**
 * A place an issue numbered `number` can have (SHIP-292): null (no number key), a rank, or its number key, which for
 * an ID of several long numbers is longer than any rank.
 */
function isPlace(place: unknown, number: string): place is string | null {
	return place === null || isRank(place) || place === numberKey(`X-${number}`);
}

/** The cursor: the project's UID and the last row's key, as base64url JSON. Opaque to callers. */
function encodeCursor(projectUid: string, key: SortKey): string {
	const bytes = new TextEncoder().encode(JSON.stringify({ p: projectUid, k: key }));
	return btoa(String.fromCharCode(...bytes))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replace(/=+$/, "");
}

/** The key a cursor resumes after, or null when it doesn't parse or was made for another project. */
function decodeCursor(cursor: string, projectUid: string): SortKey | null {
	if (!/^[A-Za-z0-9_-]{1,1024}$/.test(cursor)) return null;
	try {
		const binary = atob(cursor.replaceAll("-", "+").replaceAll("_", "/"));
		const text = new TextDecoder("utf-8", { fatal: true }).decode(
			Uint8Array.from(binary, (c) => c.charCodeAt(0)),
		);
		const parsed: unknown = JSON.parse(text);
		if (typeof parsed !== "object" || parsed === null) return null;
		const { p, k } = parsed as { p?: unknown; k?: unknown };
		if (p !== projectUid || !Array.isArray(k) || k.length !== 4) return null;
		const [priority, rank, number, uid] = k as unknown[];
		if (
			!(Number.isSafeInteger(priority) && (priority as number) >= 0) ||
			typeof number !== "string" ||
			!isNumberPath(number) ||
			!isPlace(rank, number) ||
			typeof uid !== "string"
		) {
			return null;
		}
		return [priority as number, rank, number, uid];
	} catch {
		return null;
	}
}

/** Why an archived project's ready work is empty (ADR 0013). */
export function archivedWarning(project: ProjectDetail): Diagnostic {
	const shown = project.key ?? project.path;
	return {
		code: "project.archived",
		severity: "warning",
		message: `${shown} is archived (since ${project.archived_at}), so none of its issues is offered as ready work. Run \`shipfr project unarchive ${project.key ?? project.uid}\` to work in it again.`,
	};
}
