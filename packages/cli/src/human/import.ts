import type {
	BacklogImportApplied,
	BacklogImportCheck,
	BacklogImportReport,
	BacklogImportResult,
	BundleCheck,
	BundleRecordKind,
	ImportCheckKind,
	ImportRecordKind,
} from "@shipfr/contracts";
import {
	columns,
	count,
	diagnosticLines,
	type HumanContext,
	labelled,
	shortRevision,
	shown,
	tilde,
} from "./format.ts";

// Human output of `import backlog-md` (ADR 0017): the dry run's whole plan, in the order a person checks it; what the
// import wrote; and every difference the check found.

const KIND_LABEL: Readonly<Record<ImportRecordKind | ImportCheckKind | "workflow", string>> = {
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
};

/** `import backlog-md`, whichever mode ran. */
export function importResult(result: BacklogImportResult, ctx: HumanContext): string {
	switch (result.mode) {
		case "dry_run":
			return importReport(result, ctx);
		case "apply":
			return importApplied(result, ctx);
		default:
			return importCheck(result, ctx);
	}
}

/** The command that runs a mode again for the same source and project, from any folder. */
function again(
	result: Pick<BacklogImportResult, "project" | "source">,
	flags: string,
	ctx: HumanContext,
): string {
	const folder = tilde(result.source.folder, ctx.home);
	const project = result.project.key ?? tilde(result.project.path, ctx.home);
	return `shipfr import backlog-md ${quoted(folder)} --project ${quoted(project)} ${flags}`;
}

function quoted(value: string): string {
	return /^[\w@%+=:,./~-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
}

/** `import backlog-md --apply`: what was written, and how to check it. */
function importApplied(applied: BacklogImportApplied, ctx: HumanContext): string {
	const { style } = ctx;
	const total = (...kinds: ImportRecordKind[]): number =>
		applied.counts.filter((c) => kinds.includes(c.kind)).reduce((n, c) => n + c.total, 0);
	const lines = [
		style.ok(
			`Imported from Backlog.md into ${shown(applied.project.key, "(no key)")}: ${count(total("task", "archived_task", "draft"), "issue")}, ${count(total("milestone", "archived_milestone"), "milestone")}, ${count(total("document"), "document")}, ${count(total("decision"), "decision")}.`,
		),
		"",
		...labelled(
			[
				[
					"Source",
					`${tilde(applied.source.folder, ctx.home)}  ${count(applied.source.files, "file")}  ${shortRevision(applied.source.revision)}`,
				],
				[
					"Target",
					`${shown(applied.project.key, "(no key)")}  ${shown(applied.project.name, "(no name)")}  ${tilde(applied.project.path, ctx.home)}`,
				],
				[
					"Workflow",
					applied.workflow === null
						? "the project's own (statuses mapped by label)"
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
		"",
		`Check that nothing was lost: ${again(applied, "--verify", ctx)}`,
	];
	return `${lines.join("\n")}\n`;
}

/** `import backlog-md --verify`: what was compared, and every difference. */
function importCheck(check: BacklogImportCheck, ctx: HumanContext): string {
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
			`Check: Backlog.md against ${shown(check.project.key, "(no key)")}. Nothing was written.`,
		),
		"",
		...labelled(
			[
				[
					"Source",
					`${tilde(check.source.folder, ctx.home)}  ${count(check.source.files, "file")}  ${shortRevision(check.source.revision)}`,
				],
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
	lines.push(
		"",
		check.equal
			? style.ok(
					"No differences: every task, milestone, document and decision maps back to its source.",
				)
			: style.error(
					`${count(check.differences.length, "difference")}: each names the record, the field and both values.`,
				),
	);
	return `${lines.join("\n")}\n`;
}

/** `import backlog-md --dry-run`: the source and the target, counts, the mapping, what to check, then every file. */
function importReport(report: BacklogImportReport, ctx: HumanContext): string {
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
	const lines = [
		style.bold(
			`Dry run: import from Backlog.md into ${shown(target.key, "(no key)")}. Nothing was written.`,
		),
		"",
		...labelled(
			[
				[
					"Source",
					`${tilde(report.source.folder, ctx.home)}  ${count(report.source.files, "file")}  ${shortRevision(report.source.revision)}`,
				],
				[
					"Backlog.md",
					`${shown(report.source.project_name, "(no name)")}, task prefix ${shown(report.source.task_prefix, "(none)")}, settings in ${report.source.config}`,
				],
				[
					"Target",
					`${shown(target.key, "(no key)")}  ${shown(target.name, "(no name)")}  ${tilde(target.path, ctx.home)}  ${report.empty_target ? "empty" : style.warning("not empty: the import needs an empty project")}`,
				],
				[
					"Workflow",
					report.workflow === null
						? "the project's own (statuses mapped by label)"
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
				["BACKLOG.MD", "STATE"],
				report.statuses.map((s) => [
					s.from,
					s.to ?? style.error("no state (import.unmapped_status)"),
				]),
			),
		),
		...section(
			"Fields",
			table(
				["KIND", "BACKLOG.MD", "SHIPFR", "RECORDS", "KEPT"],
				report.fields.map((f) => [f.kind, f.from, f.to, String(f.records), f.kept]),
			),
		),
		...section(
			"Not kept byte for byte",
			report.lossy.map(
				(l) =>
					`  ${l.item.padEnd(18)} ${count(l.records, "record").padEnd(12)} ${l.message}${l.values === undefined ? "" : ` (${l.values.join(", ")})`}`,
			),
		),
		...section(
			"Collisions with the project",
			table(
				["KIND", "VALUE", "PLANNED", "EXISTING"],
				report.collisions.map((c) => [c.kind.replace("_", " "), c.value, c.path, c.existing]),
			),
			"none",
		),
		...section(
			"Unresolved links (kept in extensions.backlog)",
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
		...(report.valid
			? [
					style.ok("Every planned record passes ShipFR's checks."),
					...(report.empty_target && report.collisions.length === 0
						? [
								`Import it: ${again(report, `--apply --source-revision ${report.source.revision}`, ctx)}`,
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
export function bundleCheck(check: BundleCheck, ctx: HumanContext): string {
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
