import type {
	BlockedType,
	CriteriaProgress,
	CrossProjectEntry,
	Diagnostic,
	EstimateUnit,
	IssueCriteria,
	IssueDetail,
	IssuePlan,
	IssueState,
	IssueStatus,
	IssueSummary,
	LinkEntry,
	Priority,
} from "@shipfr/contracts";
import { readPlan } from "@shipfr/markdown";
import { criteriaDiagnostics, criteriaOf, readCriteria } from "./criteria.ts";
import { deepFreeze } from "./freeze.ts";
import { hasError, locate, rankDiagnostics, sortDiagnostics } from "./frontmatter-rules.ts";
import { unreadableDiagnostic } from "./limits.ts";
import type { SourceRead } from "./ports.ts";
import { isRank } from "./rank.ts";
import { suspectedInSource } from "./secret-writes.ts";
import { UNREAD_WHY } from "./unread.ts";
import { validateIssue } from "./validate-issue.ts";
import { isStateSlug } from "./values.ts";

export const ISSUES_FOLDER = ".shipfr/issues";

/** One issue file as read and checked on its own, with what the cross-file checks need. */
export interface IssueFile {
	/** The file name inside `.shipfr/issues/`. */
	readonly name: string;
	readonly detail: IssueDetail;
	readonly keyLines: ReadonlyMap<string, number>;
	readonly newerSchema: boolean;
	/**
	 * The frontmatter `id` as written, a string or a number, even when it breaks its rule; null when there is none
	 * or the file can't be parsed. Numbering new issues counts it (ADR 0001).
	 */
	readonly rawId: string | number | null;
	/** The 1-based file line the body starts on; null when the file can't be parsed. */
	readonly bodyLine: number | null;
	/**
	 * The `blocked_by` entries as written, in file order (ADR 0013): what a dependency edit starts from, so the file's
	 * order and forms are kept. Absent for a stand-in, and empty when the key is missing or breaks its rule.
	 */
	readonly links?: readonly LinkEntry[];
	/** The `related` entries as written, in file order (ADR 0031): what a related edit starts from. */
	readonly related?: readonly LinkEntry[];
	/** `duplicate_of` as written (ADR 0031); null when it has none or it breaks its rule. */
	readonly duplicate?: LinkEntry | null;
}

/** A frozen parse's views, each for the file name and the project it was checked with, and the workflow states. */
interface KeptViews {
	readonly revision: string;
	readonly views: {
		readonly name: string;
		readonly home: string;
		readonly states: readonly string[] | null;
		/** The live credentials it was checked for, joined. */
		readonly credentials: string;
		readonly view: IssueFile;
	}[];
}

/** At most this many views of one parse are kept, most recent last: most have one, whatever asked (`servesStates`). */
const VIEWS_PER_PARSE = 4;

/**
 * The views of parses that can't change. A content reader may give back the same frozen parse while a file's bytes
 * are the same (the store does); a view depends only on that parse, the file name, the project's uid, the states and
 * the time the file was changed, so it is checked once per revision and reused, by the reads that know the workflow
 * and those that don't (the watcher, the search index, backlinks) alike. A view is kept only as long as its parse is.
 */
const kept = new WeakMap<object, KeptViews>();

/**
 * An issue file as it is on disk (`readIssueView`). One whose reading fails is shown as a file that can't be read, so
 * it never stops the reads of the others (SHIP-711).
 */
export function viewIssue(...asked: Parameters<typeof readIssueView>): IssueFile {
	try {
		return readIssueView(...asked);
	} catch {
		const [name, , home, states] = asked;
		return readIssueView(name, { kind: "unreadable", message: UNREAD_WHY }, home, states);
	}
}

/**
 * An issue file as it is on disk: its values where they follow their rule, and every problem on its own. `home` is
 * the project descriptor's `uid`: a link mapping naming it is this project's, and any other names another project,
 * whatever the file's own `project_uid` (a fork's carried record has the former one, ADR 0034). `states` are the slugs
 * of the project's workflow; without them the status is checked only for its form.
 *
 * A view of a frozen parse is frozen and reused while the parse is the same object with the same revision; only its
 * `updated_at` is taken from each read. Checks across files are never kept: they run on every read of the set.
 */
export function readIssueView(
	name: string,
	read: Exclude<SourceRead, { kind: "missing" }>,
	home: string,
	states?: readonly string[] | null,
	/** ShipFR's live credentials, for a show that has them (ADR 0033): its file's `content.secret_suspected` says so. */
	credentials: readonly string[] = [],
): IssueFile {
	if (read.kind !== "read" || !Object.isFrozen(read.source)) {
		return checkIssue(name, read, home, states, credentials);
	}
	const joined = credentials.join("\n");
	const { source } = read;
	const wanted = states ?? null;
	let views = kept.get(source);
	if (views === undefined || views.revision !== source.revision) {
		views = { revision: source.revision, views: [] };
		kept.set(source, views);
	}
	let view = views.views.find(
		(entry) =>
			entry.name === name &&
			entry.home === home &&
			servesStates(entry, wanted) &&
			entry.credentials === joined,
	)?.view;
	if (view === undefined) {
		view = freezeView(checkIssue(name, read, home, wanted, credentials));
		if (views.views.length >= VIEWS_PER_PARSE) views.views.shift();
		views.views.push({
			name,
			home,
			states: wanted === null ? null : [...wanted],
			credentials: joined,
			view,
		});
	}
	if (view.detail.updated_at === read.modifiedAt) return view;
	return Object.freeze({
		...view,
		detail: Object.freeze({ ...view.detail, updated_at: read.modifiedAt }),
	});
}

/**
 * Whether a kept view is also the view for the `wanted` states (SHIP-148.6). The states only decide whether `status` is
 * accepted, so a view that has its status, which `wanted` accepts too, is the same view; keeping a second one would
 * hold every issue twice. One without its status serves only the states it was checked with.
 */
function servesStates(
	{ states, view }: { readonly states: readonly string[] | null; readonly view: IssueFile },
	wanted: readonly string[] | null,
): boolean {
	const { status } = view.detail;
	if (status === null) return sameStates(states, wanted);
	return wanted === null ? isStateSlug(status) : wanted.includes(status);
}

function sameStates(a: readonly string[] | null, b: readonly string[] | null): boolean {
	if (a === null || b === null) return a === b;
	return a.length === b.length && a.every((slug, i) => slug === b[i]);
}

/** A kept view is shared by every read of its revision, so nothing may change it. */
function freezeView(view: IssueFile): IssueFile {
	deepFreeze(view.detail);
	return Object.freeze(view);
}

function checkIssue(
	name: string,
	read: Exclude<SourceRead, { kind: "missing" }>,
	home: string,
	states?: readonly string[] | null,
	credentials: readonly string[] = [],
): IssueFile {
	const file = `${ISSUES_FOLDER}/${name}`;
	const empty = emptyFields(file);
	const none = {
		name,
		keyLines: new Map<string, number>(),
		newerSchema: false,
		rawId: null,
		bodyLine: null,
	};

	if (read.kind === "unreadable") {
		const diagnostics: Diagnostic[] = [unreadableDiagnostic(file, read)];
		return {
			...none,
			detail: complete(
				{
					...empty,
					body: null,
					body_line: null,
					criteria: null,
					plan: null,
					revision: null,
					updated_at: null,
				},
				diagnostics,
				false,
			),
		};
	}

	const { source } = read;
	if (!source.ok) {
		return {
			...none,
			detail: complete(
				{
					...empty,
					body: null,
					body_line: null,
					criteria: null,
					plan: null,
					revision: source.revision,
					updated_at: read.modifiedAt,
				},
				source.diagnostics,
				false,
			),
		};
	}

	const validation = validateIssue(source, states ?? null);
	const criteria = readCriteria(source.body);
	const criteriaView = criteriaOf(criteria, source.bodyLine);
	const value = (key: string): unknown =>
		validation.brokenKeys.has(key) ? null : (source.data[key] ?? null);
	const self = value("uid") as string | null;
	const links = linkEntriesOf(value("blocked_by"), home, self);
	const relatedShown = shownLinks(writtenLinks(value("related")), home);
	const duplicate = writtenLink(value("duplicate_of"));
	const duplicateShown = duplicate === null ? [] : shownLinks([duplicate], home);
	// A `related` entry naming the issue itself, in either form, makes the file invalid, as for `blocked_by` (ADR 0031).
	const relatedSelf = self !== null && relatedShown.includes(self);
	const detail = {
		uid: value("uid") as string | null,
		id: value("id") as string | null,
		title: value("title") as string | null,
		status: value("status") as IssueStatus | null,
		priority: value("priority") as Priority | null,
		blocked: value("blocked") === true,
		blocked_type: value("blocked_type") as BlockedType | null,
		blocked_reason: value("blocked_reason") as string | null,
		blocked_owner: value("blocked_owner") as string | null,
		blocked_next_action: value("blocked_next_action") as string | null,
		assignee: value("assignee") as string | null,
		delegate: value("delegate") as string | null,
		labels: (value("labels") as string[] | null) ?? [],
		criteria_progress: progressOf(criteriaView),
		file,
		project_uid: value("project_uid") as string | null,
		created_at: value("created_at") as string | null,
		type: value("type") as string | null,
		parent_uid: value("parent_uid") as string | null,
		milestone_uid: value("milestone_uid") as string | null,
		epic_uid: value("epic_uid") as string | null,
		cycle_uid: value("cycle_uid") as string | null,
		release_uid: value("release_uid") as string | null,
		estimate: value("estimate") as { value: number; unit: EstimateUnit } | null,
		due: value("due") as string | null,
		blocked_by: links.same,
		...(links.cross.length === 0 ? {} : { cross_project_blocked_by: links.cross }),
		...(relatedShown.length === 0 ? {} : { related: relatedShown }),
		...(duplicateShown[0] === undefined ? {} : { duplicate_of: duplicateShown[0] }),
		documents: (value("documents") as string[] | null) ?? [],
		body: source.body,
		body_line: source.bodyLine,
		criteria: criteriaView,
		plan: planOf(source.body, source.bodyLine),
		revision: source.revision,
		updated_at: read.modifiedAt,
		rank: isRank(source.data.rank) ? source.data.rank : null,
	};
	const rawId = source.data.id;
	return {
		name,
		keyLines: source.keyLines,
		newerSchema: validation.newerSchema,
		rawId: typeof rawId === "string" || typeof rawId === "number" ? rawId : null,
		bodyLine: source.bodyLine,
		links: writtenLinks(value("blocked_by")),
		related: writtenLinks(value("related")),
		duplicate,
		detail: complete(
			detail,
			[
				...validation.diagnostics,
				...rankDiagnostics(source, "issue"),
				...(links.self ? [selfEntryDiagnostic(source)] : []),
				...(relatedSelf ? [selfEntryDiagnostic(source, "related")] : []),
				...criteriaDiagnostics(criteria, source.bodyLine),
				// A secret written outside ShipFR (ADR 0033): warned where it is, never shown.
				...suspectedInSource(file, source, credentials),
			],
			validation.newerSchema,
		),
	};
}

/** Every value of a view that a file has none of: what an unreadable file, or a stand-in, starts from. */
function emptyFields(file: string) {
	return {
		uid: null,
		id: null,
		title: null,
		status: null,
		priority: null,
		blocked: false,
		blocked_type: null,
		blocked_reason: null,
		blocked_owner: null,
		blocked_next_action: null,
		assignee: null,
		delegate: null,
		labels: [],
		criteria_progress: null,
		file,
		project_uid: null,
		created_at: null,
		type: null,
		parent_uid: null,
		milestone_uid: null,
		estimate: null,
		due: null,
		blocked_by: [],
		documents: [],
		rank: null,
	} satisfies Partial<Fields>;
}

/** The values of an issue file the lookup by UID takes from the search index's row (SHIP-300.3). */
export interface StandInValues {
	readonly uid: string | null;
	readonly id: string | null;
	readonly title: string | null;
	readonly status: IssueStatus | null;
	readonly blocked_by: readonly string[];
	readonly parent_uid: string | null;
}

/**
 * An issue file known only from its index row, standing in for it in the set: it carries what other issues' views and
 * the checks across files read (uid, id, title, status, `blocked_by`, `parent_uid`) and nothing else, so it is never
 * the issue a read shows or edits; that one is always read from its file.
 */
export function standInIssue(name: string, values: StandInValues): IssueFile {
	const file = `${ISSUES_FOLDER}/${name}`;
	return {
		name,
		keyLines: new Map(),
		newerSchema: false,
		rawId: null,
		bodyLine: null,
		detail: complete(
			{
				...emptyFields(file),
				...values,
				blocked_by: [...values.blocked_by],
				body: null,
				body_line: null,
				criteria: null,
				plan: null,
				revision: null,
				updated_at: null,
			},
			[],
			false,
		),
	};
}

/**
 * A valid `blocked_by` split by ADR 0013's two forms: this project's UIDs (a mapping naming `home`, the descriptor's
 * `uid`, reads as its plain UID), and the entries naming another project, each issue once, in file order. `self` is
 * true when an entry of this project, in either form, names the issue itself: one error for the file, however many
 * entries do.
 */
function linkEntriesOf(
	raw: unknown,
	home: string,
	uid: string | null,
): { same: string[]; cross: CrossProjectEntry[]; self: boolean } {
	const same: string[] = [];
	const cross: CrossProjectEntry[] = [];
	let self = false;
	if (!Array.isArray(raw)) return { same, cross, self };
	for (const entry of raw) {
		if (typeof entry === "string") {
			if (entry === uid) self = true;
			same.push(entry);
			continue;
		}
		const { project_uid, issue_uid } = entry as CrossProjectEntry;
		if (project_uid === home) {
			if (issue_uid === uid) self = true;
			if (!same.includes(issue_uid)) same.push(issue_uid);
		} else if (
			!cross.some((other) => other.project_uid === project_uid && other.issue_uid === issue_uid)
		) {
			cross.push({ project_uid, issue_uid });
		}
	}
	return { same, cross, self };
}

/** A valid `blocked_by` or `related` as written: each UID string, and each mapping with only its two keys. */
function writtenLinks(raw: unknown): LinkEntry[] {
	if (!Array.isArray(raw)) return [];
	return raw.map((entry): LinkEntry => writtenLink(entry) as LinkEntry);
}

/** A valid link entry as written (`duplicate_of`, ADR 0031): the UID, or the mapping with only its two keys. */
function writtenLink(raw: unknown): LinkEntry | null {
	if (typeof raw === "string") return raw;
	if (raw === null || typeof raw !== "object") return null;
	const { project_uid, issue_uid } = raw as CrossProjectEntry;
	return { project_uid, issue_uid };
}

/**
 * Entries as `IssueDetail` shows them (ADR 0031), in file order, each issue once: a mapping naming `home`, the
 * descriptor's `uid`, as its plain UID.
 */
function shownLinks(written: readonly LinkEntry[], home: string): LinkEntry[] {
	const shown: LinkEntry[] = [];
	const seen = new Set<string>();
	for (const entry of written) {
		const plain = typeof entry === "string" || entry.project_uid === home;
		const target = plain ? (typeof entry === "string" ? entry : entry.issue_uid) : entry;
		const key = typeof target === "string" ? target : `${target.project_uid}/${target.issue_uid}`;
		if (seen.has(key)) continue;
		seen.add(key);
		shown.push(target);
	}
	return shown;
}

function selfEntryDiagnostic(
	source: Parameters<typeof locate>[0] & { data: Readonly<Record<string, unknown>> },
	key: "blocked_by" | "related" = "blocked_by",
): Diagnostic {
	return {
		code: "validation.bad_value",
		severity: "error",
		message:
			key === "related"
				? "`related` must be a list of issue UIDs, or mappings of project_uid and issue_uid; one names the issue itself."
				: "`blocked_by` must be a list of issue UIDs, or mappings of project_uid and issue_uid; one names the issue itself.",
		...locate(source)(key),
	};
}

/** The file with more diagnostics, such as those the cross-file checks found, and its state recomputed. */
export function withDiagnostics(file: IssueFile, extra: readonly Diagnostic[]): IssueFile {
	if (extra.length === 0) return file;
	return {
		...file,
		detail: complete(file.detail, [...file.detail.diagnostics, ...extra], file.newerSchema),
	};
}

/** The summary fields of a detail, for lists, in their JSON order. */
export function summarizeIssue(detail: IssueDetail): IssueSummary {
	const {
		uid,
		id,
		title,
		status,
		priority,
		blocked,
		blocked_type,
		blocked_reason,
		blocked_owner,
		blocked_next_action,
		assignee,
		delegate,
		labels,
		criteria_progress,
		file,
		state,
		valid,
		diagnostics,
		revision,
		updated_at,
		rank,
	} = detail;
	return {
		uid,
		id,
		title,
		status,
		priority,
		blocked,
		blocked_type,
		blocked_reason,
		blocked_owner,
		blocked_next_action,
		assignee,
		delegate,
		labels,
		criteria_progress,
		file,
		state,
		valid,
		diagnostics,
		revision,
		updated_at,
		rank: rank ?? null,
	};
}

type Fields = Omit<IssueDetail, "state" | "valid" | "diagnostics">;

function complete(
	fields: Fields,
	diagnostics: readonly Diagnostic[],
	newerSchema: boolean,
): IssueDetail {
	const sorted = sortDiagnostics(diagnostics);
	const state: IssueState = newerSchema ? "read_only" : hasError(sorted) ? "invalid" : "ok";
	const {
		uid,
		id,
		title,
		status,
		priority,
		blocked,
		blocked_type,
		blocked_reason,
		blocked_owner,
		blocked_next_action,
		assignee,
		delegate,
		labels,
		criteria_progress,
		file,
		project_uid,
		created_at,
		type,
		parent_uid,
		milestone_uid,
		epic_uid,
		cycle_uid,
		release_uid,
		estimate,
		due,
		blocked_by,
		cross_project_blocked_by,
		related,
		duplicate_of,
		documents,
		body,
		body_line,
		criteria,
		plan,
		revision,
		updated_at,
		rank,
	} = fields;
	// Key order is the JSON order: the summary fields first, then the rest of the file.
	return {
		uid,
		id,
		title,
		status,
		priority,
		blocked,
		blocked_type,
		blocked_reason,
		blocked_owner,
		blocked_next_action,
		assignee,
		delegate,
		labels,
		criteria_progress,
		file,
		state,
		valid: state === "ok",
		diagnostics: sorted,
		project_uid,
		created_at,
		type: type ?? null,
		parent_uid: parent_uid ?? null,
		milestone_uid: milestone_uid ?? null,
		// Absent when the issue is in no epic, so a project without epics reads as before (ADR 0031).
		...(epic_uid == null ? {} : { epic_uid }),
		// Absent when the issue is in no cycle, likewise.
		...(cycle_uid == null ? {} : { cycle_uid }),
		// Absent when the issue is planned for no release, likewise.
		...(release_uid == null ? {} : { release_uid }),
		estimate,
		due,
		blocked_by,
		...(cross_project_blocked_by === undefined || cross_project_blocked_by.length === 0
			? {}
			: { cross_project_blocked_by }),
		...(related === undefined || related.length === 0 ? {} : { related }),
		...(duplicate_of === undefined ? {} : { duplicate_of }),
		documents,
		body,
		body_line,
		criteria,
		plan: plan ?? null,
		revision,
		updated_at,
		rank: rank ?? null,
	};
}

/**
 * The issue's plan and its revision (ADR 0026), read from the body; `bodyLine` is the file line the body starts on.
 * Null when the body has no Plan section or only blank lines under it.
 */
function planOf(body: string, bodyLine: number): IssuePlan | null {
	const plan = readPlan(body);
	if (plan === null) return null;
	return { revision: plan.revision, section: plan.title, line: bodyLine + plan.heading };
}

/** Both sections' progress as a body reads: what an edit's answer says once the body has changed (SHIP-288). */
export function progressOfBody(body: string): CriteriaProgress {
	return progressOf(criteriaOf(readCriteria(body), 1));
}

/** Both sections' progress, for lists: the counts `criteriaOf` derived. */
function progressOf(criteria: IssueCriteria): CriteriaProgress {
	const { acceptance_criteria: ac, definition_of_done: dod } = criteria;
	return {
		acceptance_criteria: { checked: ac.checked, total: ac.total },
		definition_of_done: { checked: dod.checked, total: dod.total },
	};
}
