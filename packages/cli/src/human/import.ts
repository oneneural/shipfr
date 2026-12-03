import type { BacklogImportReport, ImportRecordKind } from "@shipfr/contracts";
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

// Human output of `import backlog --dry-run` (ADR 0017): everything the plan holds, in the order a person checks it.

const KIND_LABEL: Readonly<Record<ImportRecordKind | "workflow" | "config", string>> = {
	task: "task",
	archived_task: "archived task",
	draft: "draft",
	milestone: "milestone",
	archived_milestone: "archived milestone",
	document: "document",
	decision: "decision",
	workflow: "workflow",
	config: "config",
};

/** `import backlog --dry-run`: the source and the target, counts, the mapping, what to check, then every file. */
export function importReport(report: BacklogImportReport, ctx: HumanContext): string {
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
					`${shown(report.source.project_name, "(no name)")}, task prefix ${shown(report.source.task_prefix, "(none)")}`,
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
		report.valid
			? style.ok("Every planned record passes ShipFR's checks.")
			: style.error(
					`${count(report.invalid.length, "record")} would be refused or invalid: fix ${report.invalid.length === 1 ? "it" : "them"} in the source and run the dry run again.`,
				),
	);
	return `${lines.join("\n")}\n`;
}

function indentLines(text: string): string {
	return text
		.split("\n")
		.map((line) => `  ${line}`)
		.join("\n");
}
