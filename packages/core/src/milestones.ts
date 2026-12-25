import {
	type Diagnostic,
	type IssueState,
	type IssueStatus,
	MILESTONE_STATUSES,
	MILESTONES_FOLDER,
	type MilestoneDetail,
	type MilestoneLink,
	type MilestoneProgress,
	type MilestoneStatus,
	type Outcome,
	type ProjectDetail,
	type WorkflowState,
} from "@shipfr/contracts";
import { ownedText, ownsProjectUid, type ProjectOwner } from "./forks.ts";
import {
	type FileRules,
	hasError,
	locate,
	rankDiagnostics,
	sortDiagnostics,
	validateFrontmatter,
} from "./frontmatter-rules.ts";
import { type IssueFile, withDiagnostics } from "./issue-view.ts";
import { unreadableDiagnostic } from "./limits.ts";
import { failure, success } from "./outcome.ts";
import type { ContentReader, SourceRead } from "./ports.ts";
import { isRank, nullLast, numberKey } from "./rank.ts";
import { date, extensions, oneOf, singleLine, timestamp, uid, type ValueCheck } from "./values.ts";

// Milestones (ADR 0017): files in `.shipfr/milestones/`, named `<id>-<slug>.md`, that issues point to with
// `milestone_uid`. Their progress is derived from those issues on each read; nothing is stored.

/** A milestone ID as written: `m-` and a non-negative integer without leading zeros. */
const MILESTONE_ID = /^m-(0|[1-9][0-9]*)$/;
/** As a person types it: any case, leading zeros allowed. */
const MILESTONE_ID_ANY_CASE = /^[mM]-([0-9]+)$/;
/** The ID a file name starts with, followed by `-` or `.md`. */
const FILE_NAME_ID = /^(m-(?:0|[1-9][0-9]*))(?:-.*)?\.md$/;
const UID_ANY_CASE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const milestoneId: ValueCheck = (value) =>
	typeof value !== "string"
		? { code: "validation.wrong_type", expected: "a string such as m-1" }
		: MILESTONE_ID.test(value)
			? null
			: {
					code: "validation.bad_value",
					expected: "m- and a number without leading zeros, in lowercase (m-0, m-6)",
				};

/** ADR 0017's keys of a milestone file. */
export const MILESTONE_RULES: FileRules = {
	noun: "The milestone",
	keys: {
		uid: { required: true, check: uid },
		id: { required: true, check: milestoneId },
		project_uid: { required: true, check: uid },
		title: { required: true, check: singleLine },
		status: { required: true, check: oneOf(MILESTONE_STATUSES) },
		created_at: { required: false, check: timestamp },
		due: { required: false, check: date },
		extensions: { required: false, check: extensions },
	},
	// `rank` (ADR 0018) is known but checked where the milestone is viewed: a bad one is a warning, not an error.
	reserved: new Set(["rank"]),
};

/** A milestone file's values where they follow their rule, without its progress. */
type MilestoneFields = Omit<MilestoneDetail, "state" | "valid" | "diagnostics" | "progress">;

/** One milestone file as read and checked, with what the cross-file checks and the writers need. */
export interface MilestoneFile {
	/** The file name inside `.shipfr/milestones/`. */
	readonly name: string;
	readonly fields: MilestoneFields;
	readonly diagnostics: readonly Diagnostic[];
	readonly keyLines: ReadonlyMap<string, number>;
	readonly newerSchema: boolean;
	/** The frontmatter `id` as written, even when it breaks its rule; numbering new milestones counts it. */
	readonly rawId: string | number | null;
}

/** The ID a milestone file name starts with (`m-1` for `m-1-email-sign-in.md`), or null. */
export function milestoneNameId(name: string): string | null {
	return FILE_NAME_ID.exec(name)?.[1] ?? null;
}

/** A milestone file as it is on disk: its values where they follow their rule, and every problem on its own. */
export function viewMilestone(
	name: string,
	read: Exclude<SourceRead, { kind: "missing" }>,
): MilestoneFile {
	const file = `${MILESTONES_FOLDER}/${name}`;
	const empty: MilestoneFields = {
		uid: null,
		id: null,
		title: null,
		status: null,
		due: null,
		rank: null,
		file,
		revision: null,
		updated_at: null,
		project_uid: null,
		created_at: null,
		body: null,
	};
	const none = { name, keyLines: new Map<string, number>(), newerSchema: false, rawId: null };
	if (read.kind === "unreadable") {
		return {
			...none,
			fields: empty,
			diagnostics: [unreadableDiagnostic(file, read)],
		};
	}
	const { source } = read;
	if (!source.ok) {
		return {
			...none,
			fields: { ...empty, revision: source.revision, updated_at: read.modifiedAt },
			diagnostics: sortDiagnostics(source.diagnostics),
		};
	}
	const validation = validateFrontmatter(source, MILESTONE_RULES);
	const value = (key: string): unknown =>
		validation.brokenKeys.has(key) ? null : (source.data[key] ?? null);
	const rawId = source.data.id;
	return {
		name,
		keyLines: source.keyLines,
		newerSchema: validation.newerSchema,
		rawId: typeof rawId === "string" || typeof rawId === "number" ? rawId : null,
		diagnostics: sortDiagnostics([
			...validation.diagnostics,
			...rankDiagnostics(source, "milestone"),
		]),
		fields: {
			uid: value("uid") as string | null,
			id: value("id") as string | null,
			title: value("title") as string | null,
			status: value("status") as MilestoneStatus | null,
			due: value("due") as string | null,
			rank: isRank(source.data.rank) ? source.data.rank : null,
			file,
			revision: source.revision,
			updated_at: read.modifiedAt,
			project_uid: value("project_uid") as string | null,
			created_at: value("created_at") as string | null,
			body: source.body,
		},
	};
}

/** The rules that compare milestone files: each against its project, and identity across files (ADR 0017). */
export function checkMilestoneSet(
	owner: ProjectOwner,
	files: readonly MilestoneFile[],
): MilestoneFile[] {
	const found = new Map<MilestoneFile, Diagnostic[]>(files.map((file) => [file, []]));
	const add = (file: MilestoneFile, diagnostic: Diagnostic): void => {
		found.get(file)?.push(diagnostic);
	};
	for (const file of files) {
		const at = locate(file);
		const { fields } = file;
		if (fields.project_uid !== null && !ownsProjectUid(owner, fields.project_uid)) {
			add(file, {
				code: "validation.project_mismatch",
				severity: "error",
				message: `\`project_uid\` is ${fields.project_uid}, but this project's uid is ${ownedText(owner)}; the file may have been copied from another project.`,
				...at("project_uid"),
			});
		}
		if (fields.id !== null) {
			const fromName = milestoneNameId(file.name);
			if (fromName !== fields.id) {
				add(file, {
					code: "identity.file_name_mismatch",
					severity: "warning",
					message:
						fromName === null
							? `The file name doesn't start with the milestone's id, ${fields.id}; the name is only a hint.`
							: `The file name starts with ${fromName}, but \`id\` is ${fields.id}; the name is only a hint.`,
					...at("id"),
				});
			}
		}
	}
	for (const [key, severity, code, after] of [
		[
			"uid",
			"error",
			"identity.duplicate_uid",
			"None of these files is written until each has its own uid.",
		],
		[
			"id",
			"warning",
			"identity.duplicate_id",
			"Name these milestones by UID until one has a new id.",
		],
	] as const) {
		const groups = new Map<string, MilestoneFile[]>();
		for (const file of files) {
			const value = file.fields[key];
			if (value === null) continue;
			groups.set(value, [...(groups.get(value) ?? []), file]);
		}
		for (const group of groups.values()) {
			if (group.length < 2) continue;
			for (const file of group) {
				const others = group
					.filter((other) => other !== file)
					.map((other) => other.fields.file)
					.join(", ");
				add(file, {
					code,
					severity,
					message: `${others} ${group.length > 2 ? "have" : "has"} the same ${key}, ${file.fields[key]}. ${after}`,
					...locate(file)(key),
				});
			}
		}
	}
	return files.map((file) => {
		const extra = found.get(file) ?? [];
		return extra.length === 0
			? file
			: { ...file, diagnostics: sortDiagnostics([...file.diagnostics, ...extra]) };
	});
}

/** Every milestone file of the project, checked on its own and against the others, by the number in its ID. */
export async function loadMilestones(
	content: ContentReader,
	project: ProjectDetail,
): Promise<Outcome<MilestoneFile[]>> {
	const folder = await content.listMilestoneFiles(project.path);
	if (folder.kind === "unreadable") {
		return failure(
			"io.failure",
			`${MILESTONES_FOLDER} at ${project.path} can't be read: ${folder.message}.`,
			{ details: { path: project.path } },
		);
	}
	const reads = await Promise.all(
		folder.names.map(
			async (name): Promise<[string, SourceRead]> => [
				name,
				await content.readMilestoneFile(project.path, name),
			],
		),
	);
	const files: MilestoneFile[] = [];
	// A file removed between listing and reading is gone, not a problem.
	for (const [name, read] of reads) {
		if (read.kind !== "missing") files.push(viewMilestone(name, read));
	}
	return success(checkMilestoneSet(project, files).sort(byNumber));
}

/** The number a milestone sorts by: its `id`'s, else its file name's; null for neither. */
function numberOf({ name, fields }: MilestoneFile): bigint | null {
	const id = fields.id ?? milestoneNameId(name);
	return id === null ? null : BigInt(id.slice(2));
}

/** Where a milestone sorts with no rank (ADR 0018): the number key of its ID; null without a readable number. */
export function numberPlaceOf(file: MilestoneFile): string | null {
	const number = numberOf(file);
	return number === null ? null : numberKey(`m-${number}`);
}

/**
 * The project's order of milestones (ADR 0018), done ones among them: by place, a milestone's rank or else its number
 * key, then as `loadMilestones` gives them. A project nobody ordered is in the order of its IDs.
 */
export function inOrder(files: readonly MilestoneFile[]): MilestoneFile[] {
	return files
		.map((file) => ({ file, place: file.fields.rank ?? numberPlaceOf(file) }))
		.sort((a, b) => nullLast(a.place, b.place) || byNumber(a.file, b.file))
		.map(({ file }) => file);
}

/** By the number in the ID (none last), then file name: how milestones that share a place settle. */
export function byNumber(a: MilestoneFile, b: MilestoneFile): number {
	const na = numberOf(a);
	const nb = numberOf(b);
	if (na !== nb) {
		if (na === null) return 1;
		if (nb === null) return -1;
		return na < nb ? -1 : 1;
	}
	return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

/**
 * One more than the highest number held by any milestone file (ADR 0017): its `id` as written, in any case and even
 * when it breaks its rule, and its name's ID prefix. `m-1` when there is none.
 */
export function nextMilestoneId(files: readonly MilestoneFile[]): string {
	let highest = 0n;
	for (const file of files) {
		const written =
			typeof file.rawId === "string" ? /^\s*m-(\d+)\s*$/i.exec(file.rawId)?.[1] : null;
		const named = /^m-(\d+)(?=[-.])/i.exec(file.name)?.[1];
		for (const digits of [written, named]) {
			if (digits !== undefined && digits !== null && BigInt(digits) > highest) {
				highest = BigInt(digits);
			}
		}
	}
	return `m-${highest + 1n}`;
}

export type MilestoneRef =
	| { readonly kind: "uid"; readonly uid: string; readonly ref: string }
	| { readonly kind: "id"; readonly id: string; readonly ref: string };

/** A UID in any case, or a milestone ID in any case, leading zeros dropped (`M-01` is `m-1`). */
export function parseMilestoneRef(ref: string, field = "ref"): Outcome<MilestoneRef> {
	const text = typeof ref === "string" ? ref.trim() : "";
	if (UID_ANY_CASE.test(text)) return success({ kind: "uid", uid: text.toLowerCase(), ref });
	const digits = MILESTONE_ID_ANY_CASE.exec(text)?.[1];
	if (digits === undefined) {
		return failure(
			"invalid_input",
			`${JSON.stringify(ref)} is not a milestone reference: use its ID, such as m-1, or its UID.`,
			{ details: { field, ref } },
		);
	}
	return success({ kind: "id", id: `m-${BigInt(digits)}`, ref });
}

/** The one milestone a reference names: none is `not_found.milestone`, two `identity.ambiguous_id`. */
export function findMilestone(
	files: readonly MilestoneFile[],
	wanted: MilestoneRef,
	project: ProjectDetail,
): Outcome<MilestoneFile> {
	let matches: MilestoneFile[];
	if (wanted.kind === "uid") {
		matches = files.filter(({ fields }) => fields.uid === wanted.uid);
	} else {
		matches = files.filter(({ fields }) => fields.id === wanted.id);
		// A file whose frontmatter has no readable id is still found by the ID its name starts with.
		if (matches.length === 0) {
			matches = files.filter(
				({ name, fields }) => fields.id === null && milestoneNameId(name) === wanted.id,
			);
		}
	}
	const shown = wanted.kind === "uid" ? wanted.uid : wanted.id;
	const [match] = matches;
	if (match === undefined) {
		return failure(
			"not_found.milestone",
			`No milestone in ${project.key ?? project.path} has the ${wanted.kind} ${shown}.`,
			{
				hint: "Run `shipfr milestone list` to see the project's milestones.",
				details: { ref: wanted.ref },
			},
		);
	}
	if (matches.length > 1) {
		return failure(
			"identity.ambiguous_id",
			`${matches.length} milestone files have the ${wanted.kind} ${shown}: ${matches.map((m) => m.fields.file).join(", ")}.`,
			{
				hint:
					wanted.kind === "id"
						? "Name one by its UID. To resolve it, give one of them a new id."
						: "To resolve it, give the copied file a new uid.",
				details: {
					ref: wanted.ref,
					candidates: matches.map(({ fields: { uid, id, title, file } }) => ({
						uid,
						id,
						title,
						file,
					})),
				},
			},
		);
	}
	return success(match);
}

/** The milestone a reference names, with a UID and an ID, so issues can point to it; else why not. */
export function resolveMilestone(
	files: readonly MilestoneFile[],
	ref: MilestoneRef,
	project: ProjectDetail,
): Outcome<{ readonly file: MilestoneFile; readonly uid: string; readonly id: string }> {
	const found = findMilestone(files, ref, project);
	if (!found.ok) return found;
	const { fields, name } = found.value;
	const id = fields.id ?? milestoneNameId(name);
	if (fields.uid === null || id === null) {
		return failure(
			"validation.failed",
			`${id ?? ref.ref} (${fields.file}) has no readable ${fields.uid === null ? "uid" : "id"}, so no issue can be filed under it until the file is fixed.`,
			{ details: { file: fields.file, diagnostics: found.value.diagnostics } },
		);
	}
	return success({ file: found.value, uid: fields.uid, id });
}

/** The milestone a file's values describe, with its state and its progress over `issues`. */
export function detailOf(
	file: MilestoneFile,
	issues: readonly IssueFile[],
	states: readonly WorkflowState[],
): MilestoneDetail {
	const { fields, diagnostics, newerSchema } = file;
	const state: IssueState = newerSchema ? "read_only" : hasError(diagnostics) ? "invalid" : "ok";
	const mine =
		fields.uid === null ? [] : issues.filter((i) => i.detail.milestone_uid === fields.uid);
	// Key order is the JSON order: the summary fields first, then the rest of the file.
	return {
		uid: fields.uid,
		id: fields.id,
		title: fields.title,
		status: fields.status,
		due: fields.due,
		rank: fields.rank,
		file: fields.file,
		state,
		valid: state === "ok",
		diagnostics,
		revision: fields.revision,
		updated_at: fields.updated_at,
		progress: progressOf(mine, states),
		project_uid: fields.project_uid,
		created_at: fields.created_at,
		body: fields.body,
	};
}

/** ADR 0017's derived progress of a milestone's issues, which an epic's follows too (ADR 0031). */
export function progressOf(
	issues: readonly IssueFile[],
	states: readonly WorkflowState[],
): MilestoneProgress {
	let done = 0;
	let total = 0;
	let canceled = 0;
	const counts = new Map<IssueStatus | null, number>();
	for (const { detail } of issues) {
		counts.set(detail.status, (counts.get(detail.status) ?? 0) + 1);
		const category = states.find((state) => state.slug === detail.status)?.category;
		if (category === "canceled") {
			canceled += 1;
			continue;
		}
		total += 1;
		if (category === "done") done += 1;
	}
	const by_status = [...counts]
		.sort(([a], [b]) => statusOrder(a, states) - statusOrder(b, states) || compareStatus(a, b))
		.map(([status, count]) => ({ status, count }));
	return { done, open: total - done, total, canceled, by_status };
}

/** Where a status sorts: its place in the workflow, then statuses the workflow lacks, then none. */
export function statusOrder(status: IssueStatus | null, states: readonly WorkflowState[]): number {
	if (status === null) return states.length + 1;
	const index = states.findIndex((state) => state.slug === status);
	return index === -1 ? states.length : index;
}

export function compareStatus(a: string | null, b: string | null): number {
	if (a === b) return 0;
	if (a === null) return 1;
	if (b === null) return -1;
	return a < b ? -1 : 1;
}

/** The issue's milestone as a link, with its ID, title and status; null when it has none. */
export function milestoneLinkOf(
	files: readonly MilestoneFile[],
	uid: string | null,
): MilestoneLink | null {
	if (uid === null) return null;
	const found = files.find(({ fields }) => fields.uid === uid)?.fields;
	return found === undefined
		? { uid, resolved: false, id: null, title: null, status: null }
		: { uid, resolved: true, id: found.id, title: found.title, status: found.status };
}

/** The issues with `link.milestone_unresolved` where their `milestone_uid` names no milestone file (ADR 0017). */
export function withMilestoneLinks(
	issues: readonly IssueFile[],
	milestones: readonly MilestoneFile[],
): IssueFile[] {
	const known = new Set(
		milestones.flatMap(({ fields }) => (fields.uid === null ? [] : [fields.uid])),
	);
	return issues.map((issue) => {
		const wanted = issue.detail.milestone_uid ?? null;
		if (wanted === null || known.has(wanted)) return issue;
		return withDiagnostics(issue, [
			{
				code: "link.milestone_unresolved",
				severity: "warning",
				message: `\`milestone_uid\` ${wanted} matches no milestone in ${MILESTONES_FOLDER}.`,
				...locate(issue)("milestone_uid"),
			},
		]);
	});
}
