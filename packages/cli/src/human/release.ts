import type {
	ReleaseChange,
	ReleaseChangelog,
	ReleaseCreate,
	ReleaseEdit,
	ReleaseLink,
	ReleaseList,
	ReleaseNotes,
	ReleaseShow,
	ReleaseSource,
	ReleaseSummary,
	ShipIssue,
	ShippedIn,
} from "@shipfr/contracts";
import {
	columns,
	count,
	diagnosticLines,
	fileName,
	type HumanContext,
	indent,
	labelled,
	lineCount,
	optional,
	priorityLabel,
	projectLine,
	shortRevision,
	shown,
	statusLabel,
} from "./format.ts";
import { plain } from "./plain.ts";

// Human output of releases (ADR 0031): create, list, show, edit, ship and roll back, notes and the changelog, and an
// issue's release.

function name(release: Pick<ReleaseSummary, "id" | "uid" | "file">): string {
	return shown(release.id, release.uid ?? fileName(release.file));
}

/** The version, with the title after it when there is one. */
function heading(release: Pick<ReleaseSummary, "version" | "title">): string {
	const version = shown(release.version, "(no version)");
	return release.title === null ? version : `${version}  ${release.title}`;
}

function statusText(status: string | null): string {
	return status === "rolled_back" ? "rolled back" : shown(status, "-");
}

function sourceText(source: ReleaseSource | null): string | null {
	return source === null ? null : `${source.repository} ${source.commit}`;
}

/** `release list`: one row per release with its version, status and progress. */
export function releaseList(list: ReleaseList, ctx: HumanContext): string {
	const { style } = ctx;
	const header = style.bold(projectLine(list.project, ctx));
	if (list.releases.length === 0) {
		return `${header}

No releases yet: create one with \`shipfr release create <version>\` (a file in .shipfr/releases/).
`;
	}
	const rows = list.releases.map((r) => [
		name(r),
		shown(r.version, "-"),
		statusText(r.status),
		r.status === "planned"
			? `${r.progress.done}/${r.progress.total} done`
			: `${count(r.shipped_count, "issue")} shipped`,
		shown(r.released_at?.slice(0, 10) ?? r.due, ""),
		`${shown(r.title, "")}${r.valid ? "" : `  ${style.dim(`(${r.state === "read_only" ? "read-only" : "invalid"})`)}`}`,
	]);
	const table = columns([["ID", "VERSION", "STATUS", "ISSUES", "DATE", "TITLE"], ...rows]).map(
		(line, index) => (index === 0 ? style.dim(line) : line),
	);
	return `${[header, "", ...table].join("\n")}\n`;
}

/** `release show`: its values, the issues planned for it by state, what it shipped, then its notes. */
export function releaseShow(
	{ project, release, issues, shipped, states }: ReleaseShow,
	ctx: HumanContext,
): string {
	const { style } = ctx;
	const lines = [
		style.bold(`${name(release)}  ${heading(release)}`),
		...labelled(
			[
				["Status", statusText(release.status)],
				["Progress", `${release.progress.done}/${release.progress.total} done`],
				...optional("Due", release.due),
				...optional("Released", release.released_at),
				...optional("Source", sourceText(release.source)),
				...optional("Tag", release.tag),
				...optional("URL", release.url),
				...optional("Rolled back", release.rolled_back_at),
				...optional("Reason", release.rollback_reason),
				...optional("Created", release.created_at),
				...optional("UID", release.uid),
				[
					"File",
					`${release.file}${release.revision === null ? "" : `  ${shortRevision(release.revision)}`}`,
				],
				...(release.state === "ok"
					? []
					: [
							[
								"State",
								release.state === "read_only"
									? "read-only: a newer schema, never written by this ShipFR"
									: "invalid: shown as far as it reads, never written until fixed",
							] as [string, string],
						]),
			],
			style,
		),
	];
	if (issues.length === 0 && release.status === "planned") {
		const ref = shown(release.version ?? release.id, release.uid ?? "");
		lines.push("", `No issues yet: plan one with \`shipfr issue edit <ref> --release ${ref}\`.`);
	}
	let group: string | null | undefined;
	for (const issue of issues) {
		if (issue.status !== group) {
			group = issue.status;
			const inState = issues.filter((other) => other.status === group).length;
			lines.push("", style.bold(`${statusLabel(group, states)} (${inState})`));
		}
		const priority = issue.priority === null ? "" : `  ${style.dim(priorityLabel(issue.priority))}`;
		lines.push(`  ${shown(issue.id, "-")}  ${shown(issue.title, fileName(issue.file))}${priority}`);
	}
	if (shipped.length > 0) {
		lines.push("", style.bold(`Shipped (${shipped.length})`));
		for (const { uid, issue } of shipped) {
			lines.push(
				issue === null
					? `  ${uid}  ${style.dim("(no such issue in this project)")}`
					: `  ${shown(issue.id, "-")}  ${shown(issue.title, fileName(issue.file))}  ${style.dim(`(${statusLabel(issue.status, states)} now)`)}`,
			);
		}
	}
	const body = release.body?.trim() ?? "";
	if (body !== "") lines.push("", style.bold("Notes"), indent(body));
	if (release.diagnostics.length > 0) {
		lines.push("", style.bold("Problems"), diagnosticLines(release.diagnostics, ctx));
	}
	lines.push("", style.dim(projectLine(project, ctx)));
	return `${lines.join("\n")}\n`;
}

/** `release create`: the new release. */
export function releaseCreate({ project, release }: ReleaseCreate, ctx: HumanContext): string {
	const { style } = ctx;
	return `${[
		style.bold(projectLine(project, ctx)),
		"",
		style.bold(`Created ${name(release)}  ${heading(release)}`),
		...labelled(
			[
				["Status", statusText(release.status)],
				...optional("Due", release.due),
				...optional("Tag", release.tag),
				...optional("URL", release.url),
				...optional(
					"Notes",
					release.body === null || release.body === "" ? null : lineCount(release.body),
				),
				...optional("Revision", release.revision === null ? null : shortRevision(release.revision)),
				["File", release.file],
			],
			style,
		),
	].join("\n")}\n`;
}

const FIELD_LABEL: Record<ReleaseChange["field"], string> = {
	version: "Version",
	title: "Title",
	due: "Due",
	tag: "Tag",
	url: "URL",
	body: "Notes",
	status: "Status",
	released_at: "Released",
	source: "Source",
	shipped: "Shipped",
	rolled_back_at: "Rolled back",
	rollback_reason: "Reason",
};

function changeValue(field: ReleaseChange["field"], value: ReleaseChange["value"]): string | null {
	if (value === null) return null;
	if (field === "status") return statusText(value as string);
	if (field === "shipped") return count((value as readonly string[]).length, "issue");
	if (field === "source") return sourceText(value as ReleaseSource);
	return value as string;
}

function issueLine({ id, uid, title }: ShipIssue): string {
	return `  ${shown(id, uid)}  ${shown(title, "")}`;
}

/** `release edit`, `ship` and `rollback`: what changed, what a ship did with each issue, and the revision. */
export function releaseEdit(result: ReleaseEdit, ctx: HumanContext): string {
	const { style } = ctx;
	const { release, ship } = result;
	const lines =
		result.change === "unchanged"
			? [`${name(release)} already has these values; nothing written.`]
			: result.changes.map(({ field, previous, value }) =>
					field === "body"
						? `Notes  ${lineCount((value as string | null) ?? "")} ${style.dim(`(was ${lineCount((previous as string | null) ?? "")})`)}`
						: field === "released_at" || field === "rolled_back_at" || field === "rollback_reason"
							? `${FIELD_LABEL[field]}  ${shown(changeValue(field, value), "(none)")}`
							: `${FIELD_LABEL[field]}  ${shown(changeValue(field, value), "(none)")} ${style.dim(`(was ${shown(changeValue(field, previous), "none")})`)}`,
				);
	const parts = [
		style.bold(projectLine(result.project, ctx)),
		"",
		style.bold(`${name(release)}  ${heading(release)}`),
		...lines,
	];
	if (ship !== undefined) {
		if (ship.source_from === "none") {
			parts.push(style.dim("No source: the project has no repository binding."));
		}
		if (ship.open.length > 0) {
			parts.push("", style.bold(`Open issues (${ship.open.length})`));
			for (const issue of ship.open) {
				const what =
					issue.result === "failed"
						? `failed: ${plain(issue.error?.message ?? "")}`
						: issue.moved_to === null
							? issue.result === "changed"
								? "left out of the release"
								: "already in no release"
							: `moved to ${issue.moved_to}`;
				const line = issue.result === "failed" ? plain(issueLine(issue)) : issueLine(issue);
				parts.push(`${line}  ${style.dim(`(${what})`)}`);
			}
		}
		parts.push("", style.bold(`Shipped (${ship.shipped.length})`), ...ship.shipped.map(issueLine));
		if (ship.canceled.length > 0) {
			parts.push(
				"",
				style.bold(`Left out, canceled (${ship.canceled.length})`),
				...ship.canceled.map(issueLine),
			);
		}
	}
	parts.push(
		"",
		...labelled(
			[
				[
					"Revision",
					result.change === "unchanged"
						? shortRevision(result.revision)
						: `${shortRevision(result.revision)} ${style.dim(`(was ${shortRevision(result.previous_revision)})`)}`,
				],
				["File", release.file],
			],
			style,
		),
	);
	return `${parts.join("\n")}\n`;
}

/** An issue's release on `issue show`: its version, ID and status, or that it names none. */
export function releaseText(link: ReleaseLink, { style }: HumanContext): string {
	return link.resolved
		? `${shown(link.version, "(no version)")}  ${style.dim(`(${shown(link.id, link.uid)}, ${statusText(link.status)})`)}`
		: `${link.uid}  ${style.dim("(no such release in this project)")}`;
}

/**
 * Where an issue shipped on `issue show`: each release by version, "reopened" when the issue is open again and
 * "rolled back" when that release was (ADR 0031's amendment to ADR 0026).
 */
export function shippedText(shippedIn: readonly ShippedIn[], reopened: boolean): string {
	const versions = shippedIn
		.map(
			(r) =>
				`${shown(r.version, shown(r.id, r.uid))}${r.status === "rolled_back" ? " (rolled back)" : ""}`,
		)
		.join(", ");
	return reopened ? `${versions}, reopened` : versions;
}

/** `release notes`: the notes as written, Markdown to read or pipe; a line on what is missing when there are none. */
export function releaseNotesText(
	{ release, notes }: ReleaseNotes,
	{ style }: HumanContext,
): string {
	const text = notes.replace(/^(?:[ \t]*\n)+/, "").trimEnd();
	if (text !== "") return `${text}\n`;
	return `${style.dim(
		release.status === "planned"
			? `${name(release)} has no notes yet: its ship writes them from the issues done.`
			: `${name(release)} has no notes.`,
	)}\n`;
}

/** `release notes --regenerate`: what regenerating would change, line by line as `diff -u` shows them. */
export function releaseNotesDiff(
	{ release, diff, generated }: ReleaseNotes,
	ctx: HumanContext,
): string {
	const { style } = ctx;
	if (generated === null) {
		const why =
			release.status === "planned"
				? `It is ${statusText(release.status)}: its notes are written when it ships, and regenerated only after that.`
				: "It shipped no issue, so it has no notes to regenerate.";
		return `${style.bold(`${name(release)}  ${heading(release)}`)}\n${style.dim(why)}\n`;
	}
	const changed = diff.some((line) => line.op !== " ");
	const lines = changed
		? diff.map((line) =>
				line.op === "+"
					? style.ok(`+ ${line.text}`)
					: line.op === "-"
						? style.error(`- ${line.text}`)
						: `  ${line.text}`,
			)
		: [style.dim("The notes already match what it shipped.")];
	return `${[
		style.bold(`${name(release)}  ${heading(release)}`),
		style.dim(`Notes regenerated from the ${count(release.shipped.length, "issue")} it shipped:`),
		...lines,
	].join("\n")}\n`;
}

/** `release changelog --output`: the file written and how many releases it lists. */
export function changelogWritten(
	changelog: ReleaseChangelog & { readonly output: string },
	{ style }: HumanContext,
): string {
	return `Wrote ${changelog.output}: the changelog of ${count(changelog.releases.length, "release")}.\n${style.dim("Run it again to bring the file up to date; ShipFR replaces only a file that starts with its marker line.")}\n`;
}
