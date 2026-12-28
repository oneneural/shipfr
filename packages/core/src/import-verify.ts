import {
	type BacklogImportCheck,
	type BacklogSkippedEntry,
	COMMENTS_FOLDER,
	type ImportBacklogInput,
	type ImportCheckCount,
	type ImportDifference,
	type ImportOrigin,
	type ImportRecordKind,
	type Outcome,
	type ProjectDetail,
} from "@shipfr/contracts";
import { parseSource } from "@shipfr/markdown";
import { checkBacklogBundle, firstDifference, lineOf, same } from "./backlog-md-reader.ts";
import { collectDocuments, readDocumentFile, resolveMounts } from "./docs.ts";
import { ownsProjectUid } from "./forks.ts";
import { readOrigin } from "./import-apply.ts";
import { planImport, readTarget } from "./import-backlog.ts";
import { type FinishedTasks, finishedTasks, leftOutHint } from "./import-left-out.ts";
import {
	type ImportTarget,
	planBundleImport,
	type ReadBundle,
	type ReportSource,
} from "./import-plan.ts";
import { ISSUES_FOLDER } from "./issue-view.ts";
import { failure, success } from "./outcome.ts";
import type { BacklogReader, ContentReader } from "./ports.ts";

/**
 * The import's check (`shipfr import backlog-md <folder> --verify`, ADR 0019's two levels). Level 1, shared: the bundle
 * is planned again against the project as it was before the import, and every planned file is compared with the one
 * the project holds, every frontmatter value and body byte, with the origin and the kept settings; records the project
 * holds that the plan doesn't are listed too. Level 2, the reader's: the bundle mapped back to Backlog.md form against
 * the source. Writes nothing. Any difference is `import.differences`, with the check in `details.report`.
 */

interface VerifyReaders {
	readonly content: ContentReader;
	readonly backlog: BacklogReader;
}

/** An imported file as read: where it is, its frontmatter and its body. */
interface Imported {
	readonly path: string;
	readonly data: Readonly<Record<string, unknown>>;
	readonly body: string;
}

const KINDS: readonly ImportRecordKind[] = [
	"task",
	"archived_task",
	"draft",
	"milestone",
	"archived_milestone",
	"document",
	"decision",
];

export async function verifyBacklogImport(
	readers: VerifyReaders,
	project: ProjectDetail,
	input: Omit<ImportBacklogInput, "scope">,
	cwd: string,
): Promise<Outcome<BacklogImportCheck>> {
	const planned = await planImport(readers, project, input, cwd);
	if (!planned.ok) return planned;
	const { read, namespace, revisionWithoutCompleted } = planned.value;
	const { source } = read.bundle;
	const { content } = readers;
	const target = await readTarget(content, project, namespace);
	if (!target.ok) return target;
	const descriptor = await content.readDescriptor(project.path);
	const { origin } = readOrigin(descriptor, namespace);
	const descriptorData =
		descriptor.kind === "read" && descriptor.source.ok ? descriptor.source.data : {};
	const compared = await compareImport(content, project, {
		bundle: read.bundle,
		// Each document where the plan above put it.
		target: { ...planned.value.target, ...target.value },
		own: new Set(planned.value.writes.map((w) => w.path)),
		namespace,
		origin,
		// An import that didn't read `completed/` yet recorded the revision without it: the source is the same one, and
		// each task it left out is a difference of its own (SHIP-582).
		formerRevision: revisionWithoutCompleted,
		// Once the recorded revision covers `completed/`, every task was imported alike.
		...(origin === null || origin.source_revision === source.summary.revision
			? {}
			: { finished: finishedTasks(read.bundle, target.value) }),
		originFile: ".shipfr/project.md",
		what: "Backlog.md",
		kinds: KINDS,
		issueKind: "task",
		keptConfig: objectAt(descriptorData, ["extensions", namespace, "config"]),
		configName: source.summary.config.slice(source.summary.config.lastIndexOf("/") + 1),
		configSource: source.summary.config,
		problemMessage: (file) =>
			`${file} can't be read as a Backlog.md record, so nothing of it was imported.`,
		// Level 2: the bundle against the source.
		level2: [...checkBacklogBundle(read), ...unreadMarkdown(source.summary.skipped ?? [])],
	});
	const check: BacklogImportCheck = {
		mode: "verify",
		project: { uid: project.uid, key: project.key, name: project.name, path: project.path },
		source: {
			folder: source.summary.folder,
			revision: source.summary.revision,
			files: source.summary.files,
			skipped: source.summary.skipped ?? [],
		},
		origin,
		levels: ["bundle", "source"],
		counts: compared.counts,
		differences: compared.differences,
		equal: compared.differences.length === 0,
	};
	return checked(check, leftOutHint(planned.value, origin));
}

/** Each part of the source that isn't read and holds Markdown, or may: a check that skipped it can't find nothing lost. */
function unreadMarkdown(skipped: readonly BacklogSkippedEntry[]): ImportDifference[] {
	return skipped.flatMap(({ path, reason, markdown }): ImportDifference[] =>
		markdown === 0
			? []
			: [
					{
						level: "source",
						kind: "file",
						record: path,
						source: path,
						path: null,
						field: "record",
						expected: null,
						actual: null,
						message: `${path} was not read: ${reason}. ${markdown === null ? "It may hold Markdown" : `${markdown} Markdown ${markdown === 1 ? "file" : "files"}`}, and nothing of it was imported.`,
					},
				],
	);
}

/** The check's answer: success when equal, else `import.differences` with the check in `details.report`. */
export function checked<T extends { readonly differences: readonly ImportDifference[] }>(
	check: T,
	leftOut: string | null = null,
): Outcome<T> {
	const { differences } = check;
	if (differences.length > 0) {
		return failure(
			"import.differences",
			`${differences.length} ${differences.length === 1 ? "difference" : "differences"} between the source and what the import made of it.`,
			{
				hint: `Each difference names the record, the field, both values and the level that found it: bundle (the project against what the import makes of the source) or source (the source as the reader read it). Edits made after the import show here too.${leftOut === null ? "" : ` ${leftOut}`}`,
				details: { report: check },
			},
		);
	}
	return success(check);
}

/** What `compareImport` needs beyond the project: the bundle, where its origin is, and the reader's names. */
export interface CompareInput {
	readonly bundle: ReadBundle<ReportSource>;
	/** The project as it is now. */
	readonly target: ImportTarget;
	/** The paths the plan writes: documents the import itself wrote are not in the way of planning it again. */
	readonly own: ReadonlySet<string>;
	readonly namespace: string;
	readonly origin: ImportOrigin | null;
	/** Another revision the origin may record for this same source. */
	readonly formerRevision?: string | null;
	/** The tasks of Backlog.md's `completed/`, when the import may not have read them (SHIP-582). */
	readonly finished?: FinishedTasks;
	/** The file that records the origin, relative to the project root. */
	readonly originFile: string;
	/** The source as messages name it. */
	readonly what: string;
	readonly kinds: readonly ImportRecordKind[];
	/** What an issue of the project the plan doesn't account for is called. */
	readonly issueKind: ImportRecordKind;
	/** The settings the origin's place keeps, compared with the plan's. */
	readonly keptConfig: Readonly<Record<string, unknown>>;
	readonly configName: string;
	readonly configSource: string;
	readonly problemMessage: (file: string | null) => string;
	/** The reader's level 2 differences, when it has a level 2. */
	readonly level2: readonly ImportDifference[];
}

/**
 * Level 1 of the check (ADR 0019), shared: the bundle planned again against the project as it was before the import,
 * every planned file compared with the project's, every frontmatter value and body byte, with the origin and the kept
 * settings; records the project holds that the plan doesn't are listed too. Then the reader's level 2.
 */
export async function compareImport(
	content: ContentReader,
	project: ProjectDetail,
	input: CompareInput,
): Promise<{ readonly differences: ImportDifference[]; readonly counts: ImportCheckCount[] }> {
	const { source } = input.bundle;
	const { namespace, origin } = input;
	// The plan as the import made it: without the documents the import itself wrote, which it found no paths of.
	const { finished } = input;
	const plan = planBundleImport(
		input.bundle,
		{
			...input.target,
			documents: {
				paths: new Set([...input.target.documents.paths].filter((path) => !input.own.has(path))),
				ids: input.target.documents.ids,
			},
		},
		finished === undefined ? {} : { ids: finished.ids },
	);
	const differences: ImportDifference[] = [];
	const differ = (difference: ImportDifference): void => {
		differences.push(difference);
	};

	// A source file that can't be read as a record was never imported: it is a difference of its own.
	for (const problem of source.problems) {
		if (problem.kind === "config" || problem.kind === "workflow") continue;
		differ({
			level: "source",
			kind: problem.kind,
			record: problem.record,
			source: problem.source,
			path: null,
			field: "record",
			expected: null,
			actual: null,
			message: input.problemMessage(problem.source),
		});
	}

	// The origin and the settings its place records.
	const originDiff = (field: string, expected: unknown, actual: unknown, message: string): void =>
		differ({
			level: "bundle",
			kind: "origin",
			record: null,
			source: null,
			path: input.originFile,
			field,
			expected,
			actual,
			message,
		});
	if (origin === null) {
		originDiff("import", "an import", null, `The project records no import from ${input.what}.`);
	} else {
		if (origin.completed_at === null) {
			originDiff(
				"completed_at",
				"a time",
				null,
				`The import started at ${origin.started_at} never finished; run --apply again to resume it.`,
			);
		}
		if (
			origin.source_revision !== source.summary.revision &&
			origin.source_revision !== input.formerRevision
		) {
			originDiff(
				"source_revision",
				source.summary.revision,
				origin.source_revision,
				"The source changed since it was imported.",
			);
		}
	}
	const keptConfig = input.keptConfig;
	for (const key of [
		...new Set([...Object.keys(plan.descriptor.config), ...Object.keys(keptConfig)]),
	]) {
		const expected = emptyAsAbsent(plan.descriptor.config[key]);
		const actual = emptyAsAbsent(keptConfig[key]);
		if (!same(expected, actual)) {
			differ({
				level: "bundle",
				kind: "config",
				record: null,
				source: input.configSource,
				path: input.originFile,
				field: key,
				expected: expected ?? null,
				actual: actual ?? null,
				message: `${input.configName}'s ${key} is not what extensions.${namespace}.config.${key} holds.`,
			});
		}
	}
	// Level 1: each planned record against the project's, issues and milestones by UID, documents by record ID.
	const issues = await readFolder(content, project.path, "issues");
	const milestones = await readFolder(content, project.path, "milestones");
	const issueByUid = byUid(issues);
	const milestoneByUid = byUid(milestones);
	// Comment files only where the import writes them (a bundle's, SHIP-293.6).
	const comments = input.kinds.includes("comment") ? await readComments(content, project.path) : [];
	const commentByUid = byUid(comments);
	const { byId: documents, all: documentsByPath } = await readDocuments(content, project);
	const differing = new Set<string>();
	const matched = new Set<string>();
	for (const entry of plan.records) {
		const before = differences.length;
		const recordKey = `${entry.kind}\u0000${entry.from ?? entry.record.id}`;
		const at = (
			field: string,
			expected: unknown,
			actual: unknown,
			path: string | null,
			message: string,
			line?: number,
		): void =>
			differ({
				level: "bundle",
				kind: entry.kind,
				record: entry.record.id,
				source: entry.from,
				path,
				field,
				expected: expected ?? null,
				actual: actual ?? null,
				message,
				...(line === undefined ? {} : { line }),
			});
		// The file under this UID is the other one's: this task isn't in the project, whatever that file says.
		const shared = finished?.shared.get(entry.record);
		if (shared !== undefined) {
			at(
				"record",
				entry.record.id,
				null,
				null,
				`${shared.source} has the ID of ${shared.others.join(", ")}, so it was not brought in; only one record of an ID can be.`,
			);
			differing.add(recordKey);
			continue;
		}
		let imported: Imported | undefined;
		if (entry.uid !== null) {
			imported = (
				entry.kind === "comment"
					? commentByUid
					: entry.record.kind === "issue"
						? issueByUid
						: milestoneByUid
			).get(entry.uid);
		} else {
			// A document the import wrote without a record ID (its source ID is a path) is found at its path.
			const found = documents.get(entry.id) ?? documentsByPath.filter((d) => d.path === entry.path);
			const mount = entry.kind === "decision" ? "decisions" : "docs";
			imported =
				found.find((d) => d.path === entry.path) ??
				found.find((d) => d.mount === mount) ??
				found[0];
			if (found.length > 1) {
				at(
					"record",
					entry.id,
					found.map((d) => d.path),
					null,
					`More than one document of the project has the record ID ${entry.id}.`,
				);
			}
		}
		if (imported === undefined) {
			at(
				"record",
				entry.record.id,
				null,
				null,
				`${entry.record.id} has no imported record in the project.`,
			);
			differing.add(recordKey);
			continue;
		}
		matched.add(imported.path);
		const want = entry.bytes === null ? null : parseSource(entry.bytes);
		if (want === null || !want.ok) {
			at(
				"record",
				null,
				imported.path,
				imported.path,
				`${entry.record.id} can't be planned again, so it can't be compared.`,
			);
			differing.add(recordKey);
			continue;
		}

		// Every frontmatter value: the extension's keys one by one, other namespaces left alone.
		const copies = finished?.copies.get(entry.record);
		for (const key of [...new Set([...Object.keys(want.data), ...Object.keys(imported.data)])]) {
			if (key === "extensions") continue;
			const expected = want.data[key];
			const actual = imported.data[key];
			// A record carried into a fork keeps the `project_uid` it was written with, one the project owns (ADR 0034).
			const carried =
				key === "project_uid" &&
				expected === project.uid &&
				typeof actual === "string" &&
				ownsProjectUid(project, actual);
			// A link to a finished task, made by hand after the import left it out, is at the end of the list.
			const linked = key === "blocked_by" && copies !== undefined && sameMembers(expected, actual);
			if (!carried && !linked && !same(expected, actual)) {
				at(
					key,
					expected,
					actual,
					imported.path,
					expected === undefined
						? `${key} is not part of what the import wrote.`
						: `${key} is not what the import made of the source.`,
				);
			}
		}
		// A comment keeps its source in `extensions.import` (ADR 0021); every other record in the import's namespace.
		const own = entry.kind === "comment" ? "import" : namespace;
		const wantExt = objectAt(want.data, ["extensions", own]);
		const haveExt = objectAt(imported.data, ["extensions", own]);
		for (const key of [...new Set([...Object.keys(wantExt), ...Object.keys(haveExt)])]) {
			// The name of a finished task the import kept, since it named no record then: the link itself is compared above.
			const names = copies?.get(key);
			if (names !== undefined && wantExt[key] === undefined && sameNames(names, haveExt[key]))
				continue;
			if (!same(wantExt[key], haveExt[key])) {
				at(
					`extensions.${own}.${key}`,
					wantExt[key],
					haveExt[key],
					imported.path,
					`extensions.${own}.${key} is not what the import made of the source.`,
				);
			}
		}
		// The folder: a document's subfolder of its mount.
		const folderOf = (path: string): string => path.slice(0, Math.max(path.lastIndexOf("/"), 0));
		if (folderOf(entry.path) !== folderOf(imported.path)) {
			at(
				"folder",
				folderOf(entry.path),
				folderOf(imported.path),
				imported.path,
				"The imported record is in another folder than the import wrote it to.",
			);
		}
		// Every body byte.
		if (want.body !== imported.body) {
			const line = firstDifference(want.body, imported.body);
			at(
				"body",
				lineOf(want.body, line),
				lineOf(imported.body, line),
				imported.path,
				`The body differs from what the import wrote from line ${line}.`,
				line,
			);
		}
		if (differences.length > before) differing.add(recordKey);
	}

	// Only the import's own records are compared, found by their UIDs (documents by record ID): a record the project
	// holds that no planned record accounts for is the project's, made before or after the import (ADR 0019 section 8).

	// Level 2: the reader's, the bundle against the source.
	for (const difference of input.level2) {
		differ(difference);
		differing.add(`${difference.kind}\u0000${difference.source ?? difference.record ?? ""}`);
	}

	const counts: ImportCheckCount[] = input.kinds.map((kind) => {
		const own = plan.records.filter((r) => r.kind === kind);
		return {
			kind,
			compared: own.length,
			differing: own.filter((r) => differing.has(`${kind}\u0000${r.from ?? r.record.id}`)).length,
		};
	});
	return { differences, counts };
}

/** Every comment file that reads, with its frontmatter and body. */
async function readComments(content: ContentReader, root: string): Promise<Imported[]> {
	const listing = await content.listCommentFiles(root);
	if (listing.kind !== "read") return [];
	const files: Imported[] = [];
	for (const name of listing.names) {
		const read = await content.readCommentFile(root, name);
		if (read.kind !== "read" || !read.source.ok) continue;
		files.push({
			path: `${COMMENTS_FOLDER}/${name}`,
			data: read.source.data,
			body: read.source.body,
		});
	}
	return files;
}

/** Every `.md` file of `.shipfr/issues/` or `.shipfr/milestones/` that reads, with its frontmatter and body. */
async function readFolder(
	content: ContentReader,
	root: string,
	folder: "issues" | "milestones",
): Promise<Imported[]> {
	const listing =
		folder === "issues"
			? await content.listIssueFiles(root)
			: await content.listMilestoneFiles(root);
	if (listing.kind !== "read") return [];
	const files: Imported[] = [];
	for (const name of listing.names) {
		const read =
			folder === "issues"
				? await content.readIssueFile(root, name)
				: await content.readMilestoneFile(root, name);
		if (read.kind !== "read" || !read.source.ok) continue;
		files.push({
			path: `${folder === "issues" ? ISSUES_FOLDER : ".shipfr/milestones"}/${name}`,
			data: read.source.data,
			body: read.source.body,
		});
	}
	return files;
}

/** The project's documents with frontmatter: those with a record ID by that ID, and every one in `all`. */
async function readDocuments(
	content: ContentReader,
	project: ProjectDetail,
): Promise<{
	byId: Map<string, (Imported & { mount: string })[]>;
	all: (Imported & { mount: string })[];
}> {
	const { owner } = await collectDocuments(content, project, await resolveMounts(content, project));
	const byId = new Map<string, (Imported & { mount: string })[]>();
	const all: (Imported & { mount: string })[] = [];
	for (const [path, { mount, file }] of owner) {
		const read = await readDocumentFile(content, project, mount.mount, file);
		if (read.kind !== "read" || read.document.frontmatter === null) continue;
		const found = {
			path,
			mount: mount.mount.key,
			data: read.document.frontmatter,
			body: read.document.body,
		};
		all.push(found);
		const id = read.document.frontmatter.id;
		if (typeof id !== "string") continue;
		byId.set(id, [...(byId.get(id) ?? []), found]);
	}
	return { byId, all };
}

function byUid(files: readonly Imported[]): Map<string, Imported> {
	return new Map(files.flatMap((f) => (typeof f.data.uid === "string" ? [[f.data.uid, f]] : [])));
}

function objectAt(
	data: Readonly<Record<string, unknown>>,
	path: readonly string[],
): Record<string, unknown> {
	let at: unknown = data;
	for (const key of path) {
		at =
			typeof at === "object" && at !== null && !Array.isArray(at) && Object.hasOwn(at, key)
				? (at as Record<string, unknown>)[key]
				: undefined;
	}
	return typeof at === "object" && at !== null && !Array.isArray(at)
		? (at as Record<string, unknown>)
		: {};
}

/** Two lists with the same members, in any order. */
function sameMembers(a: unknown, b: unknown): boolean {
	return (
		Array.isArray(a) &&
		Array.isArray(b) &&
		a.length === b.length &&
		same([...a].map(String).sort(), [...b].map(String).sort())
	);
}

/** The source's own IDs, in its order; case and spaces ignored, as Backlog.md reads them. */
function sameNames(names: readonly string[], kept: unknown): boolean {
	const plain = (name: unknown): string => String(name).trim().toUpperCase();
	return same(names.map(plain), (Array.isArray(kept) ? kept : [kept]).map(plain));
}

function emptyAsAbsent(value: unknown): unknown {
	return value === null || (Array.isArray(value) && value.length === 0) ? undefined : value;
}
