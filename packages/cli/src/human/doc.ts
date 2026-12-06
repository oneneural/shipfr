import type {
	DocAppendResult,
	DocList,
	DocMountResult,
	DocShow,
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
	moreLines,
	optional,
	projectLine,
	shortRevision,
	shown,
	statusLabel,
} from "./format.ts";

// Human output of the doc commands.

const SKIP_REASON: Readonly<Record<DocList["skipped"][number]["reason"], string>> = {
	too_large: "larger than 1 MiB",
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
		// Records (ADR 0017) show their ID and status, when the list has any.
		const records = list.documents.some((document) => document.id !== null);
		const cells = list.documents.map((document) =>
			records
				? [document.path, document.id ?? "", document.status ?? "", document.title]
				: [document.path, document.title],
		);
		const head = records ? ["PATH", "ID", "STATUS", "TITLE"] : ["PATH", "TITLE"];
		lines.push(
			"",
			...columns([head, ...cells]).map((line, i) => (i === 0 ? style.dim(line) : line)),
		);
		if (list.next_cursor !== null) {
			lines.push("", ...moreLines(list.next_cursor, list.documents.length, ctx));
		}
	}
	if (list.skipped.length > 0) {
		lines.push(
			"",
			style.bold("Skipped"),
			...columns(list.skipped.map((file) => [file.path, SKIP_REASON[file.reason]])).map(
				(line) => `  ${style.warning(line)}`,
			),
		);
	}
	return `${lines.join("\n")}\n`;
}

/** `doc show`: the title, where it is, the documents and issues that link to it, then the body as written. */
export function docShow(
	{ project, document, linked_documents, linked_issues }: DocShow,
	ctx: HumanContext,
): string {
	const { style } = ctx;
	const fields: [string, string][] = [
		["Path", `${document.path}  ${shortRevision(document.revision)}`],
		...optional("ID", document.id),
		...optional("Status", document.status),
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
		...optional("Status", document.status),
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
