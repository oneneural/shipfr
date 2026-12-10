import type {
	CheckedFile,
	CheckedFileState,
	Diagnostic,
	Outcome,
	ProjectCheck,
	ProjectDetail,
	ProjectFileKind,
} from "@shipfr/contracts";
import { loadCycles, withCycleLinks } from "./cycles.ts";
import { targetOf } from "./dependencies.ts";
import { checkedDocument, documentWalk } from "./docs.ts";
import { loadEpics, withEpicLinks } from "./epics.ts";
import { locate, type ReadSource, sortDiagnostics } from "./frontmatter-rules.ts";
import type { IssueFile } from "./issue-view.ts";
import { loadProjectIssues } from "./issues.ts";
import { unreadableDiagnostic } from "./limits.ts";
import { bodyLinkWarnings } from "./link-problems.ts";
import { resolveLinks } from "./links.ts";
import { loadMilestones, withMilestoneLinks } from "./milestones.ts";
import { readMounts } from "./mounts.ts";
import { failure, success } from "./outcome.ts";
import type { RecordFile } from "./planning-records.ts";
import type { ContentReader, ShipfrFilesReader, SourceRead } from "./ports.ts";
import { DESCRIPTOR_FILE, viewProject } from "./project-view.ts";
import { parseRecordId } from "./record-ids.ts";
import { duplicateLoop } from "./related-links.ts";
import { loadReleases, withReleaseLinks } from "./releases.ts";
import { suspectedInSource } from "./secret-writes.ts";
import { validateDescriptor } from "./validate-descriptor.ts";
import { validateWorkflow } from "./validate-workflow.ts";
import { loadViews } from "./views.ts";
import { readWorkflow } from "./workflow.ts";

// Every file of a project folder, judged as ShipFR's reads judge it (ADR 0037): what the conformance corpus compares
// and `shipfr project check` shows. It reads through the content reader's own calls, so a file is judged as `issue
// show`, `doc show` and the planning reads judge it, and it writes nothing: no registration, index or lock is used.

/** The folder of workflow files: the one folder the check lists through the `.shipfr/` listing. */
const WORKFLOWS_FOLDER = ".shipfr/workflows/";

/** When an unregistered folder was "added": never, since the check registers nothing. */
const NEVER = "1970-01-01T00:00:00.000Z";

export interface ProjectCheckPorts {
	/** Every read the check makes of a file, under the rules every read follows (links, size, what is listed). */
	readonly content: ContentReader;
	/** The listing of `.shipfr/`, for the workflow files, which no read lists. */
	readonly files: Pick<ShipfrFilesReader, "listShipfrFiles">;
}

/**
 * Every file of the project at `root` the format gives a kind, each with the diagnostics a read gives it: the
 * descriptor, issues, workflows, the planning records and the mounted documents. Issues are read with the descriptor's
 * `uid` as their home, and get on their file the warnings `issue show` gives about their links. `not_found.project`
 * when `root` has no descriptor.
 */
export async function checkProjectFiles(
	ports: ProjectCheckPorts,
	root: string,
): Promise<Outcome<ProjectCheck>> {
	const { content } = ports;
	const read = await content.readDescriptor(root);
	if (read.kind === "missing") {
		return failure("not_found.project", `There is no ${DESCRIPTOR_FILE} in ${root}.`, {
			hint: "Check a folder that holds a ShipFR project, or the project itself.",
			details: { path: root },
		});
	}
	const owner = await ownerOf(content, root, read);
	const { project } = owner;
	const checked: CheckedFile[] = [];
	// A record's `project_uid` is compared only with a descriptor `uid` that follows its own rule.
	const add = (path: string, kind: ProjectFileKind, diagnostics: readonly Diagnostic[]): void => {
		const kept = owner.owned
			? diagnostics
			: diagnostics.filter(
					(d) => d.code !== "validation.project_mismatch" || d.key !== "project_uid",
				);
		checked.push({ path, kind, state: stateOf(kept), diagnostics: sortDiagnostics(kept) });
	};

	const workflow = await readWorkflow(content, project);
	// `workflow.invalid` is about the project: given on the descriptor's line, and the workflow file's own on its file.
	const projectError = workflow.definition === null ? workflow.diagnostics.slice(0, 1) : [];
	add(DESCRIPTOR_FILE, "project", [...owner.diagnostics, ...projectError]);

	const listing = await ports.files.listShipfrFiles(root);
	if (listing.kind === "unreadable") {
		return failure("io.failure", `.shipfr at ${root} can't be read: ${listing.message}.`, {
			details: { path: root },
		});
	}
	for (const entry of listing.entries) {
		if (!entry.path.startsWith(WORKFLOWS_FOLDER)) continue;
		const name = entry.path.slice(WORKFLOWS_FOLDER.length);
		if (name.includes("/") || !name.endsWith(".md")) continue;
		const file = await content.readWorkflowFile(root, name);
		if (file.kind !== "missing") add(entry.path, "workflow", workflowDiagnostics(entry.path, file));
	}

	const issues = await loadProjectIssues(content, project, workflow);
	if (!issues.ok) return issues;
	const milestones = await loadMilestones(content, project);
	if (!milestones.ok) return milestones;
	const epics = await loadEpics(content, project);
	if (!epics.ok) return epics;
	const cycles = await loadCycles(content, project);
	if (!cycles.ok) return cycles;
	const releases = await loadReleases(content, project);
	if (!releases.ok) return releases;
	const views = await loadViews(content, project);
	if (!views.ok) return views;

	for (const file of milestones.value) add(file.fields.file, "milestone", file.diagnostics);
	for (const [kind, files] of [
		["epic", epics.value],
		["cycle", cycles.value],
		["release", releases.value],
		["view", views.value],
	] as const) {
		for (const file of files as readonly RecordFile<string>[]) {
			add(file.fields.file, kind, file.diagnostics);
		}
	}

	const linked = withReleaseLinks(
		withCycleLinks(
			withEpicLinks(withMilestoneLinks(issues.value.files, milestones.value), epics.value),
			cycles.value,
		),
		releases.value,
	);
	// One walk of the mounts for the whole check: each document is listed and read at most once.
	const walk = documentWalk(content, project);
	for (const file of linked) {
		const { detail } = file;
		const documents = await resolveLinks(
			content,
			project,
			detail.documents,
			file.keyLines.get("documents"),
		);
		const bodyLinks =
			detail.body === null
				? []
				: await bodyLinkWarnings(
						{ content },
						project,
						detail.body,
						"",
						(detail.body_line ?? 1) - 1,
						null,
						walk,
					);
		add(detail.file, "issue", [
			...detail.diagnostics,
			...documents.warnings,
			...bodyLinks,
			...(await entryWarnings(file, linked, project.uid)),
		]);
	}

	const { owner: listed } = await walk.documents();
	for (const [path, { mount, file }] of listed) {
		const document = await walk.read(path, mount.mount, file);
		// A listed file that is no document (too large, not text, gone meanwhile) has no kind: `doc list` skips it.
		if (document.kind === "skipped") continue;
		const shown = await checkedDocument(content, project, document.document, walk);
		const decision = parseRecordId(shown.id ?? "")?.series === "decision";
		add(path, decision ? "decision" : "document", shown.diagnostics);
	}

	checked.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
	return success({ files: checked });
}

/** The project the files are judged against, the descriptor's own diagnostics, and whether its `uid` can be compared. */
interface Owner {
	readonly project: ProjectDetail;
	readonly diagnostics: readonly Diagnostic[];
	readonly owned: boolean;
}

async function ownerOf(
	content: ContentReader,
	root: string,
	read: Exclude<SourceRead, { kind: "missing" }>,
): Promise<Owner> {
	if (read.kind === "unreadable") {
		return {
			project: unowned(root, null),
			diagnostics: [unreadableDiagnostic(DESCRIPTOR_FILE, read)],
			owned: false,
		};
	}
	const { source } = read;
	if (!source.ok)
		return { project: unowned(root, null), diagnostics: source.diagnostics, owned: false };
	const { uid } = source.data;
	if (typeof uid !== "string") {
		return {
			project: unowned(root, source),
			diagnostics: [
				...validateDescriptor(source).diagnostics,
				...suspectedInSource(DESCRIPTOR_FILE, source),
			],
			owned: false,
		};
	}
	// Read as a registered project is, with this folder and the descriptor's own `uid` as its entry.
	const project = await viewProject(content, { uid, path: root, added_at: NEVER }, false);
	return {
		project,
		diagnostics: project.diagnostics,
		owned: !project.diagnostics.some((d) => d.key === "uid" && d.severity === "error"),
	};
}

/** A project whose descriptor gives no `uid`: its mounts and key, as far as it can be read, and no UID of its own. */
function unowned(root: string, source: ReadSource | null): ProjectDetail {
	const data = source?.data ?? {};
	return {
		uid: "",
		key: typeof data.key === "string" ? data.key : null,
		name: null,
		path: root,
		added_at: NEVER,
		state: "invalid",
		diagnostics: [],
		issue_count: null,
		git: null,
		archived_at: null,
		description: null,
		created_at: null,
		overview: null,
		documentation:
			source === null
				? []
				: readMounts(data.documentation, source.keyLines.get("documentation")).mounts,
		repositories: [],
		descriptor: { file: DESCRIPTOR_FILE, revision: source?.revision ?? null },
	};
}

/** A workflow file judged on its own (ADR 0012): every workflow file by the same rules, the project's or not. */
function workflowDiagnostics(
	path: string,
	read: Exclude<SourceRead, { kind: "missing" }>,
): readonly Diagnostic[] {
	if (read.kind === "unreadable") return [unreadableDiagnostic(path, read)];
	return read.source.ok ? validateWorkflow(read.source).diagnostics : read.source.diagnostics;
}

/**
 * The warnings about an issue's own `related` and `duplicate_of` entries of this project (ADR 0031), on the key that
 * holds them: an entry that names no issue file, and a chain of duplicates that leads back to the issue. An entry for
 * another project gets none: whether it resolves depends on which projects a reader can read.
 */
async function entryWarnings(
	file: IssueFile,
	files: readonly IssueFile[],
	home: string,
): Promise<Diagnostic[]> {
	const at = locate(file);
	const uids = new Set(files.flatMap(({ detail }) => (detail.uid === null ? [] : [detail.uid])));
	const warnings: Diagnostic[] = [];
	const warned = new Set<string>();
	for (const entry of file.related ?? []) {
		const target = targetOf(entry, home);
		if (target.project !== home || uids.has(target.issue) || warned.has(target.issue)) continue;
		warned.add(target.issue);
		warnings.push({
			code: "link.related_unresolved",
			severity: "warning",
			message: `\`related\` lists ${target.issue}, which matches no issue in this project.`,
			...at("related"),
		});
	}
	const duplicate = file.duplicate ?? null;
	if (duplicate === null) return warnings;
	const target = targetOf(duplicate, home);
	if (target.project === home && !uids.has(target.issue)) {
		warnings.push({
			code: "link.duplicate_unresolved",
			severity: "warning",
			message: `\`duplicate_of\` is ${target.issue}, which matches no issue in this project.`,
			...at("duplicate_of"),
		});
	}
	const self = file.detail.uid;
	if (self !== null) {
		const loop = await duplicateLoop({ project: home, issue: self }, async ({ project, issue }) =>
			project === home ? files.find(({ detail }) => detail.uid === issue) : undefined,
		);
		if (loop !== null) {
			warnings.push({
				code: "link.duplicate_cycle",
				severity: "warning",
				message: `\`duplicate_of\` leads back to the issue: ${loop.join(" → ")}.`,
				...at("duplicate_of"),
			});
		}
	}
	return warnings;
}

/** Valid with no error but `workflow.invalid` (about the project, not its file); newer with a newer `schema_version`. */
function stateOf(diagnostics: readonly Diagnostic[]): CheckedFileState {
	if (diagnostics.some((d) => d.severity === "error" && d.code !== "workflow.invalid")) {
		return "invalid";
	}
	return diagnostics.some((d) => d.code === "schema.unsupported") ? "newer" : "valid";
}
