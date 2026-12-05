import type {
	BacklogImportCheck,
	ImportBacklogInput,
	ImportCheckCount,
	ImportDifference,
	ImportRecordKind,
	Outcome,
	ProjectDetail,
} from "@shipfr/contracts";
import { parseSource } from "@shipfr/markdown";
import { checkBacklogBundle, firstDifference, lineOf, same } from "./backlog-md-reader.ts";
import { collectDocuments, readDocumentFile, resolveMounts } from "./docs.ts";
import { readOrigin } from "./import-apply.ts";
import { planImport, readTarget } from "./import-backlog.ts";
import { planBundleImport } from "./import-plan.ts";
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
	const { read, namespace } = planned.value;
	const { source } = read.bundle;
	const { content } = readers;
	// The plan as the import made it: without the documents the import itself wrote, which it found no paths of.
	const target = await readTarget(content, project, namespace);
	if (!target.ok) return target;
	const own = new Set(planned.value.writes.map((w) => w.path));
	const plan = planBundleImport(read.bundle, {
		...target.value,
		documents: {
			paths: new Set([...target.value.documents.paths].filter((path) => !own.has(path))),
			ids: target.value.documents.ids,
		},
	});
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
			message: `${problem.source} can't be read as a Backlog.md record, so nothing of it was imported.`,
		});
	}

	// The origin and the settings the descriptor records.
	const descriptor = await content.readDescriptor(project.path);
	const { origin } = readOrigin(descriptor, namespace);
	const originDiff = (field: string, expected: unknown, actual: unknown, message: string): void =>
		differ({
			level: "bundle",
			kind: "origin",
			record: null,
			source: null,
			path: ".shipfr/project.md",
			field,
			expected,
			actual,
			message,
		});
	if (origin === null) {
		originDiff("import", "an import", null, "The project records no import from Backlog.md.");
	} else {
		if (origin.completed_at === null) {
			originDiff(
				"completed_at",
				"a time",
				null,
				`The import started at ${origin.started_at} never finished; run --apply again to resume it.`,
			);
		}
		if (origin.source_revision !== source.summary.revision) {
			originDiff(
				"source_revision",
				source.summary.revision,
				origin.source_revision,
				"The source changed since it was imported.",
			);
		}
	}
	const descriptorData =
		descriptor.kind === "read" && descriptor.source.ok ? descriptor.source.data : {};
	const keptConfig = objectAt(descriptorData, ["extensions", namespace, "config"]);
	const configName = source.summary.config.slice(source.summary.config.lastIndexOf("/") + 1);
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
				source: source.summary.config,
				path: ".shipfr/project.md",
				field: key,
				expected: expected ?? null,
				actual: actual ?? null,
				message: `${configName}'s ${key} is not what extensions.${namespace}.config.${key} holds.`,
			});
		}
	}

	// Level 1: each planned record against the project's, issues and milestones by UID, documents by record ID.
	const issues = await readFolder(content, project.path, "issues");
	const milestones = await readFolder(content, project.path, "milestones");
	const issueByUid = byUid(issues);
	const milestoneByUid = byUid(milestones);
	const documents = await readDocuments(content, project);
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
		let imported: Imported | undefined;
		if (entry.uid !== null) {
			imported = (entry.record.kind === "issue" ? issueByUid : milestoneByUid).get(entry.uid);
		} else {
			const found = documents.get(entry.id) ?? [];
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
		for (const key of [...new Set([...Object.keys(want.data), ...Object.keys(imported.data)])]) {
			if (key === "extensions") continue;
			const expected = want.data[key];
			const actual = imported.data[key];
			if (!same(expected, actual)) {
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
		const wantExt = objectAt(want.data, ["extensions", namespace]);
		const haveExt = objectAt(imported.data, ["extensions", namespace]);
		for (const key of [...new Set([...Object.keys(wantExt), ...Object.keys(haveExt)])]) {
			if (!same(wantExt[key], haveExt[key])) {
				at(
					`extensions.${namespace}.${key}`,
					wantExt[key],
					haveExt[key],
					imported.path,
					`extensions.${namespace}.${key} is not what the import made of the source.`,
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

	// Records the project holds that no planned record accounts for.
	const extra = (path: string, kind: ImportRecordKind, id: string | null, what: string): void =>
		differ({
			level: "bundle",
			kind,
			record: id,
			source: null,
			path,
			field: "record",
			expected: null,
			actual: id,
			message: what,
		});
	for (const file of issues) {
		if (!matched.has(file.path))
			extra(
				file.path,
				"task",
				str(file.data.id),
				`${file.path} is an issue the source doesn't have.`,
			);
	}
	for (const file of milestones) {
		if (!matched.has(file.path)) {
			extra(
				file.path,
				"milestone",
				str(file.data.id),
				`${file.path} is a milestone the source doesn't have.`,
			);
		}
	}
	for (const [id, found] of documents) {
		const kind = id.startsWith("decision-")
			? "decision"
			: id.startsWith("doc-")
				? "document"
				: null;
		if (kind === null) continue;
		for (const file of found) {
			if (!matched.has(file.path))
				extra(file.path, kind, id, `${file.path} is a ${kind} the source doesn't have.`);
		}
	}

	// Level 2: the bundle against the source.
	for (const difference of checkBacklogBundle(read)) {
		differ(difference);
		differing.add(`${difference.kind}\u0000${difference.source ?? difference.record ?? ""}`);
	}

	const counts: ImportCheckCount[] = KINDS.map((kind) => {
		const own = plan.records.filter((r) => r.kind === kind);
		return {
			kind,
			compared: own.length,
			differing: own.filter((r) => differing.has(`${kind}\u0000${r.from ?? r.record.id}`)).length,
		};
	});
	const check: BacklogImportCheck = {
		mode: "verify",
		project: { uid: project.uid, key: project.key, name: project.name, path: project.path },
		source: {
			folder: source.summary.folder,
			revision: source.summary.revision,
			files: source.summary.files,
		},
		origin,
		levels: ["bundle", "source"],
		counts,
		differences,
		equal: differences.length === 0,
	};
	if (differences.length > 0) {
		return failure(
			"import.differences",
			`${differences.length} ${differences.length === 1 ? "difference" : "differences"} between the source and what the import made of it.`,
			{
				hint: "Each difference names the record, the field, both values and the level that found it: bundle (the project against what the import makes of the source) or source (the source as the reader read it). Edits made after the import show here too.",
				details: { report: check },
			},
		);
	}
	return success(check);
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

/** The project's documents with a record ID, by that ID, each with its mount. */
async function readDocuments(
	content: ContentReader,
	project: ProjectDetail,
): Promise<Map<string, (Imported & { mount: string })[]>> {
	const { owner } = await collectDocuments(content, project, await resolveMounts(content, project));
	const byId = new Map<string, (Imported & { mount: string })[]>();
	for (const [path, { mount, file }] of owner) {
		const read = await readDocumentFile(content, project, mount.mount, file);
		if (read.kind !== "read" || read.document.frontmatter === null) continue;
		const id = read.document.frontmatter.id;
		if (typeof id !== "string") continue;
		byId.set(id, [
			...(byId.get(id) ?? []),
			{ path, mount: mount.mount.key, data: read.document.frontmatter, body: read.document.body },
		]);
	}
	return byId;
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
			typeof at === "object" && at !== null && !Array.isArray(at)
				? (at as Record<string, unknown>)[key]
				: undefined;
	}
	return typeof at === "object" && at !== null && !Array.isArray(at)
		? (at as Record<string, unknown>)
		: {};
}

function emptyAsAbsent(value: unknown): unknown {
	return value === null || (Array.isArray(value) && value.length === 0) ? undefined : value;
}

function str(value: unknown): string | null {
	return typeof value === "string" ? value : null;
}
