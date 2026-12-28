import {
	type BacklogImportReport,
	COMMENTS_FOLDER,
	type ImportBacklogInput,
	type Outcome,
	type ProjectDetail,
} from "@shipfr/contracts";
import { type BacklogBundle, readBacklogBundle } from "./backlog-md-reader.ts";
import {
	type BacklogConfig,
	CONFIG_FILE,
	kindOf,
	ROOT_CONFIG_FILE,
	readConfig,
	readSourceRecords,
	type SourceProblem,
	type SourceRecord,
} from "./backlog-source.ts";
import { readRecords } from "./docs.ts";
import { placeDocuments } from "./import-documents.ts";
import {
	generatedWorkflowName,
	type ImportPlan,
	type ImportTarget,
	planBundleImport,
	type ReadBundle,
	type ReportSource,
} from "./import-plan.ts";
import { loadIssues } from "./issues.ts";
import { documentBytes } from "./limits.ts";
import { LINK_OUT_WAYS_ON, saysLinkOut } from "./link-out.ts";
import { loadMilestones } from "./milestones.ts";
import { failure, success } from "./outcome.ts";
import type { BacklogFolderRead, BacklogReader, ContentReader, Ports } from "./ports.ts";
import { readWorkflow } from "./workflow.ts";
import { checkProjectReadable } from "./writable.ts";

/** What a dry run needs to say of a secret what the import would (ADR 0033): the call's policy and live credentials. */
export type SecretReaders = Pick<Ports, "secrets" | "credentials">;

export interface ImportReaders extends SecretReaders {
	readonly content: ContentReader;
	readonly backlog: BacklogReader;
}

/** A Backlog.md folder read into its bundle, and the project it goes into, as both are now. */
export interface BacklogImportRead {
	readonly read: BacklogBundle;
	/** The project as the plan was made against it. */
	readonly target: ImportTarget;
	/** The source's revision as an import that didn't read `completed/` recorded it (SHIP-582); null when it is the same. */
	readonly revisionWithoutCompleted: string | null;
}

/** A plan, with the bundle it was made from (the check maps the bundle back to the source). */
export interface PlannedImport extends ImportPlan, BacklogImportRead {}

/**
 * Plans the Backlog.md import into a project (ADR 0019's pipeline): the `backlog-md` reader turns the folder into
 * bundle records, then the shared planner maps and plans them against what the project holds now. Reads only: the
 * source through the Backlog.md reader, the project through the content reader; nothing is written to either.
 */
export async function planImport(
	readers: ImportReaders,
	project: ProjectDetail,
	input: Pick<ImportBacklogInput, "folder">,
	cwd: string,
): Promise<Outcome<PlannedImport>> {
	const read = await readImport(readers, project, input, cwd);
	if (!read.ok) return read;
	const { bundle } = read.value.read;
	const target = await askDocuments(readers.content, bundle, read.value.target);
	return success({ ...planBundleImport(bundle, target), ...read.value, target });
}

/** Reads what a plan is made from: the source, through the `backlog-md` reader, and the project. Writes nothing. */
export async function readImport(
	readers: ImportReaders,
	project: ProjectDetail,
	input: Pick<ImportBacklogInput, "folder">,
	cwd: string,
): Promise<Outcome<BacklogImportRead>> {
	const readable = checkProjectReadable(project);
	if (!readable.ok) return readable;
	if (project.key === null) {
		return failure(
			"invalid_input",
			`${project.path} has no project key, so it can't take issues.`,
			{
				details: { project: project.path },
			},
		);
	}
	const source = await readBacklogSource(readers.backlog, input, cwd);
	if (!source.ok) return source;
	const { read: folder, config, records, problems } = source.value;
	const read = readBacklogBundle({
		folder: folder.folder,
		revision: folder.revision,
		files: folder.files.length,
		skipped: folder.unread,
		configPath: folder.config,
		config,
		records,
		problems,
	});
	const target = await readTarget(readers.content, project, read.bundle.mapping.namespace);
	if (!target.ok) return target;
	return success({
		read,
		target: target.value,
		revisionWithoutCompleted: folder.revisionWithoutCompleted,
	});
}

/** The target with every document of the bundle asked for (`placeDocuments`), for a plan that is imported or shown. */
export async function askDocuments<S extends ReportSource>(
	content: ContentReader,
	bundle: ReadBundle<S>,
	target: ImportTarget,
): Promise<ImportTarget> {
	return {
		...target,
		placed: await placeDocuments(content, bundle, target),
		documentMax: documentBytes(content),
	};
}

/** What the project holds now, as the planner needs it. */
export async function readTarget(
	content: ContentReader,
	project: ProjectDetail,
	namespace: string,
): Promise<Outcome<ImportTarget>> {
	const issues = await loadIssues(content, project);
	if (!issues.ok) return issues;
	const milestones = await loadMilestones(content, project);
	if (!milestones.ok) return milestones;
	const workflow = await readWorkflow(content, project);
	const documents = await readRecords(content, project);
	const descriptor = await content.readDescriptor(project.path);
	const extensions =
		descriptor.kind === "read" && descriptor.source.ok ? descriptor.source.data.extensions : null;
	const hasOrigin =
		typeof extensions === "object" &&
		extensions !== null &&
		Object.hasOwn(extensions as object, namespace);
	const comments: { path: string; uid: string | null }[] = [];
	const listed = await content.listCommentFiles(project.path);
	if (listed.kind === "read") {
		for (const name of listed.names) {
			const read = await content.readCommentFile(project.path, name);
			const uid = read.kind === "read" && read.source.ok ? read.source.data.uid : null;
			comments.push({
				path: `${COMMENTS_FOLDER}/${name}`,
				uid: typeof uid === "string" ? uid : null,
			});
		}
	}
	const workflowName = generatedWorkflowName(project.key);
	const workflowRead = await content.readWorkflowFile(project.path, workflowName);
	return success({
		project,
		workflow: {
			setting: workflow.setting,
			states: workflow.definition?.states ?? null,
		},
		issues: issues.value.map((file) => ({
			id: typeof file.rawId === "string" ? file.rawId : file.detail.id,
			path: `.shipfr/issues/${file.name}`,
			uid: file.detail.uid,
			parent_uid: file.detail.parent_uid ?? null,
			blocked_by: file.detail.blocked_by,
		})),
		milestones: milestones.value.map((file) => ({
			id: typeof file.rawId === "string" ? file.rawId : file.fields.id,
			path: file.fields.file,
			uid: file.fields.uid,
		})),
		documents: { paths: new Set(documents.paths), ids: documents.ids },
		comments,
		workflowFileExists: (name) => name === workflowName && workflowRead.kind !== "missing",
		hasOrigin,
	});
}

/**
 * Why a plan can't be imported, as the dry run and the import both say it: `import.unmapped_status` or
 * `import.records_invalid`, with the whole report in `details.report`; null when it can.
 */
export function refusedPlan<T>(
	report: Pick<BacklogImportReport, "statuses" | "valid" | "invalid">,
): Outcome<T> | null {
	const unmapped = report.statuses.filter((s) => s.to === null).map((s) => s.from);
	if (unmapped.length > 0) {
		return failure(
			"import.unmapped_status",
			`${unmapped.length === 1 ? "The status" : "The statuses"} ${unmapped.map((s) => JSON.stringify(s)).join(", ")} ${unmapped.length === 1 ? "is" : "are"} no state of the workflow, so nothing can be imported.`,
			{
				hint: "Give the project a workflow with a state labelled as each status (write a workflow file and choose it with `shipfr workflow use <file>`), then run the dry run again.",
				details: { statuses: unmapped, report },
			},
		);
	}
	if (!report.valid) {
		return failure(
			"import.records_invalid",
			`${report.invalid.length} ${report.invalid.length === 1 ? "record" : "records"} would be refused or written invalid; nothing can be imported until ${report.invalid.length === 1 ? "it is" : "they are"} fixed.`,
			{
				hint: "Fix each record listed in the source, then run the dry run again.",
				details: { invalid: report.invalid, report },
			},
		);
	}
	return null;
}

/** The config can't be read (`import.source_invalid`), with its diagnostics. */
function configFailure(folder: string, path: string, problem: SourceProblem): Outcome<never> {
	const name = path.slice(path.lastIndexOf("/") + 1);
	return failure("import.source_invalid", `${name} of ${folder} can't be read.`, {
		hint: `Fix ${name} so Backlog.md itself reads it, then run the dry run again.`,
		details: { path, diagnostics: problem.diagnostics },
	});
}

/** The Backlog.md folder as the import reads it: the files, the config and the records, or why it can't. */
interface ReadBacklogSource {
	readonly read: Extract<BacklogFolderRead, { kind: "read" }>;
	readonly config: BacklogConfig;
	readonly records: readonly SourceRecord[];
	readonly problems: readonly SourceProblem[];
}

/** Reads the Backlog.md folder the input names (relative to `cwd`) through the reader; never writes it. */
async function readBacklogSource(
	backlog: BacklogReader,
	input: Pick<ImportBacklogInput, "folder">,
	cwd: string,
): Promise<Outcome<ReadBacklogSource>> {
	if (typeof input.folder !== "string" || input.folder.trim() === "") {
		return failure("invalid_input", "Give the Backlog.md folder to import, such as backlog.", {
			details: { field: "folder" },
		});
	}
	let read = await backlog.readBacklogFolder(cwd, input.folder);
	// A Backlog.md 1.57 project's root: its records are in the folder backlog.config.yml names (SHIP-290).
	if (read.kind === "root") {
		const root = readConfig(read.config, ROOT_CONFIG_FILE);
		if (!root.ok) return configFailure(read.folder, ROOT_CONFIG_FILE, root.problem);
		const named = root.config.backlogDirectory;
		let inside: BacklogFolderRead = { kind: "missing" };
		for (const folder of named === null ? ["backlog", ".backlog"] : [named]) {
			inside = await backlog.readBacklogFolder(read.folder, folder, { within: true });
			if (inside.kind !== "missing") break;
		}
		if (inside.kind === "unreadable") {
			return failure(
				"import.source_invalid",
				`${input.folder} can't be imported: its backlog folder can't be read: ${inside.message}.`,
				{
					hint: saysLinkOut(inside.message)
						? LINK_OUT_WAYS_ON
						: "Give the Backlog.md folder itself: the one holding tasks/ and the rest.",
					details: { path: input.folder, reason: "unreadable" },
				},
			);
		}
		if (inside.kind !== "read" || inside.config !== `../${ROOT_CONFIG_FILE}`) {
			return failure(
				"import.source_invalid",
				`${input.folder} can't be imported: its ${ROOT_CONFIG_FILE} names ${named === null ? "no backlog_directory, and it has no backlog folder" : `the backlog folder ${named}, which is not a folder beside it`}.`,
				{
					hint: "Give the Backlog.md folder itself: the one holding tasks/ and the rest.",
					details: { path: input.folder, reason: "no_backlog_directory" },
				},
			);
		}
		read = inside;
	}
	if (read.kind !== "read") {
		const why =
			read.kind === "missing"
				? "there is no folder there"
				: read.kind === "not_backlog"
					? `it holds no ${CONFIG_FILE} and there is no ${ROOT_CONFIG_FILE} beside it, so it is not a Backlog.md folder`
					: `it can't be read: ${read.message}`;
		return failure("import.source_invalid", `${input.folder} can't be imported: ${why}.`, {
			hint: `Give the Backlog.md folder itself: the one holding tasks/ and the rest, with ${CONFIG_FILE} inside or ${ROOT_CONFIG_FILE} beside it.`,
			details: { path: input.folder, reason: read.kind },
		});
	}
	const configPath = read.config;
	const configFile = read.files.find((file) => file.path === configPath);
	const skippedConfig = read.skipped.find((entry) => entry.path === configPath);
	if (configFile === undefined && skippedConfig !== undefined) {
		return failure(
			"import.source_invalid",
			`${input.folder} can't be imported: ${configPath} was not read: ${skippedConfig.reason}.`,
			{ details: { path: configPath, reason: "config_skipped" } },
		);
	}
	const config = readConfig(configFile, configPath);
	if (!config.ok) return configFailure(read.folder, configPath, config.problem);
	// backlog.config.yml beside the folder applies only when its backlog_directory, if any, is this folder.
	const directory = config.config.backlogDirectory?.replace(/^\.\//, "").replace(/\/+$/, "");
	const name =
		read.folder
			.split(/[\\/]/)
			.filter((part) => part !== "")
			.pop() ?? "";
	if (configPath !== CONFIG_FILE && directory !== undefined && directory !== name) {
		return failure(
			"import.source_invalid",
			`${input.folder} can't be imported: the ${ROOT_CONFIG_FILE} beside it names the backlog folder ${config.config.backlogDirectory}.`,
			{
				hint: `Give the folder ${ROOT_CONFIG_FILE} names, or the folder holding ${ROOT_CONFIG_FILE}.`,
				details: { path: input.folder, reason: "other_backlog_directory" },
			},
		);
	}
	const { records, problems } = readSourceRecords(read.files);
	// A file the reader left out (a symbolic link, too large, unreadable) is a record that can't be imported.
	for (const { path, reason } of read.skipped) {
		const kind = kindOf(path);
		if (kind === null) continue;
		problems.push({
			kind,
			path,
			record: null,
			diagnostics: [
				{
					code: "import.source_invalid",
					severity: "error",
					message: `${path} was not read: ${reason}.`,
				},
			],
		});
	}
	return success({ read, config: config.config, records, problems });
}
