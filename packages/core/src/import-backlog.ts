import type {
	BacklogImportReport,
	ImportBacklogInput,
	Outcome,
	ProjectDetail,
} from "@shipfr/contracts";
import { type BacklogPlan, planBacklogImport } from "./backlog-plan.ts";
import {
	type BacklogConfig,
	CONFIG_FILE,
	kindOf,
	readConfig,
	readSourceRecords,
	type SourceProblem,
	type SourceRecord,
} from "./backlog-source.ts";
import { readRecords } from "./docs.ts";
import { loadIssues } from "./issues.ts";
import { loadMilestones } from "./milestones.ts";
import { failure, success } from "./outcome.ts";
import type { BacklogFolderRead, BacklogReader, ContentReader } from "./ports.ts";
import { readWorkflow } from "./workflow.ts";
import { checkProjectReadable } from "./writable.ts";

interface ImportReaders {
	readonly content: ContentReader;
	readonly backlog: BacklogReader;
}

/**
 * Plans the Backlog.md import into a project (ADR 0017) from what the source and the project hold now. Reads only:
 * the source through the Backlog.md reader, the project through the content reader; nothing is written to either.
 */
export async function planImport(
	readers: ImportReaders,
	project: ProjectDetail,
	input: Pick<ImportBacklogInput, "folder">,
	cwd: string,
): Promise<Outcome<BacklogPlan>> {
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
	const { read, config, records, problems } = source.value;

	const issues = await loadIssues(readers.content, project);
	if (!issues.ok) return issues;
	const milestones = await loadMilestones(readers.content, project);
	if (!milestones.ok) return milestones;
	const workflow = await readWorkflow(readers.content, project);
	const documents = await readRecords(readers.content, project);
	const descriptor = await readers.content.readDescriptor(project.path);
	const extensions =
		descriptor.kind === "read" && descriptor.source.ok ? descriptor.source.data.extensions : null;
	const hasOrigin =
		typeof extensions === "object" &&
		extensions !== null &&
		Object.hasOwn(extensions as object, "backlog");
	const workflowName = `${project.key.toLowerCase()}.md`;
	const workflowRead = await readers.content.readWorkflowFile(project.path, workflowName);

	const plan = planBacklogImport(
		{
			folder: read.folder,
			revision: read.revision,
			files: read.files.length,
			config,
			records,
			problems,
		},
		{
			project,
			workflow: {
				setting: workflow.setting,
				states: workflow.definition?.states ?? null,
			},
			issues: issues.value.map((file) => ({
				id: typeof file.rawId === "string" ? file.rawId : file.detail.id,
				path: `.shipfr/issues/${file.name}`,
			})),
			milestones: milestones.value.map((file) => ({
				id: typeof file.rawId === "string" ? file.rawId : file.fields.id,
				path: file.fields.file,
			})),
			documents: { paths: new Set(documents.paths), ids: documents.ids },
			workflowFileExists: (name) => name === workflowName && workflowRead.kind !== "missing",
			hasOrigin,
		},
	);
	return success(plan);
}

/**
 * The dry run (`shipfr import backlog <folder> --dry-run`): the plan's report, or `import.unmapped_status` or
 * `import.records_invalid` with the whole report in `details.report` when a record would be refused or invalid.
 */
export async function importBacklogDryRun(
	readers: ImportReaders,
	project: ProjectDetail,
	input: Omit<ImportBacklogInput, "scope">,
	cwd: string,
): Promise<Outcome<BacklogImportReport>> {
	const planned = await planImport(readers, project, input, cwd);
	if (!planned.ok) return planned;
	const { report, warnings } = planned.value;
	return refusedPlan<BacklogImportReport>(report) ?? success(report, warnings);
}

/**
 * Why a plan can't be imported, as the dry run and the import both say it: `import.unmapped_status` or
 * `import.records_invalid`, with the whole report in `details.report`; null when it can.
 */
export function refusedPlan<T>(report: BacklogImportReport): Outcome<T> | null {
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

/** The Backlog.md folder as the import reads it: the files, `config.yml` and the records, or why it can't. */
export interface ReadBacklogSource {
	readonly read: Extract<BacklogFolderRead, { kind: "read" }>;
	readonly config: BacklogConfig;
	readonly records: readonly SourceRecord[];
	readonly problems: readonly SourceProblem[];
}

/** Reads the Backlog.md folder the input names (relative to `cwd`) through the reader; never writes it. */
export async function readBacklogSource(
	backlog: BacklogReader,
	input: Pick<ImportBacklogInput, "folder">,
	cwd: string,
): Promise<Outcome<ReadBacklogSource>> {
	if (typeof input.folder !== "string" || input.folder.trim() === "") {
		return failure("invalid_input", "Give the Backlog.md folder to import, such as backlog.", {
			details: { field: "folder" },
		});
	}
	const read = await backlog.readBacklogFolder(cwd, input.folder);
	if (read.kind !== "read") {
		const why =
			read.kind === "missing"
				? "there is no folder there"
				: read.kind === "not_backlog"
					? `it holds no ${CONFIG_FILE}, so it is not a Backlog.md folder`
					: `it can't be read: ${read.message}`;
		return failure("import.source_invalid", `${input.folder} can't be imported: ${why}.`, {
			hint: "Give the Backlog.md folder itself: the one holding config.yml, tasks/ and the rest.",
			details: { path: input.folder, reason: read.kind },
		});
	}
	const config = readConfig(read.files.find((file) => file.path === CONFIG_FILE));
	if (!config.ok) {
		return failure("import.source_invalid", `${CONFIG_FILE} in ${read.folder} can't be read.`, {
			hint: "Fix config.yml so Backlog.md itself reads it, then run the dry run again.",
			details: { path: CONFIG_FILE, diagnostics: config.problem.diagnostics },
		});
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
