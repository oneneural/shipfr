import type {
	AddProjectResult,
	Diagnostic,
	ProjectDetail,
	ProjectList,
	ProjectState,
	ProjectSummary,
	ShipfrError,
	WorkspaceInfo,
} from "@shipfr/contracts";
import type { Style } from "./style.ts";

/** How human output is rendered: styling, and the home folder shown as `~`. */
export interface HumanContext {
	readonly style: Style;
	readonly home: string | undefined;
}

const STATE_LABEL: Readonly<Record<ProjectState, string>> = {
	ok: "",
	read_only: "read-only",
	invalid: "invalid",
	missing: "missing",
};

export function projectList({ projects }: ProjectList, ctx: HumanContext): string {
	const { style } = ctx;
	if (projects.length === 0) {
		return "No projects registered yet.\nRun `shipfr project add` in a project folder to register it.\n";
	}
	const rows = projects.map((p) => [
		shown(p.key, "-"),
		shown(p.name, "-"),
		tilde(p.path, ctx.home),
		STATE_LABEL[p.state],
	]);
	const table = columns([["KEY", "NAME", "PATH", ""], ...rows]).map((line, index) => {
		if (index === 0) return style.dim(line);
		const project = projects[index - 1];
		return project !== undefined && project.state !== "ok" ? style.warning(line) : line;
	});
	const troubled = projects.filter((p) => p.diagnostics.some((d) => d.severity !== "note"));
	const summary = `${count(projects.length, "project")}${troubled.length > 0 ? `, ${troubled.length} with problems` : ""}`;
	const problems = projects
		.filter((p) => p.diagnostics.length > 0)
		.map((p) => `${style.bold(heading(p, ctx))}\n${diagnosticLines(p.diagnostics, ctx)}`);
	return [
		table.join("\n"),
		"",
		style.dim(summary),
		...(problems.length > 0 ? ["", ...problems] : []),
		"",
	].join("\n");
}

export function projectDetail(project: ProjectDetail, ctx: HumanContext): string {
	const { style } = ctx;
	const revision = project.descriptor.revision;
	const fields: [string, string][] = [
		["Path", tilde(project.path, ctx.home)],
		["UID", project.uid],
		["State", project.state === "ok" ? "ok" : STATE_LABEL[project.state]],
		["Added", project.added_at],
		...(project.created_at === null ? [] : [["Created", project.created_at] as [string, string]]),
		...(project.description === null
			? []
			: [["Description", project.description] as [string, string]]),
		[
			"Descriptor",
			`${project.descriptor.file}${revision === null ? "" : `  ${shortRevision(revision)}`}`,
		],
	];
	const lines = [style.bold(title(project)), ...labelled(fields, style)];
	if (project.diagnostics.length > 0) {
		lines.push("", style.bold("Problems"), diagnosticLines(project.diagnostics, ctx));
	}
	const overview = project.overview?.trim() ?? "";
	if (overview !== "") lines.push("", style.bold("Overview"), indent(overview));
	return `${lines.join("\n")}\n`;
}

export function addResult({ outcome, project }: AddProjectResult, ctx: HumanContext): string {
	const { style } = ctx;
	const path = tilde(project.path, ctx.home);
	const name = style.bold(title(project));
	switch (outcome) {
		case "initialized":
			return `${style.ok("Created")} ${path}/${project.descriptor.file} and registered ${name}\n${labelled([["UID", project.uid]], style).join("\n")}\n`;
		case "registered":
			return `${style.ok("Registered")} ${name}\n${labelled(
				[
					["Path", path],
					["UID", project.uid],
					...(project.state === "read_only"
						? [["State", "read-only: a newer schema, never written by this ShipFR"] as const]
						: []),
				],
				style,
			).join("\n")}\n`;
		case "already_registered":
			return `${name} is already registered at ${path}. Nothing changed.\n`;
	}
}

export function workspace(info: WorkspaceInfo, ctx: HumanContext): string {
	const registry = tilde(info.registry_path, ctx.home);
	return `${labelled(
		[
			["Data folder", tilde(info.data_folder, ctx.home)],
			[
				"Registry",
				info.registry_exists
					? registry
					: `${registry} ${ctx.style.dim("(not created yet: the first `shipfr project add` creates it)")}`,
			],
			["Projects", String(info.project_count)],
		],
		ctx.style,
	).join("\n")}\n`;
}

export function failure(error: ShipfrError, ctx: HumanContext): string {
	const { style } = ctx;
	const lines = [`${style.error("error:")} ${error.message} ${style.dim(`(${error.code})`)}`];
	const diagnostics = error.details?.diagnostics;
	if (Array.isArray(diagnostics) && diagnostics.length > 0) {
		lines.push(diagnosticLines(diagnostics as Diagnostic[], ctx));
	}
	const candidates = error.details?.candidates;
	if (Array.isArray(candidates)) {
		lines.push(
			...columns(
				(candidates as Pick<ProjectSummary, "key" | "name" | "path" | "uid">[]).map((c) => [
					shown(c.key, "-"),
					shown(c.name, "-"),
					tilde(c.path, ctx.home),
					c.uid,
				]),
			).map((line) => `  ${line}`),
		);
	}
	if (error.hint !== undefined) lines.push(`${style.dim("hint:")} ${error.hint}`);
	return `${lines.join("\n")}\n`;
}

export function warnings(list: readonly Diagnostic[], ctx: HumanContext): string {
	return list
		.map((d) => `${ctx.style.warning("warning:")} ${d.message} ${ctx.style.dim(`(${d.code})`)}\n`)
		.join("");
}

/** One line per diagnostic: severity, line, message and code, indented under its file or project. */
function diagnosticLines(diagnostics: readonly Diagnostic[], ctx: HumanContext): string {
	const { style } = ctx;
	return diagnostics
		.map((d) => {
			const severity = d.severity.padEnd(7);
			const painted =
				d.severity === "error"
					? style.error(severity)
					: d.severity === "warning"
						? style.warning(severity)
						: style.dim(severity);
			const where = (d.line === undefined ? "" : `line ${d.line}`).padEnd(8);
			return `  ${painted} ${where} ${d.message} ${style.dim(`(${d.code})`)}`;
		})
		.join("\n");
}

function title(project: Pick<ProjectSummary, "key" | "name">): string {
	return `${shown(project.key, "(no key)")}  ${shown(project.name, "(no name)")}`;
}

function heading(project: ProjectSummary, ctx: HumanContext): string {
	const path = tilde(project.path, ctx.home);
	return project.key === null ? path : `${project.key}  ${path}`;
}

function labelled(fields: readonly (readonly [string, string])[], style: Style): string[] {
	const width = Math.max(...fields.map(([label]) => label.length));
	return fields.map(([label, value]) => `${style.dim(label.padEnd(width))}  ${value}`);
}

/** Left-aligned columns two spaces apart, without trailing spaces. */
function columns(rows: readonly (readonly string[])[]): string[] {
	const widths: number[] = [];
	for (const row of rows) {
		row.forEach((cell, i) => {
			widths[i] = Math.max(widths[i] ?? 0, cell.length);
		});
	}
	return rows.map((row) =>
		row
			.map((cell, i) => (i === row.length - 1 ? cell : cell.padEnd(widths[i] ?? 0)))
			.join("  ")
			.trimEnd(),
	);
}

function indent(text: string): string {
	return text
		.split(/\r?\n/)
		.map((line) => (line === "" ? "" : `  ${line}`))
		.join("\n");
}

/** A value from a file, or a placeholder when it is missing or empty. */
function shown(value: string | null, placeholder: string): string {
	return value === null || value.trim() === "" ? placeholder : value;
}

function count(n: number, noun: string): string {
	return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

function shortRevision(revision: string): string {
	return revision.replace(/^(sha256:[0-9a-f]{12})[0-9a-f]+$/, "$1");
}

/** Shows a path under the home folder as `~/...`. */
export function tilde(path: string, home: string | undefined): string {
	if (home === undefined || home === "" || home === "/") return path;
	if (path === home) return "~";
	const prefix = home.endsWith("/") ? home : `${home}/`;
	return path.startsWith(prefix) ? `~/${path.slice(prefix.length)}` : path;
}
