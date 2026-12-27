import {
	ACTIVITY_KINDS,
	ACTIVITY_LIST_DEFAULT,
	ACTIVITY_LIST_MAX,
	type ActivityEntry,
	type ActivityKind,
	type ActivityList,
	type Change,
	type Diagnostic,
	type ListActivityInput,
	type Outcome,
	type ProjectDetail,
	type Retention,
	type WorkflowState,
} from "@shipfr/contracts";
import { lookupIssues } from "./issue-lookup.ts";
import { refOf } from "./issues.ts";
import { failure, success } from "./outcome.ts";
import type {
	ActivityRecord,
	ActivityRecorded,
	ActivityStore,
	Clock,
	ContentReader,
	EventSink,
	RetentionSource,
	SearchIndex,
} from "./ports.ts";
import { activityRetention, records, retentionOf } from "./retention.ts";
import { type ProjectWorkflow, readWorkflow, statesOf } from "./workflow.ts";

/** The longest actor filter accepted, as for an actor (ADR 0009). */
const ACTOR_FILTER_MAX = 200;

/** A cursor is a sequence number: digits, no leading zero, at most 2^53 - 1. */
const CURSOR = /^[1-9][0-9]{0,15}$/;

/**
 * The activity entry a change makes (ADR 0024), or null for a change that isn't recorded: a claim renewal and an
 * execution's progress (heartbeats; the agents view shows them), and a project's relocation or unregistration (they
 * name machine paths), and a setting's change, which is the machine's, not a project's. `at` is when the change happened,
 * to the second.
 */
export function activityOf(change: Change, at: Date): ActivityRecord | null {
	if (change.kind === "settings.changed") return null;
	const base = {
		at: at.toISOString().replace(/\.\d{3}Z$/, "Z"),
		origin: change.origin,
		project: { uid: change.project.uid, key: change.project.key },
		actor: change.actor ?? null,
		document: null,
		comment: null,
		git_link: null,
		review: null,
		evidence: null,
		execution: null,
		fields: null,
		move: null,
		via: null,
		allow_secret: change.allow_secret === true,
	} satisfies Partial<ActivityRecord>;
	if (change.kind === "document.changed") {
		return {
			...base,
			kind: "document.saved",
			agent: null,
			issue: null,
			document: {
				path: change.document.path,
				mount: change.document.mount,
				previous_path: change.document.previous_path,
			},
		};
	}
	const kind = kindOf(change);
	if (kind === null) return null;
	return {
		...base,
		kind,
		agent: change.agent ?? null,
		via: change.via ?? null,
		issue:
			change.issue === null
				? null
				: { uid: change.issue.uid, id: change.issue.id, file: change.issue.file },
		comment: change.comment === undefined ? null : { id: change.comment.id },
		git_link:
			change.git_link === undefined
				? null
				: {
						id: change.git_link.id,
						kind: change.git_link.kind,
						target: change.git_link.target,
						change: change.git_link.change,
						state: change.git_link.state,
					},
		review:
			change.review === undefined
				? null
				: { id: change.review.id, decision: change.review.decision },
		evidence: evidenceOf(change),
		execution:
			change.execution === undefined
				? null
				: { id: change.execution.id, outcome: change.execution.outcome ?? null },
		fields:
			change.restore !== undefined
				? [change.restore.backup_created_at, change.restore.shipfr_version]
				: // What `shipfr prune` removed (ADR 0033): the file's path.
					kind === "evidence.removed" && change.evidence !== undefined
					? [change.evidence.file]
					: kind === "execution.removed" && change.execution !== undefined
						? [change.execution.file]
						: change.fields === null
							? null
							: [...change.fields],
		move:
			kind === "issue.moved"
				? {
						from: change.move?.from ?? null,
						to: change.move?.to ?? null,
						override:
							change.override === undefined
								? null
								: { reason: change.override.reason, review: change.override.review ?? null },
					}
				: null,
	};
}

/** What an `evidence.*` entry records of its evidence (ADR 0026). */
function evidenceOf(
	change: Exclude<Change, { kind: "document.changed" | "settings.changed" }>,
): ActivityRecord["evidence"] {
	if (change.evidence === undefined) return null;
	const { id, outcome, provenance, criteria } = change.evidence;
	return { id, outcome, provenance, criteria: [...criteria] };
}

function kindOf(
	change: Exclude<Change, { kind: "document.changed" | "settings.changed" }>,
): ActivityKind | null {
	switch (change.kind) {
		case "issue.edited":
			return change.fields?.includes("status") === true ? "issue.moved" : "issue.edited";
		case "issue.claim_released":
			return "issue.released";
		case "issue.claim_revoked":
			return "issue.revoked";
		case "issue.claim_renewed":
		case "execution.updated":
		case "project.relocated":
		case "project.unregistered":
		case "project.checkouts_changed":
		// Requests to people (ADR 0029) are not in the activity log yet: they reach clients as events only.
		case "request.created":
		case "request.resolved":
		case "request.changed":
		// Nor are controls (ADR 0030) yet.
		case "control.created":
		case "control.acknowledged":
		case "control.changed":
			return null;
		default:
			return change.kind;
	}
}

/**
 * A sink that records each change in the activity log (ADR 0024). It runs where core publishes, inside the write's
 * project lock, and never throws: a skipped entry is passed to `skipped`, and the write stands. With `retention`
 * (ADR 0033), it records nothing while `activity_days` is 0 and only the kinds `activity_kinds` names.
 */
export function createActivitySink(
	store: ActivityStore,
	clock: Clock,
	skipped?: (result: Extract<ActivityRecorded, { kind: "skipped" }>) => void,
	retention?: RetentionSource,
): EventSink {
	return {
		publish(change) {
			try {
				const record = activityOf(change, clock.now());
				if (record === null) return;
				// A setting that can't be read (a bad config.json) records as the defaults do.
				let chosen: Retention | null = null;
				try {
					chosen = retention?.current() ?? null;
				} catch {
					chosen = null;
				}
				if (chosen !== null && !records(chosen, record.kind)) return;
				const result = store.record(record);
				if (result.kind === "skipped") skipped?.(result);
			} catch {
				// Nothing to do: the write stands without its entry.
			}
		},
	};
}

/** One sink that tells each of `sinks` in turn; one that throws never stops the others. */
export function fanOut(...sinks: readonly EventSink[]): EventSink {
	return {
		publish(change) {
			for (const sink of sinks) {
				try {
					sink.publish(change);
				} catch {
					// The next sink is still told.
				}
			}
		},
	};
}

/** The filters' forms, before any project is read. */
export function checkActivityInput(input: ListActivityInput): Outcome<null> {
	const bad = (field: string, message: string, hint: string): Outcome<null> =>
		failure("invalid_input", message, { hint, details: { field } });
	if (typeof input !== "object" || input === null) {
		return bad("input", "The request must be an object.", "Send a scope.");
	}
	if (input.all !== undefined && typeof input.all !== "boolean") {
		return bad("all", "all must be true or false.", "Leave it out for one project.");
	}
	if (input.all === true && input.scope?.project !== undefined) {
		return bad(
			"all",
			"Show either every project's activity (--all) or one project's (--project), not both.",
			"Leave out one of them.",
		);
	}
	if (
		input.limit !== undefined &&
		(!Number.isInteger(input.limit) || input.limit < 1 || input.limit > ACTIVITY_LIST_MAX)
	) {
		return bad(
			"limit",
			`The limit must be a whole number from 1 to ${ACTIVITY_LIST_MAX}.`,
			`Leave it out for ${ACTIVITY_LIST_DEFAULT}.`,
		);
	}
	if (
		input.cursor !== undefined &&
		(typeof input.cursor !== "string" ||
			!CURSOR.test(input.cursor) ||
			!Number.isSafeInteger(Number(input.cursor)))
	) {
		return bad(
			"cursor",
			"The cursor must be the next_cursor of an earlier page.",
			"Leave it out to start at the newest.",
		);
	}
	if (input.actor !== undefined) {
		if (
			typeof input.actor !== "string" ||
			input.actor.trim() === "" ||
			input.actor.includes("\0") ||
			input.actor.length > ACTOR_FILTER_MAX
		) {
			return bad(
				"actor",
				`The actor filter must be a non-empty name of at most ${ACTOR_FILTER_MAX} characters.`,
				"Leave it out for anyone.",
			);
		}
	}
	if (input.kind !== undefined) {
		if (!Array.isArray(input.kind) || input.kind.length === 0) {
			return bad("kind", "kind must list at least one kind.", `Use ${ACTIVITY_KINDS.join(", ")}.`);
		}
		const unknown = input.kind.find((kind) => !ACTIVITY_KINDS.includes(kind));
		if (unknown !== undefined) {
			return bad(
				"kind",
				`${JSON.stringify(unknown)} is not an activity kind. Use one of ${ACTIVITY_KINDS.join(", ")}.`,
				"Leave it out for every kind.",
			);
		}
	}
	return success(null);
}

/** What a page of activity covers: one project, or every registered project. */
export type ActivityScope =
	| { readonly kind: "project"; readonly project: ProjectDetail }
	| { readonly kind: "workspace"; readonly projects: readonly ProjectDetail[] };

export interface ActivityReadPorts {
	readonly activity?: ActivityStore;
	/** What this machine keeps and records (ADR 0033); none: the defaults. */
	readonly retention?: RetentionSource;
	readonly content: ContentReader;
	readonly index: Pick<SearchIndex, "issueLinks" | "documentLinks" | "open">;
	readonly clock: Clock;
}

/**
 * A page of the activity log, newest first (ADR 0024). Reads only: the log (never created), and each project's issue
 * files and index rows for the titles of the issues on the page.
 */
export async function listActivity(
	ports: ActivityReadPorts,
	scope: ActivityScope,
	input: Omit<ListActivityInput, "scope" | "all">,
): Promise<Outcome<ActivityList>> {
	const projects = scope.kind === "project" ? [scope.project] : scope.projects;
	const limit = input.limit ?? ACTIVITY_LIST_DEFAULT;
	const warnings: Diagnostic[] = [];
	let records: readonly (ActivityRecord & { readonly seq: number })[] = [];
	let more = false;
	if (ports.activity !== undefined && projects.length > 0) {
		const read = await ports.activity.read({
			projects: projects.map((project) => project.uid),
			...(input.actor === undefined ? {} : { actor: input.actor.trim() }),
			...(input.kind === undefined ? {} : { kinds: input.kind }),
			...(input.cursor === undefined ? {} : { before: Number(input.cursor) }),
			limit,
		});
		if (read.kind === "read") {
			records = read.records;
			more = read.more;
		} else if (read.kind === "unavailable") {
			warnings.push({
				code: "activity.unavailable",
				severity: "warning",
				message: `${read.message} No activity is shown, and none is recorded until it is fixed or moved aside.`,
			});
		}
	}
	const [titles, workflowStates] = await Promise.all([
		titlesOf(ports, projects, records),
		workflowStatesOf(ports, projects, records),
	]);
	const entries: ActivityEntry[] = records.map((record) => entryOf(record, titles));
	const last = records.at(-1);
	return success(
		{
			scope: scope.kind,
			project: scope.kind === "project" ? refOf(scope.project) : null,
			projects: scope.kind === "workspace" ? scope.projects.map(refOf) : [],
			entries,
			workflow_states: workflowStates,
			next_cursor: more && last !== undefined ? String(last.seq) : null,
			retention: activityRetention(retentionOf(ports)),
		},
		warnings,
	);
}

function entryOf(
	record: ActivityRecord & { readonly seq: number },
	titles: ReadonlyMap<string, ReadonlyMap<string, string | null>>,
): ActivityEntry {
	const { issue } = record;
	return {
		cursor: String(record.seq),
		at: record.at,
		kind: record.kind,
		origin: record.origin,
		project: record.project,
		actor: record.actor,
		agent: record.agent,
		via: record.via,
		issue:
			issue === null
				? null
				: {
						uid: issue.uid,
						id: issue.id,
						title:
							issue.uid === null ? null : (titles.get(record.project.uid)?.get(issue.uid) ?? null),
					},
		document: record.document,
		comment: record.comment,
		git_link: record.git_link,
		review: record.review,
		evidence: record.evidence,
		execution: record.execution,
		fields: record.fields,
		move: record.move,
		allow_secret: record.allow_secret,
	};
}

/** No workflow: the titles need none (`workflowStatesOf` reads each project's for its statuses). */
const NO_WORKFLOW: ProjectWorkflow = {
	setting: null,
	source: null,
	file: null,
	revision: null,
	descriptorRevision: null,
	definition: null,
	diagnostics: [],
	body: null,
};

/**
 * The workflow states of each project the page names, by UID, so a move shows its statuses by label. A project that
 * can't be read, or whose workflow is invalid, gives none.
 */
async function workflowStatesOf(
	ports: Pick<ActivityReadPorts, "content">,
	projects: readonly ProjectDetail[],
	records: readonly ActivityRecord[],
): Promise<Readonly<Record<string, readonly WorkflowState[]>>> {
	const named = new Set(records.map((record) => record.project.uid));
	const read = await Promise.all(
		projects
			.filter((project) => named.has(project.uid))
			.map(async (project): Promise<[string, readonly WorkflowState[]]> => {
				if (project.state === "missing") return [project.uid, []];
				try {
					return [project.uid, statesOf(await readWorkflow(ports.content, project))];
				} catch {
					return [project.uid, []];
				}
			}),
	);
	return Object.fromEntries(read);
}

/**
 * Each project's issue titles by UID, for the projects the page names: from the index's rows where they stand in for
 * the files, else the files. A project that can't be read gives none, and its entries keep only their IDs.
 */
async function titlesOf(
	ports: ActivityReadPorts,
	projects: readonly ProjectDetail[],
	records: readonly ActivityRecord[],
): Promise<ReadonlyMap<string, ReadonlyMap<string, string | null>>> {
	const wanted = new Set(
		records.filter((record) => record.issue?.uid != null).map((record) => record.project.uid),
	);
	const titles = new Map<string, ReadonlyMap<string, string | null>>();
	await Promise.all(
		projects
			.filter((project) => wanted.has(project.uid) && project.state !== "missing")
			.map(async (project) => {
				try {
					const lookup = await lookupIssues(ports, project, NO_WORKFLOW);
					if (!lookup.ok) return;
					const byUid = new Map<string, string | null>();
					for (const file of lookup.value.files) {
						if (file.detail.uid !== null) byUid.set(file.detail.uid, file.detail.title);
					}
					titles.set(project.uid, byUid);
				} catch {
					// No titles for this project: its entries show their IDs.
				}
			}),
	);
	return titles;
}
