import type {
	BlockedType,
	CriteriaProgress,
	Diagnostic,
	EstimateUnit,
	IssueCriteria,
	IssueDetail,
	IssueState,
	IssueStatus,
	IssueSummary,
	Priority,
} from "@shipfr/contracts";
import { criteriaDiagnostics, criteriaOf, readCriteria } from "./criteria.ts";
import { hasError, sortDiagnostics } from "./frontmatter-rules.ts";
import type { SourceRead } from "./ports.ts";
import { validateIssue } from "./validate-issue.ts";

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
}

/**
 * An issue file as it is on disk: its values where they follow their rule, and every problem on its own. `states`
 * are the slugs of the project's workflow; without them the status is checked only for its form.
 */
export function viewIssue(
	name: string,
	read: Exclude<SourceRead, { kind: "missing" }>,
	states?: readonly string[] | null,
): IssueFile {
	const file = `${ISSUES_FOLDER}/${name}`;
	const empty = {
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
	};
	const none = {
		name,
		keyLines: new Map<string, number>(),
		newerSchema: false,
		rawId: null,
		bodyLine: null,
	};

	if (read.kind === "unreadable") {
		const diagnostics: Diagnostic[] = [
			{
				code: "file.unreadable",
				severity: "error",
				message: `${file} can't be read: ${read.message}.`,
			},
		];
		return {
			...none,
			detail: complete(
				{ ...empty, body: null, body_line: null, criteria: null, revision: null, updated_at: null },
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
		labels: (value("labels") as string[] | null) ?? [],
		criteria_progress: progressOf(criteriaView),
		file,
		project_uid: value("project_uid") as string | null,
		created_at: value("created_at") as string | null,
		type: value("type") as string | null,
		parent_uid: value("parent_uid") as string | null,
		milestone_uid: value("milestone_uid") as string | null,
		estimate: value("estimate") as { value: number; unit: EstimateUnit } | null,
		due: value("due") as string | null,
		blocked_by: (value("blocked_by") as string[] | null) ?? [],
		documents: (value("documents") as string[] | null) ?? [],
		body: source.body,
		body_line: source.bodyLine,
		criteria: criteriaView,
		revision: source.revision,
		updated_at: read.modifiedAt,
	};
	const rawId = source.data.id;
	return {
		name,
		keyLines: source.keyLines,
		newerSchema: validation.newerSchema,
		rawId: typeof rawId === "string" || typeof rawId === "number" ? rawId : null,
		bodyLine: source.bodyLine,
		detail: complete(
			detail,
			[...validation.diagnostics, ...criteriaDiagnostics(criteria, source.bodyLine)],
			validation.newerSchema,
		),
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
		labels,
		criteria_progress,
		file,
		state,
		valid,
		diagnostics,
		revision,
		updated_at,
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
		labels,
		criteria_progress,
		file,
		state,
		valid,
		diagnostics,
		revision,
		updated_at,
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
		labels,
		criteria_progress,
		file,
		project_uid,
		created_at,
		type,
		parent_uid,
		milestone_uid,
		estimate,
		due,
		blocked_by,
		documents,
		body,
		body_line,
		criteria,
		revision,
		updated_at,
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
		estimate,
		due,
		blocked_by,
		documents,
		body,
		body_line,
		criteria,
		revision,
		updated_at,
	};
}

/** Both sections' progress, for lists: the counts `criteriaOf` derived. */
function progressOf(criteria: IssueCriteria): CriteriaProgress {
	const { acceptance_criteria: ac, definition_of_done: dod } = criteria;
	return {
		acceptance_criteria: { checked: ac.checked, total: ac.total },
		definition_of_done: { checked: dod.checked, total: dod.total },
	};
}
