import type {
	BacklogCompletedAddition,
	BacklogImportApplied,
	BacklogImportCheck,
	BacklogImportReport,
	BacklogImportResult,
	BacklogSkippedEntry,
	BundleCheck,
	BundleImportApplied,
	BundleImportCheck,
	BundleImportInit,
	BundleImportReport,
	BundleImportResult,
	BundleRecordKind,
	ImportCheckKind,
	ImportConfigGap,
	ImportCountKind,
} from "@shipfr/contracts";
import {
	columns,
	commandPath,
	count,
	diagnosticLines,
	type HumanContext,
	labelled,
	shortRevision,
	shown,
	shWord,
	tilde,
} from "./format.ts";
import { printable } from "./plain.ts";

/** The readers of a file through `columns` or `paths` (SHIP-293.4), or of Markdown through `keys` (ADR 0034). */
type ImportFileReader = "csv" | "json" | "markdown";

/** How output names a file reader's source: `the CSV file`, `the Markdown source`. */
function sourceName(reader: ImportFileReader): string {
	return reader === "markdown" ? "the Markdown source" : `the ${reader.toUpperCase()} file`;
}

/** The config key a file reader's columns are under. */
function columnsKey(reader: ImportFileReader): "columns" | "paths" | "keys" {
	return reader === "csv" ? "columns" : reader === "json" ? "paths" : "keys";
}

// Human output of `import backlog-md` (ADR 0017) and `import bundle` (ADR 0019): the dry run's whole plan, in the order
// a person checks it; what the import wrote; and every difference the check found. `import bundle --init` says what it
// wrote and what is left to decide. A report printed before its error names the path given, so each is `printable`.

const KIND_LABEL: Readonly<Record<ImportCountKind | ImportCheckKind | "workflow", string>> = {
	issue: "issue",
	person: "person",
	comment: "comment",
	attachment: "attachment",
	task: "task",
	archived_task: "archived task",
	draft: "draft",
	milestone: "milestone",
	archived_milestone: "archived milestone",
	document: "document",
	decision: "decision",
	workflow: "workflow",
	config: "config",
	origin: "origin",
	file: "file",
};

/** What differs between the importers in what they print: the source's name and rows, and the command to run again. */
interface ImportView {
	/** The source as the sentences name it: `Backlog.md`, or the bundle's title. */
	readonly from: string;
	/** The source's rows under the heading. */
	readonly source: readonly (readonly [string, string])[];
	/** The workflow row when the import writes none. */
	readonly ownWorkflow: string;
	/** The status column's heading in the dry run. */
	readonly statusHead: string;
	/** Where an unresolved link is kept. */
	readonly kept: string;
	/** The flags `--apply` needs, from the dry run's report. */
	readonly apply: string;
	/** The import's sentence after the counts: the records it wrote, by kind. */
	readonly imported: (total: (...kinds: ImportCountKind[]) => number) => string;
	/** The check's sentence when nothing differs. */
	readonly equal: string;
	/** What the source holds that the import doesn't read, each with why (Backlog.md's; a file reader has its own row). */
	readonly unread: readonly BacklogSkippedEntry[];
	/** The command that runs a mode again for the same source and project, from any folder. */
	readonly again: (flags: string) => string;
}

function backlogView(result: BacklogImportResult, ctx: HumanContext, config = false): ImportView {
	return {
		from: "Backlog.md",
		source: [
			[
				"Source",
				`${tilde(result.source.folder, ctx.home)}  ${count(result.source.files, "file")}  ${shortRevision(result.source.revision)}`,
			],
			...(config && result.mode === "dry_run"
				? ([
						[
							"Backlog.md",
							`${shown(result.source.project_name, "(no name)")}, task prefix ${shown(result.source.task_prefix, "(none)")}, settings in ${result.source.config}`,
						],
					] as const)
				: []),
		],
		ownWorkflow: "the project's own (statuses mapped by label)",
		statusHead: "BACKLOG.MD",
		kept: "extensions.backlog",
		apply: `--apply --source-revision ${result.source.revision}`,
		imported: (total) =>
			`${count(total("task", "archived_task", "draft"), "issue")}, ${count(total("milestone", "archived_milestone"), "milestone")}, ${count(total("document"), "document")}, ${count(total("decision"), "decision")}`,
		equal: "every task, milestone, document and decision maps back to its source.",
		// A service that predates the list sends none.
		unread: result.source.skipped ?? [],
		again: (flags) => again(result, flags, ctx),
	};
}

function bundleView(
	result: Exclude<BundleImportResult, BundleImportInit> | BundleImportInit,
	ctx: HumanContext,
	reader: ImportFileReader | "bundle" = "bundle",
): ImportView {
	const source = result.source;
	const config = "config" in result ? result.config : null;
	return {
		from: source.title ?? source.name,
		source: [
			[
				"Source",
				`${tilde(source.path, ctx.home)}  ${count(source.lines, "line")}  ${shortRevision(source.revision)}`,
			],
			reader === "bundle"
				? [
						"Bundle",
						`${source.name}${source.converter === null ? "" : `, written by ${source.converter}`}${source.exported_at === null ? "" : ` on ${source.exported_at}`}`,
					]
				: ["Reader", `${reader}, through the config file's ${columnsKey(reader)}`],
			...(config === null
				? []
				: ([["Config", `${config.path}  ${shortRevision(config.revision)}`]] as const)),
			// Each entry of a Markdown source left unread (a symbolic link), in every mode, so none goes unnoticed.
			...(source.skipped === undefined || source.skipped.length === 0
				? []
				: ([
						[
							"Not read",
							ctx.style.warning(
								`${count(source.skipped.length, "entry", "entries")}: ${source.skipped.map((e) => `${e.path} (${e.reason})`).join(", ")}`,
							),
						],
					] as const)),
		],
		ownWorkflow: "the project's own (statuses mapped by the config file)",
		statusHead: "SOURCE",
		kept: "the extension",
		apply: `--apply --source-revision ${source.revision} --config-revision ${config?.revision ?? ""}`,
		// Comments as written: none with `comments: skip`, though the bundle counts them.
		imported: (total) =>
			`${count(total("issue"), "issue")}, ${count(total("milestone"), "milestone")}, ${count(total("document"), "document")}, ${count("files" in result ? result.files.filter((f) => f.kind === "comment").length : 0, "comment")}`,
		equal:
			reader === "bundle"
				? "every issue, milestone, document and comment is what the import makes of the bundle."
				: `every issue and milestone is what the import makes of ${sourceName(reader)}.`,
		unread: [],
		again: (flags) => {
			const name = config === null ? "" : config.path.slice(config.path.lastIndexOf("/") + 1, -3);
			return `shipfr import ${reader} ${commandPath(source.path, ctx.home)} --project ${projectWord(result.project, ctx)}${name === source.name || name === "" ? "" : ` --name ${shWord(name)}`} ${flags}`;
		},
	};
}

/** `import backlog-md`, whichever mode ran. */
export function importResult(given: BacklogImportResult, ctx: HumanContext): string {
	const result = printable(given);
	switch (result.mode) {
		case "dry_run":
			return result.completed === undefined
				? importReport(result, ctx, backlogView(result, ctx, true))
				: completedReport(result, result.completed, ctx);
		case "apply":
			return result.completed === undefined
				? importApplied(result, ctx, backlogView(result, ctx))
				: completedApplied(result, result.completed, ctx);
		default:
			return importCheck(result, ctx, backlogView(result, ctx));
	}
}

/** `--completed --dry-run`: only the finished tasks an import left out. What may be wrong comes before what it adds. */
function completedReport(
	report: BacklogImportReport,
	completed: BacklogCompletedAddition,
	ctx: HumanContext,
): string {
	const { style } = ctx;
	const view = backlogView(report, ctx);
	const table = (head: readonly string[], rows: readonly (readonly string[])[]): string[] =>
		columns([head, ...rows]).map((line, i) => `  ${i === 0 ? style.dim(line) : line}`);
	const section = (title: string, lines: readonly string[]): string[] =>
		lines.length === 0 ? [] : ["", style.bold(title), ...lines];
	const ids = new Map(report.ids.map((id) => [id.to, id.record]));
	const n = report.files.length;
	const unmapped = report.statuses.filter((s) => s.to === null).map((s) => s.from);
	const ready = report.valid && report.collisions.length === 0;
	const lines = [
		style.bold(
			`Dry run: finished tasks left out of ${shown(report.project.key, "(no key)")}'s import from Backlog.md. Nothing was written.`,
		),
		"",
		...labelled(
			[
				...view.source,
				[
					"Target",
					`${shown(report.project.key, "(no key)")}  ${shown(report.project.name, "(no name)")}  ${tilde(report.project.path, ctx.home)}`,
				],
			],
			style,
		),
		...(completed.source_changed
			? [
					"",
					style.warning(
						"The source changed since the import, so ShipFR can't tell whether that import read completed/. If it did, a task listed below was imported then and removed from the project since: adding it brings it back.",
					),
				]
			: []),
		...(completed.present > 0 && n > 0
			? [
					"",
					style.warning(
						`${count(completed.present, "task")} of completed/ ${completed.present === 1 ? "is" : "are"} in the project already. If you added the rest before and removed a task listed below since, adding it brings it back.`,
					),
				]
			: []),
		...(unmapped.length === 0
			? []
			: [
					"",
					style.error(
						`No state of the project's workflow has the label ${unmapped.map((s) => JSON.stringify(s)).join(", ")}, so nothing can be added.`,
					),
				]),
		...section(
			"Not brought in: another file of the source has the same ID",
			completed.left_out.length === 0
				? []
				: table(
						["TASK", "FILE", "ALSO IN"],
						completed.left_out.map((l) => [l.record, l.source, l.others.join(", ")]),
					),
		),
		...section(
			`To add (${n}), each with the status it has in Backlog.md`,
			n === 0
				? []
				: table(
						["TASK", "ID", "STATUS", "FILE"],
						report.files.map((f) => [
							ids.get(f.id ?? "") ?? "-",
							f.lossy.includes("renumbered")
								? style.warning(`${f.id} (its number is taken)`)
								: (f.id ?? "-"),
							f.status ?? "-",
							f.path,
						]),
					),
		),
		...section(
			"Unresolved links (kept in extensions.backlog)",
			report.unresolved.length === 0
				? []
				: table(
						["TASK", "FIELD", "VALUE"],
						report.unresolved.map((u) => [u.record, u.field, u.value]),
					),
		),
		...section(
			"In the way",
			report.collisions.length === 0
				? []
				: table(
						["PLANNED", "EXISTING"],
						report.collisions.map((c) => [c.path, c.existing]),
					),
		),
		...section(
			"Refused or invalid records",
			report.invalid.flatMap((r) => [
				`  ${style.error(shown(r.record, "(no id)"))}  ${r.source ?? r.path ?? ""}`,
				indentLines(diagnosticLines(r.diagnostics, ctx)),
			]),
		),
		...linkLines(completed, report.project, ctx, n > 0),
		"",
		...(n === 0 && ready
			? [style.ok("Every finished task that can be brought in is in the project: nothing to add.")]
			: ready
				? [
						"This writes no existing file and changes no issue's number.",
						`Add ${n === 1 ? "it" : "them"}: ${view.again(`--completed ${view.apply} --plan-revision ${report.plan_revision}`)}`,
					]
				: [style.error("Nothing can be added until what is named above is fixed.")]),
	];
	return `${lines.join("\n")}\n`;
}

/** `--completed --apply`: what was added, and the links left to a person. */
function completedApplied(
	applied: BacklogImportApplied,
	completed: BacklogCompletedAddition,
	ctx: HumanContext,
): string {
	const { style } = ctx;
	const view = backlogView(applied, ctx);
	const lines = [
		style.ok(
			`Added ${count(applied.written, "finished task")} from Backlog.md to ${shown(applied.project.key, "(no key)")}. No existing file was changed.`,
		),
		...applied.files.map((file) => `  ${file.path}`),
		...(completed.left_out.length === 0
			? []
			: [
					"",
					style.warning("Not brought in: another file of the source has the same ID"),
					...completed.left_out.map(
						(l) => `  ${l.record}  ${l.source}  (also ${l.others.join(", ")})`,
					),
				]),
		...linkLines(completed, applied.project, ctx, false),
		"",
		`Check the whole import: ${view.again("--verify")}`,
	];
	return `${lines.join("\n")}\n`;
}

/** The links from issues that were there to finished tasks, as the commands that make them: no issue is edited here. */
function linkLines(
	completed: BacklogCompletedAddition,
	project: BacklogImportReport["project"],
	ctx: HumanContext,
	later: boolean,
): string[] {
	if (completed.links.length === 0) return [];
	const { style } = ctx;
	const blockers = new Map<string, string[]>();
	const parents: string[] = [];
	const to = `--project ${projectWord(project, ctx)}`;
	for (const link of completed.links) {
		if (link.field === "parent") {
			parents.push(
				`shipfr issue edit ${shWord(link.issue)} --parent ${shWord(link.target_issue)} ${to}`,
			);
		} else blockers.set(link.issue, [...(blockers.get(link.issue) ?? []), link.target_issue]);
	}
	return [
		"",
		style.bold(
			`Links from existing issues (${completed.links.length}): no issue is edited, so make these yourself${later ? " once the tasks are added" : ""}`,
		),
		...parents.map((line) => `  ${line}`),
		...[...blockers].map(
			([issue, on]) => `  shipfr issue dep add ${shWord(issue)} ${on.map(shWord).join(" ")} ${to}`,
		),
	];
}

/** `import bundle`, or `import csv|json` (SHIP-293.4), whichever mode ran. */
export function bundleImportResult(
	given: BundleImportResult,
	ctx: HumanContext,
	reader: ImportFileReader | "bundle" = "bundle",
): string {
	const result = printable(given);
	switch (result.mode) {
		case "init":
			return bundleInit(result, ctx, reader);
		case "dry_run":
			return importReport(result, ctx, bundleView(result, ctx, reader));
		case "apply":
			return importApplied(result, ctx, bundleView(result, ctx, reader));
		default:
			return importCheck(result, ctx, bundleView(result, ctx, reader));
	}
}

/** `import bundle --init`: the file written (or found), and each value left to decide. */
function bundleInit(
	init: BundleImportInit,
	ctx: HumanContext,
	reader: ImportFileReader | "bundle",
): string {
	const { style } = ctx;
	const view = bundleView(init, ctx, reader);
	const source = reader === "bundle" ? "the bundle" : sourceName(reader);
	// A file's columns or paths, with what the config maps each to and a few values, shown here and never written.
	const fileColumns =
		init.columns === undefined
			? []
			: init.columns.length === 0
				? ["", `${style.bold("Keys")}  none`]
				: [
						"",
						style.bold(reader === "csv" ? "Columns" : reader === "json" ? "Paths" : "Keys"),
						...columns([
							[
								reader === "csv" ? "COLUMN" : reader === "json" ? "PATH" : "KEY",
								"MAPS TO",
								"RECORDS",
								"SAMPLES",
							],
							...init.columns.map((c) => [
								c.name,
								c.target === "?" ? style.warning("?") : c.target,
								String(c.records),
								c.samples.join(" | "),
							]),
						]).map((line, i) => `  ${i === 0 ? style.dim(line) : line}`),
					];
	const gaps = (title: string, list: readonly ImportConfigGap[]): string[] =>
		list.length === 0
			? []
			: [
					"",
					style.bold(title),
					...columns([
						["KEY", "VALUE", "RECORDS"],
						...list.map((g) => [g.key, g.value ?? "-", String(g.records)]),
					]).map((line, i) => `  ${i === 0 ? style.dim(line) : line}`),
				];
	const left = init.undecided.length + init.unmapped.length;
	const lines = [
		init.created
			? style.ok(
					`Wrote ${init.config.path} for ${view.from} into ${shown(init.project.key, "(no key)")}.`,
				)
			: style.bold(`${init.config.path} is there already; nothing was written.`),
		"",
		...labelled(
			[
				...view.source,
				[
					"Target",
					`${shown(init.project.key, "(no key)")}  ${shown(init.project.name, "(no name)")}  ${tilde(init.project.path, ctx.home)}`,
				],
			],
			style,
		),
		...fileColumns,
		...gaps('To decide (each "?" in the file)', init.undecided),
		...gaps(`In ${source}, mapped nowhere`, init.unmapped),
		...gaps(`In the config file, no longer in ${source}`, init.stale),
		"",
		left === 0
			? `Check the file, then run the dry run: ${view.again("--dry-run")}`
			: `Decide ${left === 1 ? "that value" : `those ${left} values`} in ${init.config.path}, then run the dry run: ${view.again("--dry-run")}`,
	];
	return `${lines.join("\n")}\n`;
}

/** The command that runs a mode again for the same source and project, from any folder. */
function again(
	result: Pick<BacklogImportResult, "project" | "source">,
	flags: string,
	ctx: HumanContext,
): string {
	return `shipfr import backlog-md ${commandPath(result.source.folder, ctx.home)} --project ${projectWord(result.project, ctx)} ${flags}`;
}

/** `--project`'s word: the key, or the project's folder where it has none. */
function projectWord(
	project: { readonly key: string | null; readonly path: string },
	ctx: HumanContext,
): string {
	return project.key === null ? commandPath(project.path, ctx.home) : shWord(project.key);
}

/** What the source holds that wasn't read: each entry, how much it holds and why; nothing when all of it was. */
function unreadLines(view: ImportView, ctx: HumanContext): string[] {
	const { style } = ctx;
	if (view.unread.length === 0) return [];
	return [
		"",
		style.bold(`Not read (${entries(view.unread.length)}): nothing of these is imported`),
		...columns([
			["ENTRY", "FILES", "MARKDOWN", "WHY"],
			...view.unread.map((entry) => [
				entry.path,
				entry.files === null ? "?" : String(entry.files),
				entry.markdown === null ? "?" : String(entry.markdown),
				entry.reason,
			]),
		]).map((line, i) => `  ${i === 0 ? style.dim(line) : style.warning(line)}`),
	];
}

function entries(n: number): string {
	return count(n, "entry", "entries");
}

/** The last word on what was left out, so that nobody deletes the source for a list further up. */
function unreadNote(view: ImportView, ctx: HumanContext): string[] {
	const n = view.unread.length;
	if (n === 0) return [];
	return [
		ctx.style.warning(
			`${entries(n)} of the source ${n === 1 ? "was" : "were"} not imported (Not read, above): keep what you need of ${n === 1 ? "it" : "them"} before you delete the source.`,
		),
	];
}

/** `--apply`: what was written, and how to check it. */
function importApplied(
	applied: BacklogImportApplied | BundleImportApplied,
	ctx: HumanContext,
	view: ImportView,
): string {
	const { style } = ctx;
	const total = (...kinds: ImportCountKind[]): number =>
		applied.counts.filter((c) => kinds.includes(c.kind)).reduce((n, c) => n + c.total, 0);
	const lines = [
		style.ok(
			`Imported from ${view.from} into ${shown(applied.project.key, "(no key)")}: ${view.imported(total)}.`,
		),
		"",
		...labelled(
			[
				...view.source,
				[
					"Target",
					`${shown(applied.project.key, "(no key)")}  ${shown(applied.project.name, "(no name)")}  ${tilde(applied.project.path, ctx.home)}`,
				],
				[
					"Workflow",
					applied.workflow === null
						? view.ownWorkflow
						: `wrote ${applied.workflow} and set it as the project's workflow`,
				],
				[
					"Written",
					applied.resumed
						? `${count(applied.written, "file")}, resuming the import started at ${applied.origin.started_at} (the other ${applied.files.length - applied.written} were there)`
						: count(applied.written, "file"),
				],
				["Finished", applied.origin.completed_at ?? "-"],
			],
			style,
		),
		...unreadLines(view, ctx),
		"",
		...unreadNote(view, ctx),
		`Check that nothing was lost: ${view.again("--verify")}`,
	];
	return `${lines.join("\n")}\n`;
}

/** `--verify`: what was compared, and every difference. */
function importCheck(
	check: BacklogImportCheck | BundleImportCheck,
	ctx: HumanContext,
	view: ImportView,
): string {
	const { style } = ctx;
	const value = (data: unknown): string => {
		const text =
			data === null || data === undefined
				? "-"
				: typeof data === "string"
					? data
					: JSON.stringify(data);
		return text.length > 60 ? `${text.slice(0, 57)}...` : text;
	};
	const lines = [
		style.bold(
			`Check: ${view.from} against ${shown(check.project.key, "(no key)")}. Nothing was written.`,
		),
		"",
		...labelled(
			[
				...view.source,
				[
					"Target",
					`${shown(check.project.key, "(no key)")}  ${shown(check.project.name, "(no name)")}  ${tilde(check.project.path, ctx.home)}`,
				],
				[
					"Levels",
					check.levels
						.map((level) =>
							level === "bundle"
								? "bundle (the project against what the import makes of the source)"
								: "source (the source as the reader read it, mapped back)",
						)
						.join(", "),
				],
				[
					"Imported",
					check.origin === null
						? style.warning("no import recorded")
						: `${shortRevision(check.origin.source_revision)}, ${check.origin.started_at} to ${check.origin.completed_at ?? style.warning("not finished")}`,
				],
			],
			style,
		),
		"",
		style.bold("Records"),
		...columns([
			["KIND", "COMPARED", "DIFFERING"],
			...check.counts
				.filter((c) => c.compared > 0)
				.map((c) => [KIND_LABEL[c.kind], String(c.compared), String(c.differing)]),
		]).map((line, i) => `  ${i === 0 ? style.dim(line) : line}`),
	];
	if (check.differences.length > 0) {
		lines.push(
			"",
			style.bold(`Differences (${check.differences.length})`),
			...columns([
				["LEVEL", "RECORD", "FIELD", "EXPECTED", "FOUND", "FILE"],
				...check.differences.map((d) => [
					d.level,
					d.record ?? KIND_LABEL[d.kind],
					d.line === undefined ? d.field : `${d.field}:${d.line}`,
					value(d.expected),
					value(d.actual),
					d.path ?? d.source ?? "-",
				]),
			]).map((line, i) => `  ${i === 0 ? style.dim(line) : line}`),
		);
	}
	lines.push(...unreadLines(view, ctx));
	const lossy = "lossy" in check ? (check.lossy ?? []) : [];
	for (const item of lossy) {
		lines.push(
			"",
			style.bold(`Not compared (${count(item.records, "entry", "entries")})`),
			`  ${item.message}`,
			...(item.values ?? []).map((value) => `  ${style.warning(value)}`),
		);
	}
	lines.push(
		"",
		check.equal
			? style.ok(`No differences: ${view.equal}`)
			: style.error(
					`${count(check.differences.length, "difference")}: each names the record, the field and both values.`,
				),
		...unreadNote(view, ctx),
	);
	return `${lines.join("\n")}\n`;
}

/** `--dry-run`: the source and the target, counts, the mapping, what to check, then every file. */
function importReport(
	report: BacklogImportReport | BundleImportReport,
	ctx: HumanContext,
	view: ImportView,
): string {
	const { style } = ctx;
	const section = (title: string, lines: readonly string[], none?: string): string[] =>
		lines.length === 0
			? none === undefined
				? []
				: ["", `${style.bold(title)}  ${style.dim(none)}`]
			: ["", style.bold(title), ...lines];
	const table = (head: readonly string[], rows: readonly (readonly string[])[]): string[] =>
		rows.length === 0
			? []
			: columns([head, ...rows]).map((line, i) => `  ${i === 0 ? style.dim(line) : line}`);

	const target = report.project;
	const held = report.target;
	// A project in use takes the import as additions only, with the plan's revision (ADR 0019 section 8).
	const inUse = held.issues + held.milestones + held.comments > 0;
	const lines = [
		style.bold(
			`Dry run: import from ${view.from} into ${shown(target.key, "(no key)")}. Nothing was written.`,
		),
		"",
		...labelled(
			[
				...view.source,
				[
					"Target",
					`${shown(target.key, "(no key)")}  ${shown(target.name, "(no name)")}  ${tilde(target.path, ctx.home)}  ${
						report.empty_target
							? "empty"
							: inUse
								? `in use: ${count(held.issues, "issue")}, ${count(held.milestones, "milestone")}, ${count(held.documents, "document")}, ${count(held.comments, "comment")} (the import adds records only)`
								: style.warning("not empty: the import needs an empty project")
					}`,
				],
				[
					"Workflow",
					report.workflow === null
						? view.ownWorkflow
						: `writes ${report.workflow} and sets it as the project's workflow`,
				],
			],
			style,
		),
	];

	lines.push(
		...section(
			"Records",
			table(
				["KIND", "COUNT", "BY STATUS"],
				report.counts
					.filter((c) => c.total > 0)
					.map((c) => [
						KIND_LABEL[c.kind],
						String(c.total),
						Object.entries(c.statuses)
							.map(([status, n]) => `${status} ${n}`)
							.join(", "),
					]),
			),
			"none",
		),
		...section(
			"Statuses",
			table(
				[view.statusHead, "STATE"],
				report.statuses.map((s) => [
					s.from,
					s.to ?? style.error("no state (import.unmapped_status)"),
				]),
			),
		),
		...section(
			"Fields",
			table(
				["KIND", view.statusHead, "SHIPFR", "RECORDS", "KEPT"],
				report.fields.map((f) => [f.kind, f.from, f.to, String(f.records), f.kept]),
			),
		),
		...section(
			"Not kept byte for byte",
			report.lossy.map(
				(l) =>
					`  ${l.item.padEnd(18)} ${count(l.records, "record").padEnd(12)} ${l.message}${l.values === undefined ? "" : ` (${someOf(l.values)})`}`,
			),
		),
		...unreadLines(view, ctx),
		...(inUse
			? section(
					"IDs (kept, or the project's next)",
					table(
						["KIND", "RECORD", "SOURCE", "SHIPFR"],
						report.ids.map((i) => [
							KIND_LABEL[i.kind],
							i.record,
							i.from,
							i.kept ? i.to : style.warning(`${i.to} (renumbered)`),
						]),
					),
					"none",
				)
			: []),
		...section(
			"Collisions with the project",
			table(
				["KIND", "VALUE", "PLANNED", "EXISTING"],
				report.collisions.map((c) => [c.kind.replace("_", " "), c.value, c.path, c.existing]),
			),
			"none",
		),
		...section(
			`Unresolved links (kept in ${view.kept})`,
			table(
				["RECORD", "FIELD", "VALUE"],
				report.unresolved.map((u) => [u.record, u.field, u.value]),
			),
			"none",
		),
		...section(
			"Workspace paths",
			table(
				["RECORD", "FIELD", "PATH", "IN THE PROJECT"],
				report.references.map((r) => [
					r.record,
					r.field,
					r.value,
					r.resolves ? `document ${r.document ?? ""}` : style.warning("not a document"),
				]),
			),
			"none",
		),
		...section(
			"Milestones whose issues are all finished (they import open; close them by hand)",
			report.finished_milestones.length === 0 ? [] : [`  ${report.finished_milestones.join(", ")}`],
		),
		...section(
			"Refused or invalid records",
			report.invalid.flatMap((r) => [
				`  ${style.error(shown(r.record, "(no id)"))}  ${KIND_LABEL[r.kind]}  ${r.source ?? r.path ?? ""}${r.path !== null && r.source !== null ? ` -> ${r.path}` : ""}`,
				indentLines(diagnosticLines(r.diagnostics, ctx)),
			]),
			"none",
		),
		...section(
			`Files (${report.files.length})`,
			table(
				["PATH", "UID", "STATUS", "MODIFIED"],
				report.files.map((f) => [f.path, f.uid ?? "-", f.status ?? "-", f.modified_at ?? "-"]),
			),
		),
		"",
		...unreadNote(view, ctx),
		...(report.valid
			? [
					style.ok("Every planned record passes ShipFR's checks."),
					...(report.collisions.length > 0
						? [
								style.error(
									`${count(report.collisions.length, "collision")} with the project: nothing can be imported until ${report.collisions.length === 1 ? "it is" : "they are"} resolved. A UID already in the project means these records were imported before under this namespace; another namespace in the config file makes new ones.`,
								),
							]
						: report.empty_target
							? [`Import it: ${view.again(view.apply)}`]
							: inUse
								? [
										`Import it: ${view.again(`${view.apply} --plan-revision ${report.plan_revision}`)}`,
									]
								: []),
				]
			: [
					style.error(
						`${count(report.invalid.length, "record")} would be refused or invalid: fix ${report.invalid.length === 1 ? "it" : "them"} in the source and run the dry run again.`,
					),
				]),
	);
	return `${lines.join("\n")}\n`;
}

function indentLines(text: string): string {
	return text
		.split("\n")
		.map((line) => `  ${line}`)
		.join("\n");
}

/** The most problems `import check` prints; `--json` has every one the check lists. */
const PROBLEMS_PRINTED = 50;

const RECORD_NOUN: Readonly<Record<BundleRecordKind, string>> = {
	issue: "issue",
	milestone: "milestone",
	document: "document",
	person: "person",
	comment: "comment",
	attachment: "attachment",
};

/** `import check`: what the bundle is, its records, and each problem by line (ADR 0019). */
export function bundleCheck(given: BundleCheck, ctx: HumanContext): string {
	const check = printable(given);
	const { style } = ctx;
	const { bundle, source } = check;
	const held = check.counts.filter((c) => c.records > 0);
	const about =
		source === null
			? []
			: [
					source.title,
					source.converter === undefined ? undefined : `converter ${source.converter}`,
					source.exported_at === undefined ? undefined : `exported ${source.exported_at}`,
				].filter((v): v is string => v !== undefined);
	const lines = [
		...labelled(
			[
				[
					"Bundle",
					`${tilde(bundle.path, ctx.home)}  ${count(bundle.lines, "line")}  ${count(bundle.files, "file")} in files/  ${shortRevision(bundle.revision)}`,
				],
				["Source", source === null ? "(no valid header)" : [source.name, ...about].join("  ")],
				[
					"Records",
					held.length === 0
						? "none"
						: held
								.map((c) =>
									count(c.records, RECORD_NOUN[c.kind], c.kind === "person" ? "people" : undefined),
								)
								.join(", "),
				],
			],
			style,
		),
	];
	if (check.problems.length > 0) {
		const shownProblems = check.problems.slice(0, PROBLEMS_PRINTED);
		const cut = (text: string): string => (text.length > 16 ? `${text.slice(0, 15)}…` : text);
		const rows = columns(
			shownProblems.map((p) => [
				`line ${p.line}`,
				p.kind ?? "-",
				p.record === null ? "-" : cut(p.record),
				"",
			]),
		);
		lines.push("");
		shownProblems.forEach((p, i) => {
			const paint = p.severity === "error" ? style.error : style.warning;
			lines.push(
				`${rows[i] ?? ""}  ${paint(p.severity.padEnd(7))}  ${p.message} ${style.dim(`(${p.code})`)}`,
			);
		});
		const more = check.errors + check.warnings - shownProblems.length;
		if (more > 0) {
			lines.push(
				style.dim(
					`and ${more} more; \`shipfr import check --json\` lists ${check.truncated ? `the first ${check.problems.length}` : "them all"}.`,
				),
			);
		}
	}
	lines.push("");
	lines.push(
		check.valid
			? style.ok(
					`The bundle matches the import bundle schema${check.warnings > 0 ? `, with ${count(check.warnings, "warning")}` : ""}. Nothing was written.`,
				)
			: style.bold(
					`${count(check.errors, "error")}, ${count(check.warnings, "warning")}. Nothing was written.`,
				),
	);
	return `${lines.join("\n")}\n`;
}

/** The most values one line of the report names; `--json` has every one. */
const VALUES_SHOWN = 10;

function someOf(values: readonly string[]): string {
	const more = values.length - VALUES_SHOWN;
	const named = values.slice(0, VALUES_SHOWN).join(", ");
	return more > 0 ? `${named}, and ${more} more (--json lists each)` : named;
}
