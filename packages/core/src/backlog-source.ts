import type { Diagnostic, ImportRecordKind } from "@shipfr/contracts";
import { parseSource, parseYamlFile } from "@shipfr/markdown";
import type { BacklogFile } from "./ports.ts";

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
	readonly statuses: readonly string[];
	readonly labels: readonly string[];
}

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
	{ prefix: "drafts/", kind: "draft", archived: false, deep: false },
	{ prefix: "milestones/", kind: "milestone", archived: false, deep: false },
	{ prefix: "docs/", kind: "document", archived: false, deep: true },
	{ prefix: "decisions/", kind: "decision", archived: false, deep: false },
];

export const CONFIG_FILE = "config.yml";

/** The kind of record a file of the source holds, by its folder; null outside the folders the import reads. */
export function kindOf(path: string): ImportRecordKind | null {
	return folderOf(path)?.kind ?? null;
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

/** Reads `config.yml`: its settings, and the five the import keeps (ADR 0017). */
export function readConfig(file: BacklogFile | undefined): ReadConfig {
	const problem = (message: string, diagnostics: readonly Diagnostic[] = []): ReadConfig => ({
		ok: false,
		problem: {
			kind: "config",
			path: CONFIG_FILE,
			record: null,
			diagnostics: [{ code: "import.source_invalid", severity: "error", message }, ...diagnostics],
		},
	});
	if (file === undefined) return problem(`The folder has no ${CONFIG_FILE}.`);
	const parsed = parseYamlFile(file.bytes);
	if (!parsed.ok) return problem(`${CONFIG_FILE} is not YAML ShipFR can read.`, parsed.diagnostics);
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
	if (statuses === null) return problem(`${CONFIG_FILE}: statuses must be a list of names.`);
	const labels = list("labels");
	if (labels === null) return problem(`${CONFIG_FILE}: labels must be a list of names.`);
	return {
		ok: true,
		config: {
			data,
			keys: Object.keys(data),
			projectName: text("project_name"),
			taskPrefix: text("task_prefix"),
			defaultStatus: text("default_status"),
			statuses,
			labels,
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
		if (folder === undefined || !file.path.endsWith(".md")) continue;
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
