import {
	ISSUE_QUERY_FIELDS,
	type IssueListView,
	type ViewDetail,
	type ViewEdit,
	type ViewList,
	type ViewQuery,
	type ViewRemove,
	type ViewSave,
	type ViewShow,
	type ViewSummary,
} from "@shipfr/contracts";
import {
	columns,
	diagnosticLines,
	fileName,
	type HumanContext,
	indent,
	labelled,
	lineCount,
	optional,
	projectLine,
	shortRevision,
	shown,
} from "./format.ts";

// Human output of saved views (ADR 0031): list, show, save, edit and remove, and the view `issue list --view` ran.

function name(view: Pick<ViewSummary, "id" | "uid" | "file">): string {
	return shown(view.id, view.uid ?? fileName(view.file));
}

/** A query as the flags that ask for it would read: `status todo, review; label web; blocked`; or every issue. */
function queryText(query: ViewQuery | null): string {
	if (query === null) return "every issue";
	const parts: string[] = [];
	for (const field of ISSUE_QUERY_FIELDS) {
		if (field === "blocked" || field === "claimed") {
			const value = query[field];
			if (value !== undefined) parts.push(value ? field : `not ${field}`);
			continue;
		}
		const values = query[field];
		if (values !== undefined && values.length > 0) parts.push(`${field} ${values.join(", ")}`);
	}
	return parts.length === 0 ? "every issue" : parts.join("; ");
}

function orderText(view: Pick<ViewSummary, "sort" | "direction">): string {
	if (view.sort === null) return "manual";
	return view.direction === null ? view.sort : `${view.sort}, ${view.direction}`;
}

function stateText(view: ViewSummary): string {
	return view.state === "read_only"
		? "read-only: a newer schema, never written by this ShipFR"
		: "invalid: shown as far as it reads, never run or written until fixed";
}

/** `view list`: one row per view with its query and order. */
export function viewList(list: ViewList, ctx: HumanContext): string {
	const { style } = ctx;
	const header = style.bold(projectLine(list.project, ctx));
	if (list.views.length === 0) {
		return `${header}

No saved views yet: save one with \`shipfr view save --name <name>\` and the filters \`issue list\` takes (a file in .shipfr/views/).
`;
	}
	const rows = list.views.map((view) => [
		name(view),
		`${shown(view.name, "(no name)")}${view.valid ? "" : `  ${style.dim(`(${view.state === "read_only" ? "read-only" : "invalid"})`)}`}`,
		queryText(view.query),
		orderText(view),
		shown(view.layout, ""),
	]);
	const table = columns([["ID", "NAME", "QUERY", "ORDER", "LAYOUT"], ...rows]).map((line, index) =>
		index === 0 ? style.dim(line) : line,
	);
	const warned = list.views.filter((view) => view.diagnostics.length > 0);
	const problems = warned.map(
		(view) =>
			`${style.bold(`${view.id === null ? "" : `${view.id}  `}${view.file}`)}\n${diagnosticLines(view.diagnostics, ctx)}`,
	);
	return `${[header, "", ...table, ...(problems.length > 0 ? ["", ...problems] : [])].join("\n")}\n`;
}

function fields(view: ViewDetail): [string, string][] {
	return [
		["Query", queryText(view.query)],
		["Order", orderText(view)],
		...optional("Layout", view.layout),
		...optional("Created", view.created_at),
		...optional("UID", view.uid),
		["File", `${view.file}${view.revision === null ? "" : `  ${shortRevision(view.revision)}`}`],
		...(view.state === "ok" ? [] : [["State", stateText(view)] as [string, string]]),
	];
}

/** `view show`: its values and description, and how to run it. */
export function viewShow({ project, view }: ViewShow, ctx: HumanContext): string {
	const { style } = ctx;
	const lines = [
		style.bold(`${name(view)}  ${shown(view.name, "(no name)")}`),
		...labelled(fields(view), style),
	];
	const body = view.body?.trim() ?? "";
	if (body !== "") lines.push("", indent(body));
	if (view.valid && view.id !== null) {
		lines.push("", style.dim(`Run it with \`shipfr issue list --view ${view.id}\`.`));
	}
	if (view.diagnostics.length > 0) {
		lines.push("", style.bold("Problems"), diagnosticLines(view.diagnostics, ctx));
	}
	lines.push("", style.dim(projectLine(project, ctx)));
	return `${lines.join("\n")}\n`;
}

/** `view save`: the new view. */
export function viewSave({ project, view }: ViewSave, ctx: HumanContext): string {
	const { style } = ctx;
	return `${[
		style.bold(projectLine(project, ctx)),
		"",
		style.bold(`Saved ${name(view)}  ${shown(view.name, "(no name)")}`),
		...labelled(
			[
				["Query", queryText(view.query)],
				["Order", orderText(view)],
				...optional("Layout", view.layout),
				...optional("Body", view.body === null || view.body === "" ? null : lineCount(view.body)),
				...optional("Revision", view.revision === null ? null : shortRevision(view.revision)),
				["File", view.file],
			],
			style,
		),
		"",
		style.dim(`Run it with \`shipfr issue list --view ${shown(view.id, view.uid ?? "")}\`.`),
	].join("\n")}\n`;
}

const FIELD_LABEL = {
	name: "Name",
	query: "Query",
	sort: "Sort",
	direction: "Direction",
	layout: "Layout",
	body: "Body",
} as const;

function changeText(value: string | ViewQuery | null, field: keyof typeof FIELD_LABEL): string {
	if (field === "query") return queryText(value as ViewQuery | null);
	return shown(value as string | null, "none");
}

/** `view edit`: what changed, and the revision. */
export function viewEdit(result: ViewEdit, ctx: HumanContext): string {
	const { style } = ctx;
	const { view } = result;
	const lines =
		result.change === "unchanged"
			? [`${name(view)} already has these values; nothing written.`]
			: result.changes.map(({ field, previous, value }) =>
					field === "body"
						? `Body  ${lineCount((value as string | null) ?? "")} ${style.dim(`(was ${lineCount((previous as string | null) ?? "")})`)}`
						: `${FIELD_LABEL[field]}  ${changeText(value, field)} ${style.dim(`(was ${changeText(previous, field)})`)}`,
				);
	const fieldsShown: [string, string][] = [
		[
			"Revision",
			result.change === "unchanged"
				? shortRevision(result.revision)
				: `${shortRevision(result.revision)} ${style.dim(`(was ${shortRevision(result.previous_revision)})`)}`,
		],
		["File", view.file],
	];
	return `${style.bold(projectLine(result.project, ctx))}

${style.bold(`${name(view)}  ${shown(view.name, "(no name)")}`)}
${lines.join("\n")}

${labelled(fieldsShown, style).join("\n")}
`;
}

/** `view remove`: the view whose file went. */
export function viewRemove({ project, view }: ViewRemove, ctx: HumanContext): string {
	const { style } = ctx;
	return `${style.bold(projectLine(project, ctx))}

Removed ${name(view)}  ${shown(view.name, "(no name)")}
${style.dim(`Deleted ${view.file}; no issue changed.`)}
`;
}

/** The view `issue list --view` ran, above the list. */
export function issueListViewLine(view: IssueListView, { style }: HumanContext): string {
	return `${style.bold(`View ${shown(view.id, view.uid ?? "")}  ${shown(view.name, "(no name)")}`)}  ${style.dim(queryText(view.query))}`;
}
