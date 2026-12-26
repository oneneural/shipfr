import type { Diagnostic, ImportRecordKind } from "@shipfr/contracts";
import { parseSource, parseYamlFile } from "@shipfr/markdown";
import type { BacklogFile } from "./ports.ts";
import { isSingleLine } from "./values.ts";

/**
 * A Backlog.md folder as the import reads it (ADR 0017): `config.yml` and one record per Markdown file of the folders
 * it reads, each with its frontmatter, its keys in the order written and its body. Nothing here decides the mapping.
 */

/** One Backlog.md record: a task, draft, milestone, document or decision file. */
export interface SourceRecord {
	readonly kind: ImportRecordKind;
	/** Relative to the source folder. */
	readonly path: string;
	/** The `id` as written, trimmed. */
	readonly id: string;
	readonly title: string;
	readonly data: Readonly<Record<string, unknown>>;
	/** The top-level keys in the order written. */
	readonly keys: readonly string[];
	readonly body: string;
	/** The 1-based line of the file the body starts on. */
	readonly bodyLine: number;
	/** Archived (`archive/tasks/`, `archive/drafts/`, `archive/milestones/`). */
	readonly archived: boolean;
}

/** A file the import can't read as a record (`import.source_invalid`). */
export interface SourceProblem {
	readonly kind: ImportRecordKind | "config";
	readonly path: string;
	/** The `id`, when one could be read. */
	readonly record: string | null;
	readonly diagnostics: readonly Diagnostic[];
}

export interface BacklogConfig {
	readonly data: Readonly<Record<string, unknown>>;
	/** The top-level keys in file order. */
	readonly keys: readonly string[];
	readonly projectName: string | null;
	readonly taskPrefix: string | null;
	readonly defaultStatus: string | null;
	/** Backlog.md 1.57's `backlog_directory`: the records' folder, relative to the project's root. */
	readonly backlogDirectory: string | null;
	readonly statuses: readonly string[];
	readonly labels: readonly string[];
	/**
	 * The project-wide Definition of Done (`definition_of_done`, Backlog.md 1.57), when it is a list of one-line
	 * strings a workflow file can hold; empty otherwise. The setting itself is kept as written either way.
	 */
	readonly definitionOfDone: readonly string[];
}

/** Backlog.md's folder of finished tasks. */
export const COMPLETED_FOLDER = "completed/";

/** Which folder a file is in, and what its records are. `docs/` is read with its subfolders. */
const FOLDERS: readonly {
	readonly prefix: string;
	readonly kind: ImportRecordKind;
	readonly archived: boolean;
	readonly deep: boolean;
}[] = [
	{ prefix: "archive/tasks/", kind: "archived_task", archived: true, deep: false },
	{ prefix: "archive/drafts/", kind: "draft", archived: true, deep: false },
	{ prefix: "archive/milestones/", kind: "archived_milestone", archived: true, deep: false },
	{ prefix: "tasks/", kind: "task", archived: false, deep: false },
	// Where Backlog.md moves a finished task: a task like any other, with its own status (SHIP-582).
	{ prefix: COMPLETED_FOLDER, kind: "task", archived: false, deep: false },
	{ prefix: "drafts/", kind: "draft", archived: false, deep: false },
	{ prefix: "milestones/", kind: "milestone", archived: false, deep: false },
	{ prefix: "docs/", kind: "document", archived: false, deep: true },
	{ prefix: "decisions/", kind: "decision", archived: false, deep: false },
];

export const CONFIG_FILE = "config.yml";
/** Backlog.md 1.57's config, at the project's root beside the backlog folder (SHIP-290). */
export const ROOT_CONFIG_FILE = "backlog.config.yml";

/** The kind of record a file of the source holds, by its folder, or such a folder holds; null outside them. */
export function kindOf(path: string): ImportRecordKind | null {
	return (folderOf(path) ?? folderOf(`${path}/`))?.kind ?? null;
}

function folderOf(path: string): (typeof FOLDERS)[number] | undefined {
	return FOLDERS.find(
		({ prefix, deep }) =>
			path.startsWith(prefix) && (deep || !path.slice(prefix.length).includes("/")),
	);
}

/** The config the folder holds, or the problem that stops the import (`import.source_invalid`). */
export type ReadConfig =
	| { readonly ok: true; readonly config: BacklogConfig }
	| { readonly ok: false; readonly problem: SourceProblem };

/**
 * Reads the config, `config.yml` or Backlog.md 1.57's `backlog.config.yml` (`path`, as the reader names it): its
 * settings, and those the import keeps (ADR 0017).
 */
export function readConfig(file: BacklogFile | undefined, path = CONFIG_FILE): ReadConfig {
	const name = path.slice(path.lastIndexOf("/") + 1);
	const problem = (message: string, diagnostics: readonly Diagnostic[] = []): ReadConfig => ({
		ok: false,
		problem: {
			kind: "config",
			path,
			record: null,
			diagnostics: [{ code: "import.source_invalid", severity: "error", message }, ...diagnostics],
		},
	});
	if (file === undefined) return problem(`${name} was not read.`);
	const parsed = parseYamlFile(file.bytes);
	if (!parsed.ok) return problem(`${name} is not YAML ShipFR can read.`, parsed.diagnostics);
	const { data } = parsed;
	const text = (key: string): string | null => {
		const value = data[key];
		return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
	};
	const list = (key: string): string[] | null => {
		const value = data[key];
		if (value === undefined || value === null) return [];
		return Array.isArray(value) && value.every((item) => typeof item === "string")
			? value.map((item) => item.trim())
			: null;
	};
	const statuses = list("statuses");
	if (statuses === null) return problem(`${name}: statuses must be a list of names.`);
	const labels = list("labels");
	if (labels === null) return problem(`${name}: labels must be a list of names.`);
	return {
		ok: true,
		config: {
			data,
			keys: Object.keys(data),
			projectName: text("project_name"),
			taskPrefix: text("task_prefix"),
			defaultStatus: text("default_status"),
			backlogDirectory: text("backlog_directory"),
			statuses,
			labels,
			definitionOfDone: definitionOfDone(data.definition_of_done),
		},
	};
}

/** Reads every record file. A file that isn't a record (no frontmatter, bad YAML, no `id` or `title`) is a problem. */
export function readSourceRecords(files: readonly BacklogFile[]): {
	readonly records: SourceRecord[];
	readonly problems: SourceProblem[];
} {
	const records: SourceRecord[] = [];
	const problems: SourceProblem[] = [];
	for (const file of files) {
		const folder = folderOf(file.path);
		if (folder === undefined || !file.path.toLowerCase().endsWith(".md")) continue;
		const { kind, archived } = folder;
		const parsed = parseSource(file.bytes);
		if (!parsed.ok) {
			problems.push({
				kind,
				path: file.path,
				record: null,
				diagnostics: [
					{
						code: "import.source_invalid",
						severity: "error",
						message: `${file.path} can't be read as a Backlog.md record.`,
					},
					...parsed.diagnostics,
				],
			});
			continue;
		}
		const { data } = parsed;
		const id = typeof data.id === "string" ? data.id.trim() : null;
		const title = typeof data.title === "string" ? data.title.trim() : null;
		if (id === null || id === "" || title === null || title === "") {
			const missing = id === null || id === "" ? "id" : "title";
			problems.push({
				kind,
				path: file.path,
				record: id === null || id === "" ? null : id,
				diagnostics: [
					{
						code: "import.source_invalid",
						severity: "error",
						message: `${file.path} has no ${missing}${missing === "id" ? "" : " (a non-empty string)"}.`,
						key: missing,
						...(parsed.keyLines.get(missing) === undefined
							? {}
							: { line: parsed.keyLines.get(missing) as number }),
					},
				],
			});
			continue;
		}
		records.push({
			kind,
			path: file.path,
			id,
			title,
			data,
			keys: [...parsed.keyLines.keys()],
			body: parsed.body,
			bodyLine: parsed.bodyLine,
			archived,
		});
	}
	return { records, problems };
}

/** The items of `definition_of_done` when every one is a non-empty string on one line, as a workflow file needs. */
function definitionOfDone(value: unknown): readonly string[] {
	if (!Array.isArray(value)) return [];
	return value.every((item) => typeof item === "string" && isSingleLine(item))
		? (value as string[])
		: [];
}
