import type {
	Diagnostic,
	DiagnosticCode,
	ErrorCode,
	IssueState,
	Outcome,
	ProjectDetail,
	WorkflowState,
} from "@shipfr/contracts";
import { ownedText, ownsProjectUid, type ProjectOwner } from "./forks.ts";
import {
	type FileRules,
	hasError,
	locate,
	sortDiagnostics,
	validateFrontmatter,
} from "./frontmatter-rules.ts";
import { type IssueFile, withDiagnostics } from "./issue-view.ts";
import { unreadableDiagnostic } from "./limits.ts";
import { progressOf } from "./milestones.ts";
import { failure, success } from "./outcome.ts";
import type { IssueFolderRead, SourceRead } from "./ports.ts";
import { date, extensions, oneOf, singleLine, timestamp, uid, type ValueCheck } from "./values.ts";

// Planning records (ADR 0031, "Planning records: the shared rules"): epics now, and the records later subtasks add,
// built on ADR 0017's milestone rules. One file per record in its folder, named `<id>[-<slug>].md`, with `<kind>-<n>`
// IDs (`n` positive), a status a person sets, and issues pointing to one record of the kind with one key. The
// progress is derived from those issues on each read; nothing is stored.

/** What tells one kind of planning record from another. */
export interface RecordKind<Status extends string> {
	/** The folder, relative to the project root, such as `.shipfr/epics`. */
	readonly folder: string;
	/** The ID's prefix, without the dash: `epic`. */
	readonly prefix: string;
	/** The word for one, in lowercase: `epic`. */
	readonly noun: string;
	readonly statuses: readonly Status[];
	/**
	 * The issue key that points to one: `epic_uid`, `cycle_uid`, `release_uid`. Absent for a saved view, which no
	 * issue points to.
	 */
	readonly issueKey?: "epic_uid" | "cycle_uid" | "release_uid";
	/** The warning for an issue whose key names no record; absent with `issueKey`. */
	readonly unresolved?: DiagnosticCode;
	readonly notFound: ErrorCode;
	/** The command that lists them, for hints: `shipfr epic list`. */
	readonly listCommand: string;
	/**
	 * The kind's own key rules, from the shared ones (ADR 0031): a release's `title` is optional and it adds `version`,
	 * `source` and the rest. Left out, a record has the shared keys only.
	 */
	readonly rules?: (shared: FileRules) => FileRules;
}

/** A record file's values where they follow their rule, without its state and progress. */
interface RecordFields<Status extends string> {
	readonly uid: string | null;
	readonly id: string | null;
	readonly title: string | null;
	readonly status: Status | null;
	readonly due: string | null;
	readonly file: string;
	readonly revision: string | null;
	readonly updated_at: string | null;
	readonly project_uid: string | null;
	readonly created_at: string | null;
	readonly body: string | null;
}

/** One record file as read and checked, with what the cross-file checks and the writers need. */
export interface RecordFile<Status extends string> {
	/** The file name inside the kind's folder. */
	readonly name: string;
	readonly fields: RecordFields<Status>;
	readonly diagnostics: readonly Diagnostic[];
	readonly keyLines: ReadonlyMap<string, number>;
	readonly newerSchema: boolean;
	/** The frontmatter `id` as written, even when it breaks its rule; numbering new records counts it. */
	readonly rawId: string | number | null;
	/** Each key of the kind's rules whose value follows its rule, as read; a broken or missing key is absent. */
	readonly values: Readonly<Record<string, unknown>>;
}

/** A record as it is shown: its values, its state and its progress over the issues pointing to it. */
export type RecordDetail<Status extends string> = Omit<
	RecordFields<Status>,
	"project_uid" | "created_at" | "body"
> & {
	readonly state: IssueState;
	readonly valid: boolean;
	readonly diagnostics: readonly Diagnostic[];
	readonly progress: ReturnType<typeof progressOf>;
	readonly project_uid: string | null;
	readonly created_at: string | null;
	readonly body: string | null;
};

const UID_ANY_CASE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function escaped(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The patterns of a kind's IDs: as written, as a person types it, and at the start of a file name. */
function patterns(kind: RecordKind<string>) {
	const p = escaped(kind.prefix);
	return {
		written: new RegExp(`^${p}-[1-9][0-9]*$`),
		typed: new RegExp(`^${p}-([0-9]+)$`, "i"),
		named: new RegExp(`^(${p}-[1-9][0-9]*)(?:-.*)?\\.md$`),
		rawWritten: new RegExp(`^\\s*${p}-(\\d+)\\s*$`, "i"),
		rawNamed: new RegExp(`^${p}-(\\d+)(?=[-.])`, "i"),
	};
}

/** ADR 0031's keys of a record file of the kind. */
export function rulesOf(kind: RecordKind<string>): FileRules {
	const shared = sharedRules(kind);
	return kind.rules === undefined ? shared : kind.rules(shared);
}

function sharedRules(kind: RecordKind<string>): FileRules {
	const { written } = patterns(kind);
	const idCheck: ValueCheck = (value) =>
		typeof value !== "string"
			? { code: "validation.wrong_type", expected: `a string such as ${kind.prefix}-1` }
			: written.test(value)
				? null
				: {
						code: "validation.bad_value",
						expected: `${kind.prefix}- and a positive number without leading zeros, in lowercase (${kind.prefix}-1, ${kind.prefix}-12)`,
					};
	return {
		noun: `The ${kind.noun}`,
		keys: {
			uid: { required: true, check: uid },
			id: { required: true, check: idCheck },
			project_uid: { required: true, check: uid },
			title: { required: true, check: singleLine },
			status: { required: true, check: oneOf(kind.statuses) },
			created_at: { required: false, check: timestamp },
			due: { required: false, check: date },
			extensions: { required: false, check: extensions },
		},
		reserved: new Set(),
	};
}

/** The ID a record file name starts with (`epic-3` for `epic-3-sign-in.md`), or null. */
export function recordNameId(kind: RecordKind<string>, name: string): string | null {
	return patterns(kind).named.exec(name)?.[1] ?? null;
}

/** A record file as it is on disk: its values where they follow their rule, and every problem on its own. */
export function viewRecord<Status extends string>(
	kind: RecordKind<Status>,
	name: string,
	read: Exclude<SourceRead, { kind: "missing" }>,
): RecordFile<Status> {
	const file = `${kind.folder}/${name}`;
	const empty: RecordFields<Status> = {
		uid: null,
		id: null,
		title: null,
		status: null,
		due: null,
		file,
		revision: null,
		updated_at: null,
		project_uid: null,
		created_at: null,
		body: null,
	};
	const none = {
		name,
		keyLines: new Map<string, number>(),
		newerSchema: false,
		rawId: null,
		values: {},
	};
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
	const rules = rulesOf(kind);
	const validation = validateFrontmatter(source, rules);
	const value = (key: string): unknown =>
		validation.brokenKeys.has(key) ? null : (source.data[key] ?? null);
	const rawId = source.data.id;
	const values: Record<string, unknown> = {};
	for (const key of Object.keys(rules.keys)) {
		const kept = value(key);
		if (kept !== null) values[key] = kept;
	}
	return {
		name,
		values,
		keyLines: source.keyLines,
		newerSchema: validation.newerSchema,
		rawId: typeof rawId === "string" || typeof rawId === "number" ? rawId : null,
		diagnostics: validation.diagnostics,
		fields: {
			uid: value("uid") as string | null,
			id: value("id") as string | null,
			title: value("title") as string | null,
			status: value("status") as Status | null,
			due: value("due") as string | null,
			file,
			revision: source.revision,
			updated_at: read.modifiedAt,
			project_uid: value("project_uid") as string | null,
			created_at: value("created_at") as string | null,
			body: source.body,
		},
	};
}

/** The rules that compare record files of a kind: each against its project, and identity across files. */
function checkRecordSet<Status extends string>(
	kind: RecordKind<Status>,
	owner: ProjectOwner,
	files: readonly RecordFile<Status>[],
): RecordFile<Status>[] {
	const found = new Map<RecordFile<Status>, Diagnostic[]>(files.map((file) => [file, []]));
	const add = (file: RecordFile<Status>, diagnostic: Diagnostic): void => {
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
			const fromName = recordNameId(kind, file.name);
			if (fromName !== fields.id) {
				add(file, {
					code: "identity.file_name_mismatch",
					severity: "warning",
					message:
						fromName === null
							? `The file name doesn't start with the ${kind.noun}'s id, ${fields.id}; the name is only a hint.`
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
			`Name these ${kind.noun}s by UID until one has a new id.`,
		],
	] as const) {
		const groups = new Map<string, RecordFile<Status>[]>();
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

/** How a record folder is read: listed, then each file by name. */
export interface RecordReader {
	list(root: string): Promise<IssueFolderRead>;
	read(root: string, name: string): Promise<SourceRead>;
}

/** Every record file of the kind, checked on its own and against the others, by the number in its ID. */
export async function loadRecords<Status extends string>(
	kind: RecordKind<Status>,
	reader: RecordReader,
	project: ProjectDetail,
): Promise<Outcome<RecordFile<Status>[]>> {
	const folder = await reader.list(project.path);
	if (folder.kind === "unreadable") {
		return failure(
			"io.failure",
			`${kind.folder} at ${project.path} can't be read: ${folder.message}.`,
			{ details: { path: project.path } },
		);
	}
	const reads = await Promise.all(
		folder.names.map(
			async (name): Promise<[string, SourceRead]> => [name, await reader.read(project.path, name)],
		),
	);
	const files: RecordFile<Status>[] = [];
	// A file removed between listing and reading is gone, not a problem.
	for (const [name, read] of reads) {
		if (read.kind !== "missing") files.push(viewRecord(kind, name, read));
	}
	const numberOf = ({ name, fields }: RecordFile<Status>): bigint | null => {
		const id = fields.id ?? recordNameId(kind, name);
		return id === null ? null : BigInt(id.slice(kind.prefix.length + 1));
	};
	return success(
		checkRecordSet(kind, project, files).sort((a, b) => {
			const na = numberOf(a);
			const nb = numberOf(b);
			if (na !== nb) {
				if (na === null) return 1;
				if (nb === null) return -1;
				return na < nb ? -1 : 1;
			}
			return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
		}),
	);
}

/**
 * One more than the highest number held by any record file of the kind (ADR 0031, call 2): its `id` as written, in
 * any case and even when it breaks its rule, and its name's ID prefix. `<prefix>-1` when there is none.
 */
export function nextRecordId(
	kind: RecordKind<string>,
	files: readonly RecordFile<string>[],
): string {
	const { rawWritten, rawNamed } = patterns(kind);
	let highest = 0n;
	for (const file of files) {
		const written = typeof file.rawId === "string" ? rawWritten.exec(file.rawId)?.[1] : null;
		const named = rawNamed.exec(file.name)?.[1];
		for (const digits of [written, named]) {
			if (digits !== undefined && digits !== null && BigInt(digits) > highest) {
				highest = BigInt(digits);
			}
		}
	}
	return `${kind.prefix}-${highest + 1n}`;
}

export type RecordRef =
	| { readonly kind: "uid"; readonly uid: string; readonly ref: string }
	| { readonly kind: "id"; readonly id: string; readonly ref: string };

/** A UID in any case, or an ID of the kind in any case, leading zeros dropped (`EPIC-03` is `epic-3`). */
export function parseRecordRef(
	kind: RecordKind<string>,
	ref: string,
	field = "ref",
): Outcome<RecordRef> {
	const text = typeof ref === "string" ? ref.trim() : "";
	if (UID_ANY_CASE.test(text)) return success({ kind: "uid", uid: text.toLowerCase(), ref });
	const digits = patterns(kind).typed.exec(text)?.[1];
	if (digits === undefined || BigInt(digits) === 0n) {
		return failure(
			"invalid_input",
			`${JSON.stringify(ref)} is not ${/^[aeiou]/.test(kind.noun) ? "an" : "a"} ${kind.noun} reference: use its ID, such as ${kind.prefix}-1, or its UID.`,
			{ details: { field, ref } },
		);
	}
	return success({ kind: "id", id: `${kind.prefix}-${BigInt(digits)}`, ref });
}

/** The one record a reference names: none is the kind's `not_found`, two `identity.ambiguous_id`. */
export function findRecord<Status extends string>(
	kind: RecordKind<Status>,
	files: readonly RecordFile<Status>[],
	wanted: RecordRef,
	project: ProjectDetail,
): Outcome<RecordFile<Status>> {
	let matches: RecordFile<Status>[];
	if (wanted.kind === "uid") {
		matches = files.filter(({ fields }) => fields.uid === wanted.uid);
	} else {
		matches = files.filter(({ fields }) => fields.id === wanted.id);
		// A file whose frontmatter has no readable id is still found by the ID its name starts with.
		if (matches.length === 0) {
			matches = files.filter(
				({ name, fields }) => fields.id === null && recordNameId(kind, name) === wanted.id,
			);
		}
	}
	const shown = wanted.kind === "uid" ? wanted.uid : wanted.id;
	const [match] = matches;
	if (match === undefined) {
		return failure(
			kind.notFound,
			`No ${kind.noun} in ${project.key ?? project.path} has the ${wanted.kind} ${shown}.`,
			{
				hint: `Run \`${kind.listCommand}\` to see the project's ${kind.noun}s.`,
				details: { ref: wanted.ref },
			},
		);
	}
	if (matches.length > 1) {
		return failure(
			"identity.ambiguous_id",
			`${matches.length} ${kind.noun} files have the ${wanted.kind} ${shown}: ${matches.map((m) => m.fields.file).join(", ")}.`,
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

/** The record a reference names, with a UID and an ID, so issues can point to it; else why not. */
export function resolveRecord<Status extends string>(
	kind: RecordKind<Status>,
	files: readonly RecordFile<Status>[],
	ref: RecordRef,
	project: ProjectDetail,
): Outcome<{ readonly file: RecordFile<Status>; readonly uid: string; readonly id: string }> {
	const found = findRecord(kind, files, ref, project);
	if (!found.ok) return found;
	const { fields, name } = found.value;
	const id = fields.id ?? recordNameId(kind, name);
	if (fields.uid === null || id === null) {
		return failure(
			"validation.failed",
			`${id ?? ref.ref} (${fields.file}) has no readable ${fields.uid === null ? "uid" : "id"}, so no issue can be put in it until the file is fixed.`,
			{ details: { file: fields.file, diagnostics: found.value.diagnostics } },
		);
	}
	return success({ file: found.value, uid: fields.uid, id });
}

/**
 * The record an issue is to be put in: one `resolveRecord` finds whose file is valid. An invalid one (a project
 * mismatch, a UID another file shares, an unknown status) is refused with its diagnostics, so no new link counts an
 * issue in a record that can't be read for sure.
 */
export function resolveLinkTarget<Status extends string>(
	kind: RecordKind<Status>,
	files: readonly RecordFile<Status>[],
	ref: RecordRef,
	project: ProjectDetail,
): Outcome<{ readonly file: RecordFile<Status>; readonly uid: string; readonly id: string }> {
	const found = resolveRecord(kind, files, ref, project);
	if (!found.ok) return found;
	const { file, id } = found.value;
	const errors = file.diagnostics.filter((d) => d.severity === "error");
	if (errors.length === 0) return found;
	return failure(
		"validation.failed",
		`${id} (${file.fields.file}) is invalid (${errors.map((d) => d.code).join(", ")}), so no issue can be put in it until the file is fixed.`,
		{
			hint: `See its problems with \`shipfr ${kind.noun} show ${id}\`.`,
			details: { file: file.fields.file, diagnostics: file.diagnostics },
		},
	);
}

/** The warning for an issue whose key names a record none of `records` has: as `withRecordLinks` gives it. */
export function unresolvedLink(
	kind: RecordKind<string>,
	records: readonly RecordFile<string>[],
	wanted: string | null,
): Diagnostic[] {
	if (kind.issueKey === undefined || kind.unresolved === undefined) return [];
	if (wanted === null || records.some(({ fields }) => fields.uid === wanted)) return [];
	return [
		{
			code: kind.unresolved,
			severity: "warning",
			message: `\`${kind.issueKey}\` ${wanted} matches no ${kind.noun} in ${kind.folder}.`,
		},
	];
}

/** The record a file's values describe, with its state and its progress over the issues pointing to it. */
export function recordDetail<Status extends string>(
	kind: RecordKind<Status>,
	file: RecordFile<Status>,
	issues: readonly IssueFile[],
	states: readonly WorkflowState[],
): RecordDetail<Status> {
	const { fields, diagnostics, newerSchema } = file;
	const state: IssueState = newerSchema ? "read_only" : hasError(diagnostics) ? "invalid" : "ok";
	const key = kind.issueKey;
	const mine =
		fields.uid === null || key === undefined
			? []
			: issues.filter((i) => i.detail[key] === fields.uid);
	// Key order is the JSON order: the summary fields first, then the rest of the file.
	return {
		uid: fields.uid,
		id: fields.id,
		title: fields.title,
		status: fields.status,
		due: fields.due,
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

/** The issue's record as a link, with its ID, title and status; null when it has none. */
export function recordLinkOf<Status extends string>(
	files: readonly RecordFile<Status>[],
	uid: string | null,
): {
	readonly uid: string;
	readonly resolved: boolean;
	readonly id: string | null;
	readonly title: string | null;
	readonly status: Status | null;
} | null {
	if (uid === null) return null;
	const found = files.find(({ fields }) => fields.uid === uid)?.fields;
	return found === undefined
		? { uid, resolved: false, id: null, title: null, status: null }
		: { uid, resolved: true, id: found.id, title: found.title, status: found.status };
}

/** The issues with the kind's unresolved warning where their key names no record file (ADR 0031). */
export function withRecordLinks(
	kind: RecordKind<string>,
	issues: readonly IssueFile[],
	records: readonly RecordFile<string>[],
): IssueFile[] {
	const { issueKey, unresolved } = kind;
	if (issueKey === undefined || unresolved === undefined) return [...issues];
	const known = new Set(records.flatMap(({ fields }) => (fields.uid === null ? [] : [fields.uid])));
	return issues.map((issue) => {
		const wanted = issue.detail[issueKey] ?? null;
		if (wanted === null || known.has(wanted)) return issue;
		return withDiagnostics(issue, [
			{
				code: unresolved,
				severity: "warning",
				message: `\`${issueKey}\` ${wanted} matches no ${kind.noun} in ${kind.folder}.`,
				...locate(issue)(issueKey),
			},
		]);
	});
}
