import type {
	DocAppendResult,
	DocLink,
	DocLinks,
	DocList,
	DocMountResult,
	DocRenameResult,
	DocShow,
	DocumentSummary,
	DocWriteResult,
} from "@shipfr/contracts";
import {
	columns,
	count,
	diagnosticLines,
	fileName,
	type HumanContext,
	indent,
	labelled,
	leaseEnd,
	moreLines,
	optional,
	projectLine,
	shortRevision,
	shown,
	statusLabel,
} from "./format.ts";

// Human output of the doc commands.

const SKIP_REASON: Readonly<Record<DocList["skipped"][number]["reason"], string>> = {
	too_large: "larger than document_bytes",
	not_markdown: "not UTF-8 text",
	outside_mount: "a link out of its mount",
};

/** `doc list`: the mounts, then every document by path with its title; skipped files last. */
export function docList(list: DocList, ctx: HumanContext): string {
	const { style } = ctx;
	const header = style.bold(projectLine(list.project, ctx));
	if (list.mounts.length === 0) {
		return `${header}

Nothing is mounted. Mount a folder or a Markdown file with \`shipfr doc mount <path>\`, such as \`shipfr doc mount docs\`.
`;
	}
	const mountRows = list.mounts.map((mount) => [
		mount.key,
		mount.path,
		mount.state === "ok"
			? count(mount.document_count, "document")
			: style.warning(mount.state.replace("_", " ")),
	]);
	const lines = [
		header,
		"",
		style.bold("Mounts"),
		...columns(mountRows).map((line) => `  ${line}`),
	];
	if (list.documents.length === 0) {
		lines.push("", "No documents.");
	} else {
		// Records (ADR 0017) show their ID, and a lifecycle (ADR 0027) its keys: each column only when a document has it.
		const has = (pick: (document: DocumentSummary) => string | null): boolean =>
			list.documents.some((document) => pick(document) !== null);
		const shownColumns: [string, (document: DocumentSummary) => string | null][] = [
			["ID", (document) => document.id],
			["TYPE", (document) => document.type],
			["STATUS", (document) => document.status],
			["OWNER", (document) => document.owner],
			["REVIEWED", (document) => reviewLabel(document)],
			["ARCHIVED", (document) => document.archived_at],
		];
		const picked = shownColumns.filter(([, pick]) => has(pick));
		const cells = list.documents.map((document) => [
			document.path,
			...picked.map(([, pick]) => pick(document) ?? ""),
			document.title,
		]);
		const head = ["PATH", ...picked.map(([name]) => name), "TITLE"];
		lines.push(
			"",
			...columns([head, ...cells]).map((line, i) => (i === 0 ? style.dim(line) : line)),
		);
		if (list.next_cursor !== null) {
			lines.push("", ...moreLines(list.next_cursor, list.documents.length, ctx));
		}
	}
	if (list.archived_left_out > 0) {
		lines.push(
			"",
			style.dim(
				`${count(list.archived_left_out, "archived document")} not shown; --archived lists ${list.archived_left_out === 1 ? "it" : "them"}.`,
			),
		);
	}
	if (list.skipped.length > 0) {
		lines.push(
			"",
			style.bold("Skipped"),
			...columns(list.skipped.map((file) => [file.path, skipText(file)])).map(
				(line) => `  ${style.warning(line)}`,
			),
		);
	}
	return `${lines.join("\n")}\n`;
}

/** `doc show`: the title, where it is, the documents and issues that link to it, then the body. */
export function docShow(
	{ project, document, linked_documents, linked_issues }: DocShow,
	ctx: HumanContext,
): string {
	const { style } = ctx;
	const fields: [string, string][] = [
		["Path", `${document.path}  ${shortRevision(document.revision)}`],
		...optional("ID", document.id),
		...lifecycleFields(document),
		["Mount", document.mount],
		["Project", projectLine(project, ctx)],
		["Modified", document.modified_at],
		...(linked_documents.length === 0
			? [["Linked from", style.dim("(none)")] as [string, string]]
			: linked_documents.map((linking, i): [string, string] => [
					i === 0 ? "Linked from" : "",
					`${linking.path}  ${linking.title}`,
				])),
		...(linked_issues.length === 0
			? [["Linked issues", style.dim("(none)")] as [string, string]]
			: linked_issues.map((issue, i): [string, string] => [
					i === 0 ? "Linked issues" : "",
					`${shown(issue.id, issue.uid ?? fileName(issue.file))}  ${shown(issue.title, "(no title)")}  ${style.dim(`(${statusLabel(issue.status)})`)}`,
				])),
	];
	const lines = [style.bold(document.title), ...labelled(fields, style)];
	if (document.diagnostics.length > 0) {
		lines.push("", style.bold("Problems"), diagnosticLines(document.diagnostics, ctx));
	}
	const body = document.body.trim();
	if (body !== "") lines.push("", indent(body));
	return `${lines.join("\n")}\n`;
}

/** Why a file was skipped; one over a limit names it and its value (ADR 0033): `larger than document_bytes (4,096 bytes)`. */
function skipText(file: DocList["skipped"][number]): string {
	const why = SKIP_REASON[file.reason];
	return file.max === undefined ? why : `${why} (${file.max.toLocaleString("en-US")} bytes)`;
}

/** Why a link names no document, in words (ADR 0027). */
const LINK_REASON: Readonly<Record<NonNullable<DocLink["reason"]>, string>> = {
	missing: "no such document",
	outside_mount: "outside every mount",
	excluded: "excluded by its mount",
	not_markdown: "not UTF-8 text",
	too_large: "larger than document_bytes, the size limit",
	case_mismatch: "differs only in case from",
	no_record: "no document has this record ID",
};

function linkProblem(link: DocLink): string {
	if (link.state === "ambiguous") return `ambiguous: ${link.candidates.join(", ")}`;
	if (link.state === "resolved") return link.path ?? "";
	if (link.reason === null) return "broken";
	const why = LINK_REASON[link.reason];
	return link.reason === "case_mismatch"
		? `${why} ${link.listed_path ?? "a listed document"}`
		: why;
}

/** `doc links`: each link by file and line, what it names, and why a broken or ambiguous one names no single document. */
export function docLinks(result: DocLinks, ctx: HumanContext): string {
	const { style } = ctx;
	const { checked } = result;
	const lines = [style.bold(projectLine(result.project, ctx)), ""];
	const problems = checked.unresolved + checked.ambiguous;
	const summary = `${count(checked.links, "link")} in ${count(checked.documents, "document")} and ${count(checked.issues, "issue")}: ${
		problems === 0
			? "none broken or ambiguous"
			: `${checked.unresolved} broken, ${checked.ambiguous} ambiguous`
	}.`;
	if (result.links.length === 0) {
		lines.push(summary);
		return `${lines.join("\n")}\n`;
	}
	const rows = result.links.map((link) => {
		const where = link.line === null ? link.file : `${link.file}:${link.line}`;
		const target = link.form === "wiki" ? `[[${link.target}]]` : link.target;
		const problem = linkProblem(link);
		return [
			where,
			target,
			link.state === "resolved" ? problem : style.warning(problem),
			link.issue ?? "",
		];
	});
	const head = ["FILE", "LINK", "RESULT", "ISSUE"];
	const any = result.links.some((link) => link.issue !== null);
	const cells = any ? [head, ...rows] : [head.slice(0, 3), ...rows.map((row) => row.slice(0, 3))];
	lines.push(...columns(cells).map((line, i) => (i === 0 ? style.dim(line) : line)), "", summary);
	if (result.next_cursor !== null) {
		lines.push("", ...moreLines(result.next_cursor, result.links.length, ctx));
	}
	return `${lines.join("\n")}\n`;
}

/** `doc mount` and `doc unmount`: what changed in the descriptor. */
export function docMount(result: DocMountResult, ctx: HumanContext): string {
	const { style } = ctx;
	const { mount } = result;
	const fields: [string, string][] = [
		["Key", mount.key],
		["Path", mount.path],
		...optional("Exclude", mount.exclude.length === 0 ? null : mount.exclude.join(", ")),
		...optional("Landing", mount.landing),
		[
			"Revision",
			`${shortRevision(result.revision)} ${style.dim(`(was ${shortRevision(result.previous_revision)})`)}`,
		],
	];
	const what =
		result.change === "mounted"
			? `Mounted ${mount.path} as \`${mount.key}\` in .shipfr/project.md.`
			: `Unmounted \`${mount.key}\` from .shipfr/project.md; ${mount.path} is untouched.`;
	return `${style.bold(projectLine(result.project, ctx))}

${style.ok(what)}
${labelled(fields, style).join("\n")}
`;
}

/** What `doc review` names before it asks, in a terminal: the document and when it last changed, never its text. */
export function docToReview(document: DocShow["document"], ctx: HumanContext): string {
	const fields: [string, string][] = [
		["Title", document.title],
		["Path", document.path],
		["Changed", leaseEnd(document.modified_at, ctx)],
	];
	return `${labelled(fields, ctx.style).join("\n")}\n`;
}

/** `doc create` and `doc update`: what was written, and the revision to pass next. */
export function docWrite(result: DocWriteResult, ctx: HumanContext): string {
	const { style } = ctx;
	const { document } = result;
	const what =
		result.change === "created"
			? `Created ${document.path}.`
			: result.change === "updated"
				? `Updated ${document.path}.`
				: `${document.path} already had these values; nothing was written.`;
	const fields: [string, string][] = [
		["Title", document.title],
		...optional("ID", document.id),
		...lifecycleFields(document),
		["Mount", document.mount],
		[
			"Revision",
			result.previous_revision === null || result.change === "unchanged"
				? shortRevision(document.revision)
				: `${shortRevision(document.revision)} ${style.dim(`(was ${shortRevision(result.previous_revision)})`)}`,
		],
	];
	return `${style.bold(projectLine(result.project, ctx))}

${style.ok(what)}
${labelled(fields, style).join("\n")}
`;
}

/** `doc append`: where the text went, and the revision to pass next. */
export function docAppend(result: DocAppendResult, ctx: HumanContext): string {
	const { style } = ctx;
	const { document, heading } = result;
	const what =
		heading === null || result.line === null
			? `Appended to ${document.path}.`
			: `Appended to ${document.path} under ${"#".repeat(heading.level)} ${heading.text} (line ${heading.line}), from line ${result.line}.`;
	const fields: [string, string][] = [
		["Title", document.title],
		...optional("ID", document.id),
		["Mount", document.mount],
		[
			"Revision",
			result.previous_revision === null
				? shortRevision(document.revision)
				: `${shortRevision(document.revision)} ${style.dim(`(was ${shortRevision(result.previous_revision)})`)}`,
		],
	];
	return `${style.bold(projectLine(result.project, ctx))}

${style.ok(what)}
${labelled(fields, style).join("\n")}
`;
}

/**
 * `doc rename`: the plan (every file, its revision and each changed line, and the links that will break), and for a
 * dry run the command that applies it.
 */
export function docRename(result: DocRenameResult, ctx: HumanContext): string {
	const { style } = ctx;
	const { plan } = result;
	const lines: string[] = [];
	for (const file of plan.files) {
		const revision =
			file.new_revision === null || file.new_revision === file.revision
				? shortRevision(file.revision)
				: `${shortRevision(file.revision)} -> ${shortRevision(file.new_revision)}`;
		const where = file.action === "move" ? `${file.path} -> ${plan.to}` : file.path;
		lines.push(
			`${style.bold(file.action === "move" ? "move" : "edit")}  ${where}  ${style.dim(revision)}`,
		);
		for (const change of file.changes) {
			lines.push(`  ${style.dim(`${change.line}`.padStart(4))}  - ${change.before}`);
			lines.push(`        + ${change.after}`);
		}
	}
	const broken = plan.will_break.map(
		(link) => `  ${link.path}:${link.line}  ${style.dim(link.why)}`,
	);
	const what =
		result.change === "planned"
			? `Plan: rename ${plan.from} to ${plan.to}, ${count(plan.files.length, "file")}; nothing was written.`
			: `Renamed ${plan.from} to ${plan.to}, ${count(plan.files.length, "file")} written.`;
	const next =
		result.change === "planned"
			? `\nApply it: shipfr doc rename ${plan.from} ${plan.to} --plan ${plan.digest}${plan.will_break.length > 0 ? " --allow-broken" : ""}\n`
			: "";
	return `${style.bold(projectLine(result.project, ctx))}

${style.ok(what)}
${labelled([["Digest", plan.digest]], style).join("\n")}

${lines.join("\n")}
${broken.length === 0 ? "" : `\n${style.bold(`Will break (${broken.length}):`)}\n${broken.join("\n")}\n`}${next}`;
}

/** A document's lifecycle (ADR 0027) as labelled lines: only the keys it has. */
function lifecycleFields(document: DocumentSummary): [string, string][] {
	return [
		...optional("Type", document.type),
		...optional("Status", document.status),
		...optional("Owner", document.owner),
		...optional("Reviewed", reviewLabel(document)),
		...optional("Superseded by", document.superseded_by),
		...optional("Archived", document.archived_at),
	];
}

/** When it was reviewed, with "changed since review" once the body changed after it (a hint, never an error). */
function reviewLabel(document: DocumentSummary): string | null {
	if (document.review_state === null) return null;
	const when = document.reviewed_at ?? "yes";
	return document.review_state === "changed" ? `${when}, changed since review` : when;
}
