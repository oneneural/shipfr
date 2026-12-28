import type {
	CheckedFile,
	CheckedFileState,
	CheckProjectInput,
	Diagnostic,
	Outcome,
	ProjectCheck,
	ProjectCheckCounts,
	ProjectDetail,
	ProjectFileKind,
} from "@shipfr/contracts";
import { withCopies } from "./control-records.ts";
import {
	faultOf as ackFault,
	controlOfAck,
	isControlName,
	verifyAckFile,
	verifyControlFile,
} from "./controls.ts";
import { loadCycles, withCycleLinks } from "./cycles.ts";
import { targetOf } from "./dependencies.ts";
import { checkedDocument, documentWalk } from "./docs.ts";
import { loadEpics, withEpicLinks } from "./epics.ts";
import { loadExecutions } from "./executions.ts";
import { locate, type ReadSource, sortDiagnostics } from "./frontmatter-rules.ts";
import { IMPORTS_FOLDER } from "./import-config.ts";
import type { IssueFile } from "./issue-view.ts";
import { loadProjectIssues } from "./issues.ts";
import { unreadableDiagnostic } from "./limits.ts";
import { descriptorLinkedOut, folderFailure } from "./link-out.ts";
import { bodyLinkWarnings } from "./link-problems.ts";
import { resolveLinks } from "./links.ts";
import { loadMilestones, withMilestoneLinks } from "./milestones.ts";
import { readMounts } from "./mounts.ts";
import { caught, failure, success } from "./outcome.ts";
import type { RecordFile } from "./planning-records.ts";
import type {
	ContentReader,
	GitReader,
	IssueFolderRead,
	RegistryReader,
	ReviewSeals,
	ShipfrFilesReader,
	SourceRead,
} from "./ports.ts";
import { DESCRIPTOR_FILE, viewProject } from "./project-view.ts";
import { parseRecordId } from "./record-ids.ts";
import { duplicateLoop } from "./related-links.ts";
import { loadReleases, withReleaseLinks } from "./releases.ts";
import {
	judge as judgeRequest,
	requestOfResolution,
	viewRequestFile,
	viewResolutionFile,
} from "./requests.ts";
import { viewReview } from "./reviews.ts";
import { resolveProject } from "./scope.ts";
import { suspectedInSource } from "./secret-writes.ts";
import { UNREAD_WHY } from "./unread.ts";
import { fileDiagnostics } from "./upgrade-rules.ts";
import { validateDescriptor } from "./validate-descriptor.ts";
import { validateWorkflow } from "./validate-workflow.ts";
import { loadViews } from "./views.ts";
import { readWorkflow } from "./workflow.ts";

// Every file of a project folder, judged as ShipFR's reads judge it (ADR 0037): what the conformance corpus compares
// and `shipfr project check` shows. It reads through the content reader's own calls, so a file is judged as `issue
// show`, `doc show` and the planning reads judge it, and it writes nothing: no registration, index or lock is used.

/** The folders the check lists through the `.shipfr/` listing, since no read lists them: workflows and import configs. */
const WORKFLOWS_FOLDER = ".shipfr/workflows/";
const IMPORTS_FOLDER_SLASH = `${IMPORTS_FOLDER}/`;

/** When an unregistered folder was "added": never, since the check registers nothing. */
const NEVER = "1970-01-01T00:00:00.000Z";

export interface ProjectCheckPorts {
	/** Every read the check makes of a file, under the rules every read follows (links, size, what is listed). */
	readonly content: ContentReader;
	/** The listing of `.shipfr/`, for the workflow and import config files, which no read lists. */
	readonly files: Pick<ShipfrFilesReader, "listShipfrFiles">;
	/** Checks a review's or a resolution's seal, as their reads do; it never makes a key. */
	readonly seals: Pick<ReviewSeals, "check">;
	/**
	 * With `git`, how `checkProject` finds the project of a folder with no descriptor of its own, as every command does:
	 * a registered worktree or a repository binding. Read only. None: the nearest descriptor alone (tests).
	 */
	readonly registry?: Pick<RegistryReader, "read">;
	readonly git?: GitReader;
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
		return folderFailure(".shipfr", root, listing);
	}
	for (const entry of listing.entries) {
		const workflow = nameIn(entry.path, WORKFLOWS_FOLDER);
		if (workflow !== null) {
			const file = await content.readWorkflowFile(root, workflow);
			if (file.kind !== "missing")
				add(entry.path, "workflow", workflowDiagnostics(entry.path, file));
		}
		const config = nameIn(entry.path, IMPORTS_FOLDER_SLASH);
		if (config !== null) {
			const file = await content.readImportConfig(root, config);
			if (file.kind !== "missing")
				add(entry.path, "import", fileDiagnostics(entry.path, file, project) ?? []);
		}
	}

	const records = await recordFiles(ports, project);
	if (!records.ok) return records;
	for (const file of records.value) add(file.path, file.kind, file.diagnostics);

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
		if (document.kind === "unread") {
			add(path, "document", [unreadableDiagnostic(path, { message: UNREAD_WHY })]);
			continue;
		}
		const shown = await checkedDocument(content, project, document.document, walk);
		const decision = parseRecordId(shown.id ?? "")?.series === "decision";
		add(path, decision ? "decision" : "document", shown.diagnostics);
	}

	checked.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
	return success({ root, files: checked, counts: countsOf(checked) });
}

/**
 * `shipfr project check` (ADR 0037, call 3): with `path`, exactly that folder. Without it, the project the current
 * folder is in, as every command finds it: the nearest folder at or above `cwd` that holds `.shipfr/project.md`,
 * registered or not; in none, the registered project a worktree of its repository or a repository binding reaches
 * (with `registry` and `git`). Nothing is written. `invalid_input` when `path` is no folder, `not_found.project` when
 * no descriptor is found.
 */
export async function checkProject(
	ports: ProjectCheckPorts,
	input: CheckProjectInput,
): Promise<Outcome<ProjectCheck>> {
	try {
		return await checkAsked(ports, input);
	} catch (error) {
		// A port's failure (a folder that can't be read) is its error, as for every read; anything else is internal.
		return caught(error);
	}
}

async function checkAsked(
	ports: ProjectCheckPorts,
	input: CheckProjectInput,
): Promise<Outcome<ProjectCheck>> {
	const { content } = ports;
	const asked = input.path ?? ".";
	const folder = await content.resolveDirectory(input.cwd, asked);
	if (folder === null) {
		return failure("invalid_input", `There is no folder at ${asked}.`, {
			hint: "Give the folder that holds the project's .shipfr/ folder.",
			details: { path: asked },
		});
	}
	if (input.path !== undefined) return checkProjectFiles(ports, folder);
	// The folder's own descriptor decides, registered or not, as it does for every command (ADR 0016, call 3).
	const root = await content.findProjectRoot(folder);
	if (root !== null) return checkProjectFiles(ports, root);
	const reached = await reachedProject(ports, folder);
	if (reached !== null && !reached.ok) return reached;
	if (reached !== null) return checkProjectFiles(ports, reached.value);
	const linked = await descriptorLinkedOut<never>(content, folder, "not_found.project");
	if (linked !== null) return linked;
	return failure("not_found.project", `No ${DESCRIPTOR_FILE} at or above ${folder}.`, {
		hint: "Run it in a project's folder, or give the folder: `shipfr project check <folder>`.",
		details: { path: folder },
	});
}

/**
 * The folder of the registered project a folder with no descriptor reaches, as `resolveProject` finds it for every
 * command: another worktree of a registered checkout's repository, or a repository binding. Null when none does (or
 * no registry is given); an error only when the answer is ambiguous or the registry can't be read.
 */
async function reachedProject(
	ports: ProjectCheckPorts,
	folder: string,
): Promise<Outcome<string> | null> {
	const { content, registry, git } = ports;
	if (registry === undefined || git === undefined) return null;
	const { entries } = await registry.read();
	const projects = await Promise.all(entries.map((entry) => viewProject(content, entry, false)));
	const resolved = await resolveProject({ cwd: folder }, projects, content, git);
	if (resolved.ok) return success(resolved.value.path);
	return resolved.error.code === "scope.no_project" ? null : resolved;
}

/** The files in each state, and the diagnostics of each severity they have in all. */
function countsOf(files: readonly CheckedFile[]): ProjectCheckCounts {
	const severity = (name: Diagnostic["severity"]): number =>
		files.reduce((n, file) => n + file.diagnostics.filter((d) => d.severity === name).length, 0);
	const state = (name: CheckedFileState): number => files.filter((f) => f.state === name).length;
	return {
		files: files.length,
		valid: state("valid"),
		newer: state("newer"),
		invalid: state("invalid"),
		errors: severity("error"),
		warnings: severity("warning"),
		notes: severity("note"),
	};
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

/** The name of a `*.md` file directly in `folder` (which ends in `/`), or null for any other path. */
function nameIn(path: string, folder: string): string | null {
	if (!path.startsWith(folder)) return null;
	const name = path.slice(folder.length);
	return name.includes("/") || !name.endsWith(".md") ? null : name;
}

/** A record file of the project as the check reports it. */
interface RecordResult {
	readonly path: string;
	readonly kind: ProjectFileKind;
	readonly diagnostics: readonly Diagnostic[];
}

type FolderLister = (content: ContentReader, root: string) => Promise<IssueFolderRead>;
type FileReader = (content: ContentReader, root: string, name: string) => Promise<SourceRead>;

/** The record folders read one file at a time, each with its kind and the content reader's own list and read calls. */
const RECORD_FOLDERS: readonly (readonly [string, ProjectFileKind, FolderLister, FileReader])[] = [
	[
		".shipfr/comments",
		"comment",
		(c, r) => c.listCommentFiles(r),
		(c, r, n) => c.readCommentFile(r, n),
	],
	[
		".shipfr/reviews",
		"review",
		(c, r) => c.listReviewFiles(r),
		(c, r, n) => c.readReviewFile(r, n),
	],
	[
		".shipfr/evidence",
		"evidence",
		(c, r) => c.listEvidenceFiles(r),
		(c, r, n) => c.readEvidenceFile(r, n),
	],
	[
		".shipfr/git-links",
		"git-link",
		(c, r) => c.listGitLinkFiles(r),
		(c, r, n) => c.readGitLinkFile(r, n),
	],
	[
		".shipfr/requests",
		"request",
		(c, r) => c.listRequestFiles(r),
		(c, r, n) => c.readRequestFile(r, n),
	],
	[
		".shipfr/controls",
		"control",
		(c, r) => c.listControlFiles(r),
		(c, r, n) => c.readControlFile(r, n),
	],
];

/**
 * Every record file of the project but the planning kinds, judged as its read judges it: each by its own rules
 * (`fileDiagnostics`), the seals of reviews, resolutions, controls and acknowledgements checked, a resolution with its request and an
 * acknowledgement with its control when the folder has them, and the executions with the rules that compare them.
 * `io.failure` when a record folder can't be listed, as for the reads.
 */
async function recordFiles(
	ports: ProjectCheckPorts,
	project: ProjectDetail,
): Promise<Outcome<RecordResult[]>> {
	const { content, seals } = ports;
	const root = project.path;
	const found: RecordResult[] = [];
	for (const [folder, kind, list, readFile] of RECORD_FOLDERS) {
		const listed = await list(content, root);
		if (listed.kind === "unreadable") {
			return folderFailure(folder, root, listed);
		}
		// Every file of the folder read at once, as the reads read theirs; one removed meanwhile is gone, not a problem.
		const all = await Promise.all(
			listed.names.map(async (name) => [name, await readFile(content, root, name)] as const),
		);
		const reads = new Map<string, Exclude<SourceRead, { kind: "missing" }>>();
		for (const [name, read] of all) if (read.kind !== "missing") reads.set(name, read);
		// Together, since a copy is told from the first only beside it (ADR 0030).
		const controls = new Map(
			withCopies(
				kind !== "control"
					? []
					: await Promise.all(
							[...reads]
								.filter(([name]) => isControlName(name))
								.map(([name, read]) => verifyControlFile(name, read, project, seals)),
						),
			).map((control) => [control.name, control]),
		);
		for (const [name, read] of reads) {
			const path = `${folder}/${name}`;
			if (kind === "review") {
				found.push({
					path,
					kind,
					diagnostics: (await viewReview(name, read, project, seals)).diagnostics,
				});
				continue;
			}
			if (kind === "request") {
				const asked = requestOfResolution(name);
				if (asked === null) {
					found.push({ path, kind, diagnostics: viewRequestFile(name, read, project).diagnostics });
					continue;
				}
				const requestRead = reads.get(asked);
				const request =
					requestRead === undefined ? undefined : viewRequestFile(asked, requestRead, project);
				const resolution = await viewResolutionFile(name, read, project, seals, request);
				// With its request, the resolution is shown as `request show` shows it: its notes and changed warning.
				const shown =
					request === undefined
						? resolution.diagnostics
						: (judgeRequest({ request, resolution }).resolution?.diagnostics ??
							resolution.diagnostics);
				found.push({ path, kind: "request-resolution", diagnostics: shown });
				continue;
			}
			const control = controls.get(name);
			if (kind === "control" && control !== undefined) {
				found.push({ path, kind, diagnostics: control.diagnostics });
				continue;
			}
			if (kind === "control") {
				const ack = await verifyAckFile(name, read, project, seals);
				const asked = controlOfAck(name);
				const answered = asked === null ? undefined : controls.get(asked);
				const fault = answered === undefined ? null : ackFault(answered, ack);
				const note: Diagnostic[] =
					fault === null ? [] : [{ code: "control.ack_ignored", severity: "note", message: fault }];
				found.push({ path, kind: "control-ack", diagnostics: [...ack.diagnostics, ...note] });
				continue;
			}
			found.push({ path, kind, diagnostics: fileDiagnostics(path, read, project) ?? [] });
		}
	}
	const executions = await loadExecutions(content, root, project);
	if (!executions.ok) return executions;
	for (const file of executions.value) {
		found.push({ path: file.file, kind: "execution", diagnostics: file.diagnostics });
	}
	return success(found);
}

/** Valid with no error but `workflow.invalid` (about the project, not its file); newer with a newer `schema_version`. */
function stateOf(diagnostics: readonly Diagnostic[]): CheckedFileState {
	if (diagnostics.some((d) => d.severity === "error" && d.code !== "workflow.invalid")) {
		return "invalid";
	}
	return diagnostics.some((d) => d.code === "schema.unsupported") ? "newer" : "valid";
}
