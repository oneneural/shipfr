import {
	type IndexFileState,
	type IndexRebuild,
	type IndexStatus,
	oneLine,
	type SearchHit,
	type SearchResult,
} from "@shipfr/contracts";
import {
	columns,
	count,
	type HumanContext,
	labelled,
	statusLabel,
	tilde,
	title,
} from "./format.ts";
import { readable } from "./plain.ts";

// Human output of search and the search index.

/**
 * `search`: one line per hit (its ID or path, its title, the heading the match is under, an issue's status, whether its
 * project is archived, or the document and since when), the plain snippet under it with the matched words in bold, and how many there are.
 */
export function searchResult(found: SearchResult, ctx: HumanContext): string {
	const result = readable(found);
	const { style } = ctx;
	const filtered = filtersText(result);
	if (result.hits.length === 0) {
		const where =
			result.scope === "workspace"
				? `${count(result.projects.length, "project")}`
				: (result.projects[0]?.key ?? result.projects[0]?.path ?? "the project");
		const what =
			result.query.trim() === ""
				? `Nothing in ${where} has ${filtered}.`
				: `No matches for ${JSON.stringify(result.query)} in ${where}${filtered === "" ? "" : ` with ${filtered}`}.`;
		return `${what}\n${kindsLeftOut(result, ctx)}${leftOut(result, ctx)}`;
	}
	const workspace = result.scope === "workspace";
	const lines: string[] = [];
	for (const [i, hit] of result.hits.entries()) {
		const where =
			hit.kind === "issue"
				? (hit.id ?? hit.file)
				: hit.kind === "comment"
					? hit.id
					: workspace
						? `${hit.project.key ?? hit.project.name ?? "?"}:${hit.path}`
						: hit.path;
		const title =
			hit.kind === "comment"
				? `comment on ${hit.issue.id ?? hit.issue.uid ?? "an unknown issue"}${hit.title === null ? "" : `  ${hit.title}`}`
				: (hit.title ?? "(no title)");
		const heading = hit.heading === null ? "" : style.dim(` › ${hit.heading}`);
		// The project's workflow names the state; a status it doesn't have reads as the presets name it, or as written.
		const status =
			hit.kind === "issue"
				? `  ${style.dim(`(${hit.status_label ?? statusLabel(hit.status)})`)}`
				: "";
		// Its project archived (ADR 0013), or the document itself, with the day (ADR 0027).
		const archived = hit.archived
			? `  ${style.warning("archived")}`
			: hit.kind === "document" && hit.archived_at !== null
				? `  ${style.warning(`archived ${hit.archived_at}`)}`
				: "";
		const tag =
			hit.match === "text" ? "" : `  ${style.dim(hit.match === "id" ? "(the ID)" : "(the path)")}`;
		lines.push(`${style.bold(where)}  ${title}${heading}${status}${archived}${tag}`);
		// The matches are places in the snippet as it was found, so it is escaped as it is marked.
		const snippet = found.hits[i]?.snippet ?? "";
		if (snippet !== "") lines.push(`    ${marked(snippet, hit.highlights, style)}`);
	}
	const shown = result.offset + result.hits.length;
	const more =
		shown < result.total
			? `, ${result.offset + 1} to ${shown} shown; --offset ${shown} for more`
			: "";
	lines.push(
		"",
		style.dim(
			`${count(result.total, "match", "matches")}${filtered === "" ? "" : ` with ${filtered}`}${more}.`,
		),
	);
	return `${lines.join("\n")}\n${kindsLeftOut(result, ctx)}${leftOut(result, ctx)}`;
}

/** The filters a search ran with, in words (SHIP-311.2): `type bug, label search and cli`; empty for none. */
function filtersText(result: SearchResult): string {
	const { filters } = result;
	const and = (values: readonly string[]): string =>
		values.length < 2
			? (values[0] ?? "")
			: `${values.slice(0, -1).join(", ")} and ${values.at(-1)}`;
	return [
		...(filters.kind === undefined ? [] : [`kind ${filters.kind.join(" or ")}`]),
		...(filters.type === undefined ? [] : [`type ${filters.type}`]),
		...(filters.status === undefined ? [] : [`status ${filters.status}`]),
		...(filters.label === undefined ? [] : [`label ${and(filters.label)}`]),
		...(filters.assignee === undefined ? [] : [`assignee ${filters.assignee}`]),
		...(filters.claimed_by === undefined ? [] : [`claimed by ${filters.claimed_by}`]),
	].join(", ");
}

/** The kinds an issue filter left out: documents and comments have no type, status, labels or owner. */
function kindsLeftOut(result: SearchResult, ctx: HumanContext): string {
	const kinds = result.kinds_left_out;
	if (kinds.length === 0) return "";
	const names = kinds.map((kind) => (kind === "document" ? "documents" : "comments")).join(" and ");
	return `${ctx.style.dim(`${names[0]?.toUpperCase()}${names.slice(1)} left out: these filters are about issues.`)}\n`;
}

/** What a workspace search left out: archived projects (ADR 0013); unavailable ones come as warnings. */
function leftOut(result: SearchResult, ctx: HumanContext): string {
	const n = result.archived_left_out;
	if (n === 0) return "";
	return `${ctx.style.dim(`${count(n, "archived project")} left out (--archived to search ${n === 1 ? "it" : "them"}).`)}\n`;
}

/** `index status`: the file, then one line per project. */
export function indexStatus(status: IndexStatus, ctx: HumanContext): string {
	const { style } = ctx;
	const lines = [
		style.bold("Search index"),
		...labelled(
			[
				["File", tilde(status.file.path, ctx.home)],
				["State", INDEX_FILE_STATE[status.file.state]],
				...(status.file.size === null
					? []
					: ([["Size", `${status.file.size} bytes`]] as [string, string][])),
				...(status.fts5 ? [] : ([["FTS5", "missing: search can't run"]] as [string, string][])),
			],
			style,
		),
	];
	if (status.projects.length === 0) {
		lines.push("", "No projects are registered.");
	} else {
		const rows = status.projects.map((view) => [
			title(view.project),
			view.state === "fresh" ? style.ok(view.state) : style.warning(view.state),
			count(view.issues, "issue"),
			count(view.documents, "document"),
			view.out_of_date === 0 ? "" : `${view.out_of_date} out of date`,
		]);
		lines.push(
			"",
			...columns([["PROJECT", "STATE", "ISSUES", "DOCUMENTS", ""], ...rows]).map((line, i) =>
				i === 0 ? style.dim(line) : line,
			),
		);
	}
	return `${lines.join("\n")}\n`;
}

/** `index rebuild`: what was indexed, and how long it took. */
export function indexRebuild(rebuild: IndexRebuild, ctx: HumanContext): string {
	const { style } = ctx;
	const where = rebuild.index === "memory" ? "in memory" : tilde(rebuild.file.path, ctx.home);
	const lines = [`Rebuilt the search index ${where} in ${rebuild.took_ms} ms.`];
	for (const { project, issues, documents } of rebuild.projects) {
		lines.push(
			`  ${style.bold(title(project))}  ${count(issues, "issue")}, ${count(documents, "document")}`,
		);
	}
	return `${lines.join("\n")}\n`;
}

const INDEX_FILE_STATE: Readonly<Record<IndexFileState, string>> = {
	ok: "ok",
	missing: "not made yet: the next search makes it",
	older: "an earlier version's: the next search builds it again",
	newer: "a newer ShipFR's: searches use an index in memory",
	damaged: "damaged: the next search replaces it",
	foreign: "not ShipFR's: searches use an index in memory until it is moved away",
	not_a_file: "not a regular file: searches use an index in memory",
	unreadable: "can't be read: searches use an index in memory",
};

/** A snippet on one line, with its matches in bold. */
function marked(
	text: string,
	highlights: SearchHit["highlights"],
	style: HumanContext["style"],
): string {
	let out = "";
	let at = 0;
	for (const [start, end] of highlights) {
		out += oneLine(text.slice(at, start)) + style.bold(oneLine(text.slice(start, end)));
		at = end;
	}
	return out + oneLine(text.slice(at));
}
