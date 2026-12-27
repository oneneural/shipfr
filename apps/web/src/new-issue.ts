import type {
	Blocker,
	CreateIssueInput,
	IssueDetail,
	IssueList,
	LinkedDocument,
	ProjectSummary,
	ShipfrError,
	WorkflowState,
} from "@shipfr/contracts";
import { NO_FOLDER } from "./api.ts";
import type { NewIssueInput } from "./creating.ts";
import {
	type Block,
	type EditField,
	editInput,
	epicUidOf,
	FIELD_LABEL,
	type FieldValue,
	fieldValue,
	valueText,
	withField,
} from "./edits.ts";
import type { LinkChange, LinkLine } from "./linking.ts";
import type { Shown } from "./screens/issue-detail.tsx";
import { projectName } from "./state.ts";
import { statusCategory, statusLabel } from "./statuses.ts";
import { fieldsText } from "./unsaved.ts";

// A new issue while it is filled in (SHIP-430.2). Its properties are held as an issue's own, so the issue page's
// properties show and change them as they do a written issue's, and a field added there is sent from here too.

export interface NewIssueDraft {
	readonly title: string;
	readonly description: string;
	/** Each criterion as typed, with a key of its own so a row keeps its field as others come and go. */
	readonly criteria: readonly { readonly key: number; readonly text: string }[];
	/** Every property the page edits, as an issue would have it. */
	readonly issue: IssueDetail;
	/** Whether the person chose the epic, or its absence: until then a child has its parent's, as core gives it. */
	readonly epicChosen: boolean;
	readonly waits: readonly Blocker[];
	readonly related: readonly Blocker[];
	readonly duplicate: Blocker | null;
	/** The status to go back to when the issue is no duplicate after all; null when marking it moved nothing. */
	readonly statusBefore: string | null;
	readonly documents: readonly LinkedDocument[];
}

export function emptyDraft(
	projectUid: string,
	title: string,
	status: string | null,
): NewIssueDraft {
	return {
		title,
		description: "",
		criteria: [],
		issue: {
			uid: null,
			id: null,
			title: null,
			status,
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
			file: "",
			state: "ok",
			valid: true,
			diagnostics: [],
			revision: null,
			updated_at: null,
			project_uid: projectUid,
			created_at: null,
			type: null,
			parent_uid: null,
			milestone_uid: null,
			estimate: null,
			due: null,
			blocked_by: [],
			documents: [],
			body: null,
			body_line: null,
			criteria: null,
		},
		epicChosen: false,
		waits: [],
		related: [],
		duplicate: null,
		statusBefore: null,
		documents: [],
	};
}

/** The draft as the issue page's properties take an issue. */
export function shownDraft(draft: NewIssueDraft): Extract<Shown, { kind: "full" }> {
	return {
		kind: "full",
		issue: draft.issue,
		blockers: draft.waits,
		blocks: [],
		related: draft.related,
		duplicateOf: draft.duplicate,
		duplicates: [],
		unread: [],
		claim: null,
		documents: draft.documents,
		parent: null,
		children: [],
		childrenProgress: null,
		milestone: null,
		epic: null,
		cycle: null,
		release: null,
		shippedIn: [],
		comments: null,
		commentsUnreadable: undefined,
		reviews: null,
		reviewsUnreadable: undefined,
		evidence: null,
		evidenceUnreadable: undefined,
		gitLinks: null,
	};
}

/**
 * The draft with a property set. A parent brings its epic, `parentEpic`, until the person chooses one: core puts a child
 * in its parent's epic (ADR 0031), so the form shows it before.
 */
export function withProperty(
	draft: NewIssueDraft,
	field: EditField,
	value: FieldValue,
	parentEpic: (parent: string) => string | null = () => null,
): NewIssueDraft {
	if (field === "title") return { ...draft, title: value as string };
	const issue = withField(draft.issue, field, value);
	if (field === "epic") return { ...draft, issue, epicChosen: true };
	if (field === "status") return { ...draft, issue, statusBefore: null };
	if (field === "parent" && !draft.epicChosen) {
		const epic = value === null ? null : parentEpic(value as string);
		return { ...draft, issue: withField(issue, "epic", epic) };
	}
	return { ...draft, issue };
}

/** What a link names, once it is known: an issue or a document. */
export type LinkFound = { readonly issue: Blocker } | { readonly document: LinkedDocument };

const sameIssue = (a: Blocker, b: Blocker): boolean =>
	a.uid === b.uid && a.project_uid === b.project_uid;

/** Whether a link change would add what the draft has already. */
export function hasLink(draft: NewIssueDraft, line: LinkLine, found: LinkFound): boolean {
	if ("document" in found) return draft.documents.some(({ path }) => path === found.document.path);
	const { issue } = found;
	if (line === "duplicate") return draft.duplicate !== null && sameIssue(draft.duplicate, issue);
	return (line === "waits" ? draft.waits : draft.related).some((each) => sameIssue(each, issue));
}

/**
 * The draft with a link added: marking it a duplicate moves an open one to the workflow's first canceled state, as an
 * edit does (ADR 0031), unless the person keeps the status.
 */
export function withLink(
	draft: NewIssueDraft,
	change: LinkChange,
	found: LinkFound,
	states: readonly WorkflowState[],
): NewIssueDraft {
	if (hasLink(draft, lineOf(change), found)) return draft;
	if ("document" in found) {
		return { ...draft, documents: [...draft.documents, found.document] };
	}
	const { issue } = found;
	if (change.kind === "wait") return { ...draft, waits: [...draft.waits, issue] };
	if (change.kind === "relate") return { ...draft, related: [...draft.related, issue] };
	const { status } = draft.issue;
	const category = status === null ? null : statusCategory(status, states);
	const closed = category === "done" || category === "canceled";
	const canceled = states.find((state) => state.category === "canceled")?.slug;
	const keeps = change.kind === "duplicate" && change.keepStatus === true;
	if (keeps || closed || canceled === undefined) return { ...draft, duplicate: issue };
	return {
		...draft,
		duplicate: issue,
		issue: { ...draft.issue, status: canceled },
		statusBefore: status,
	};
}

/** The draft without the link a change takes away: by the UID, ID or path its line shows. */
export function withoutLink(draft: NewIssueDraft, change: LinkChange): NewIssueDraft {
	const { ref } = change;
	const others = (issues: readonly Blocker[]): readonly Blocker[] =>
		issues.filter(({ uid, id }) => uid !== ref && id !== ref);
	switch (change.kind) {
		case "unwait":
			return { ...draft, waits: others(draft.waits) };
		case "unrelate":
			return { ...draft, related: others(draft.related) };
		case "undocument":
			return { ...draft, documents: draft.documents.filter(({ path }) => path !== ref) };
		default:
			return {
				...draft,
				duplicate: null,
				statusBefore: null,
				...(draft.statusBefore === null
					? {}
					: { issue: { ...draft.issue, status: draft.statusBefore } }),
			};
	}
}

function lineOf(change: LinkChange): LinkLine {
	if (change.kind === "duplicate") return "duplicate";
	if (change.kind === "wait" || change.kind === "unwait") return "waits";
	return change.kind === "relate" || change.kind === "unrelate" ? "related" : "documents";
}

/** An issue as a link's line shows it, from its project's list; `other` is its project when that isn't the draft's. */
export function issueNamed(
	list: IssueList,
	ref: string,
	other: ProjectSummary | null,
): Blocker | null {
	const wanted = ref.trim().toUpperCase();
	const row = list.issues.find(
		({ uid, id }) => uid?.toUpperCase() === wanted || id?.toUpperCase() === wanted,
	);
	if (row === undefined || row.uid === null) return null;
	const { uid, id, title, status } = row;
	return {
		uid,
		resolved: true,
		id,
		title,
		status,
		...(other === null
			? {}
			: {
					project_uid: other.uid,
					project_key: other.key,
					project_name: projectName(other),
					disclosure: (other.archived_at ?? null) === null ? null : "archived",
					status_label: status === null ? null : statusLabel(status, list.states),
				}),
	};
}

/** Every field the page edits but the title, which has its own place in the form. */
const PROPERTIES = (Object.keys(FIELD_LABEL) as EditField[]).filter((field) => field !== "title");

const isSet = (value: FieldValue): boolean =>
	value !== null && !(Array.isArray(value) && value.length === 0);

/** An issue as a create names it: its UID here, and its ID in another project, which that project's key resolves. */
const refOf = (issue: Blocker): string =>
	issue.project_uid === undefined ? issue.uid : (issue.id ?? issue.uid);

/** A title as the file holds one: one line, its spaces single. */
export const titleOf = (typed: string): string => typed.replace(/\s+/g, " ").trim();

/**
 * What the draft asks for, with nothing for what is empty. Each property goes under the key an edit of it has, so a
 * field the page gains is sent as soon as `createIssue` takes it.
 */
export function newIssueInput(projectUid: string, draft: NewIssueDraft): NewIssueInput {
	const { issue } = draft;
	const said: Record<string, unknown> = {};
	for (const field of PROPERTIES) {
		const value = fieldValue(issue, field);
		if (!isSet(value)) continue;
		for (const [key, part] of Object.entries(editInput(field, value))) {
			if (part !== null) said[key] = part;
		}
	}
	if (issue.parent_uid != null && !draft.epicChosen) delete said.epic;
	// No epic, though the parent has one: only a null says so.
	if (issue.parent_uid != null && draft.epicChosen && epicUidOf(issue) === null) said.epic = null;
	const criteria = draft.criteria.map(({ text }) => text.trim()).filter((text) => text !== "");
	return {
		scope: { cwd: NO_FOLDER, project: projectUid },
		title: titleOf(draft.title),
		...(said as Partial<CreateIssueInput>),
		...(draft.description.trim() === "" ? {} : { description: draft.description }),
		...(criteria.length === 0 ? {} : { acceptance_criteria: criteria }),
		...(draft.waits.length === 0 ? {} : { blocked_by: draft.waits.map(refOf) }),
		...(draft.related.length === 0 ? {} : { related: draft.related.map(refOf) }),
		...(draft.duplicate === null ? {} : { duplicate_of: refOf(draft.duplicate) }),
		...(draft.documents.length === 0 ? {} : { documents: draft.documents.map(({ path }) => path) }),
	};
}

/**
 * Everything the person put in the form, to ask before it is dropped and to copy; null when they put in nothing. The
 * status alone is nothing: the form opens with one.
 */
export function draftText(
	draft: NewIssueDraft,
	states: readonly WorkflowState[],
	name: (field: EditField, uid: string) => string | null,
): string | null {
	const links = (issues: readonly Blocker[]): string =>
		issues.map((issue) => issue.id ?? issue.uid).join(", ");
	const properties = PROPERTIES.filter((field) => field !== "status")
		.filter((field) => field !== "epic" || draft.epicChosen)
		.map((field): [string, string] => {
			const value = fieldValue(draft.issue, field);
			return [
				FIELD_LABEL[field],
				isSet(value) ? valueText(field, value, states, (uid) => name(field, uid)) : "",
			];
		});
	return fieldsText({
		Title: draft.title,
		Description: draft.description,
		"Acceptance criteria": draft.criteria
			.map(({ text }) => text.trim())
			.filter((text) => text !== "")
			.map((text) => `\n- ${text}`)
			.join(""),
		...Object.fromEntries(properties),
		"Waits on": links(draft.waits),
		Related: links(draft.related),
		"Duplicate of": draft.duplicate === null ? "" : links([draft.duplicate]),
		Documents: draft.documents.map(({ path }) => path).join(", "),
	});
}

/** Where in the form a refusal is said. */
export type RefusalPlace =
	| { readonly kind: "title" | "description" | "criteria" }
	| { readonly kind: "property"; readonly field: EditField }
	| { readonly kind: "links"; readonly line: LinkLine }
	| { readonly kind: "form" };

const EMPTY_BLOCK: Block = { type: null, reason: null, owner: null, next: null };

const PLACES: ReadonlyMap<string, RefusalPlace> = new Map<string, RefusalPlace>([
	["title", { kind: "title" }],
	["description", { kind: "description" }],
	["body", { kind: "description" }],
	["acceptance_criteria", { kind: "criteria" }],
	["blocked_by", { kind: "links", line: "waits" }],
	["related", { kind: "links", line: "related" }],
	["duplicate_of", { kind: "links", line: "duplicate" }],
	["documents", { kind: "links", line: "documents" }],
	...PROPERTIES.flatMap((field): [string, RefusalPlace][] =>
		// A block is one property and five keys.
		Object.keys(editInput(field, field === "blocked" ? EMPTY_BLOCK : null)).map((key) => [
			key,
			{ kind: "property", field },
		]),
	),
]);

/** The field a refused create names, or the form when it names none it has. */
export function placeOf(error: ShipfrError): RefusalPlace {
	if (error.code === "workflow.transition_refused") return { kind: "property", field: "status" };
	const field = error.details?.field;
	return (typeof field === "string" ? PLACES.get(field) : undefined) ?? { kind: "form" };
}
