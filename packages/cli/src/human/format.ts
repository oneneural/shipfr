import {
	type BindingRoute,
	BLOCKED_TYPE_LABEL,
	type BlockedType,
	type ClaimView,
	type Diagnostic,
	type DocumentHeading,
	type Estimate,
	type IssueStatus,
	type IssueSummary,
	oneLine,
	PRIORITY_LABEL,
	type Priority,
	type ProjectRef,
	type ProjectState,
	type ProjectSummary,
	type ShipfrError,
	SIMPLE_WORKFLOW,
	SOFTWARE_WORKFLOW,
	type TextField,
	type WorkflowState,
} from "@shipfr/contracts";
import type { Style } from "../style.ts";
import { plain, printable } from "./plain.ts";

// What every command's human output shares: the context, columns, labels, diagnostics, failures and values.

/** How human output is rendered: styling, the home folder shown as `~`, and the terminal width on a TTY. */
export interface HumanContext {
	readonly style: Style;
	/** The home folder as given, and its real path when that differs; each is shown as `~`. */
	readonly home: string | readonly string[] | undefined;
	/** Set only on a TTY: long titles are cut to fit. */
	readonly width?: number;
	/** The Git worktree the command ran in, when it reached the project's registered checkout from another one. */
	readonly worktree?: string;
	/** The repository binding the command reached its project through (ADR 0016). */
	readonly binding?: BindingRoute;
	/** The attached checkout the command ran in, when it reached the project's registered checkout from one (ADR 0034). */
	readonly checkout?: string;
	/** The IANA time zone lease ends are shown in (`TZ`); the system's when unset or unknown (SHIP-261). */
	readonly timeZone?: string;
}

/** A project's own file, from its folder. */
export const DESCRIPTOR_FILE = ".shipfr/project.md";

export const STATE_LABEL: Readonly<Record<ProjectState, string>> = {
	ok: "",
	read_only: "read-only",
	invalid: "invalid",
	missing: "unavailable",
};

/**
 * An error on stderr, the one place a command's failure is rendered. Its message, hint and details repeat text ShipFR
 * didn't write (a path given, a file's title), so all of it is made safe to print first (SHIP-380). ShipFR writes no
 * line break in a message, so one there came with that text and is escaped too: more lines come from `details`.
 */
export function failure(failed: ShipfrError, ctx: HumanContext): string {
	const error = printable(failed);
	const { style } = ctx;
	const lines = [`${style.error("error:")} ${error.message} ${style.dim(`(${error.code})`)}`];
	const reasons = error.details?.reasons;
	if (error.code === "workflow.transition_refused" && Array.isArray(reasons)) {
		// Every reason on its own line, under a header without them (ADR 0012).
		const { issue, labels, submit } = (error.details ?? {}) as {
			issue?: string | null;
			labels?: { from: string | null; to: string };
			submit?: boolean;
		};
		if (labels !== undefined) {
			const what =
				labels.from === null || issue == null
					? `A new issue can't start in ${labels.to}`
					: `${issue} can't ${submit === true ? "be submitted" : "move"} from ${labels.from} to ${labels.to}`;
			lines[0] = `${style.error("error:")} ${what} ${style.dim(`(${error.code})`)}`;
		}
		for (const reason of reasons as { message: string }[]) lines.push(`  - ${reason.message}`);
		if (labels !== undefined) lines.push("Nothing was written.");
	}
	const expires = error.details?.expires_at;
	if (error.code === "conflict.claim_held" && typeof expires === "string") {
		lines.push(`  Lease ends ${leaseEnd(expires, ctx)}`);
	}
	const diagnostics = error.details?.diagnostics;
	if (Array.isArray(diagnostics) && diagnostics.length > 0) {
		lines.push(diagnosticLines(diagnostics as Diagnostic[], ctx));
	}
	const issues = error.details?.issues;
	if (Array.isArray(issues) && error.code === "workflow.unmapped_status") {
		lines.push(
			...columns(
				(issues as Pick<IssueSummary, "id" | "status" | "title" | "file">[]).map((issue) => [
					shown(issue.id, issue.file),
					shown(issue.status, "-"),
					shown(issue.title, "(no title)"),
				]),
			).map((line) => `  ${line}`),
		);
	}
	const candidates = error.details?.candidates;
	// A document's headings (ADR 0027): the candidates of an ambiguous one, or every one when none matched.
	const headings =
		error.details?.reason === "ambiguous_heading"
			? candidates
			: error.code === "not_found.heading"
				? error.details?.headings
				: undefined;
	if (Array.isArray(headings)) {
		lines.push(...headingLines(headings as DocumentHeading[]).map((line) => `  ${line}`));
	} else if (Array.isArray(candidates) && error.code === "identity.ambiguous_id") {
		lines.push(
			...columns(
				(candidates as Pick<IssueSummary, "uid" | "id" | "file">[]).map((c) => [
					shown(c.id, "-"),
					c.file,
					shown(c.uid, "-"),
				]),
			).map((line) => `  ${line}`),
		);
	} else if (Array.isArray(candidates)) {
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
		.map(
			(d) =>
				`${ctx.style.warning("warning:")} ${plain(d.message)} ${ctx.style.dim(`(${d.code})`)}\n`,
		)
		.join("");
}

/** The line under a page that isn't the last: how to get the next one (SHIP-273.2). */
export function moreLines(cursor: string | null, shownCount: number, ctx: HumanContext): string[] {
	if (cursor === null) return [];
	return [
		ctx.style.dim(
			`${shownCount} shown. For the next page, run the same command with --cursor ${cursor}`,
		),
	];
}

/** `Decision`, or `Type unspecified` for a v1 file without one. */
export function blockedTypeText(type: string | null): string {
	if (type === null) return "Type unspecified";
	return Object.hasOwn(BLOCKED_TYPE_LABEL, type) ? BLOCKED_TYPE_LABEL[type as BlockedType] : type;
}

/** A text field's value: the status or priority label, a quoted title. */
export function fieldValue(field: TextField, value: string | null): string {
	if (value === null) return "(none)";
	switch (field) {
		case "title":
			return JSON.stringify(value);
		case "status":
			return statusLabel(value);
		case "priority":
			return priorityLabel(value);
		case "blocked_type":
			return blockedTypeText(value);
		default:
			return value;
	}
}

/** The singular of each stored unit, for a value of exactly 1. The files and `--json` keep the plural slug. */
const UNIT_OF_ONE: ReadonlyMap<string, string> = new Map([
	["points", "point"],
	["hours", "hour"],
	["days", "day"],
]);

export function estimateValue(estimate: Estimate | null): string {
	if (estimate === null) return "(none)";
	const unit =
		estimate.value === 1 ? (UNIT_OF_ONE.get(estimate.unit) ?? estimate.unit) : estimate.unit;
	return `${estimate.value} ${unit}`;
}

/** `12 lines`, `1 line` or `empty`: a final line break ends the last line rather than starting another. */
export function lineCount(text: string): string {
	if (text === "") return "empty";
	const lines = text.split(/\r?\n/).length - (/\n$/.test(text) ? 1 : 0);
	return lines === 1 ? "1 line" : `${lines} lines`;
}

/** One line per diagnostic: severity, line, message (safe to print) and code, indented under its file or project. */
export function diagnosticLines(diagnostics: readonly Diagnostic[], ctx: HumanContext): string {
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
			return `  ${painted} ${where} ${plain(d.message)} ${style.dim(`(${d.code})`)}`;
		})
		.join("\n");
}

export function projectLine(project: ProjectRef, ctx: HumanContext): string {
	const state =
		project.state === "ok"
			? ""
			: project.state === "invalid"
				? `  invalid: fix ${DESCRIPTOR_FILE} (\`shipfr project check\` says where)`
				: `  ${STATE_LABEL[project.state]}`;
	const from =
		ctx.worktree !== undefined
			? `  (from worktree ${tilde(ctx.worktree, ctx.home)})`
			: ctx.checkout !== undefined
				? `  (from checkout ${tilde(ctx.checkout, ctx.home)})`
				: ctx.binding !== undefined
					? `  (bound repository ${ctx.binding.key}, ${tilde(ctx.binding.root, ctx.home)})`
					: "";
	return `${title(project)}  ${tilde(project.path, ctx.home)}${state}${from}`;
}

/**
 * A status's label: from the project's states when the result carries them, else from the presets (results that
 * don't carry the states), else the slug as written.
 */
export function statusLabel(
	status: IssueStatus | null,
	states: readonly WorkflowState[] = [],
): string {
	if (status === null) return "-";
	for (const list of [states, SIMPLE_WORKFLOW.states, SOFTWARE_WORKFLOW.states]) {
		const state = list.find((s) => s.slug === status);
		if (state !== undefined) return state.label;
	}
	return status;
}

/** A priority's label; any other text (only from a broken file) as written. */
export function priorityLabel(priority: string): string {
	return Object.hasOwn(PRIORITY_LABEL, priority) ? PRIORITY_LABEL[priority as Priority] : priority;
}

export function optional(label: string, value: string | null): [string, string][] {
	return value === null ? [] : [[label, value]];
}

export function fileName(file: string): string {
	return file.slice(file.lastIndexOf("/") + 1);
}

/** Cuts the title column (index 3) so each row fits `width`, keeping at least 16 characters of it. */
export function fitTitles(
	head: readonly string[],
	rows: string[][],
	width: number | undefined,
): void {
	if (width === undefined) return;
	const widthOf = (i: number): number =>
		Math.max(head[i]?.length ?? 0, ...rows.map((row) => row[i]?.length ?? 0));
	// The title is the column headed TITLE (the fourth unless more come before it), the marker the last.
	const at = head.includes("TITLE") ? head.indexOf("TITLE") : 3;
	let before = 2 * at;
	for (let i = 0; i < at; i++) before += widthOf(i);
	for (const row of rows) {
		const marker = row[at + 1] ?? "";
		const room = Math.max(16, width - before - (marker === "" ? 0 : marker.length + 2));
		const text = row[at] ?? "";
		if (text.length > room) row[at] = `${text.slice(0, room - 1)}\u2026`;
	}
}

export function title(project: Pick<ProjectSummary, "key" | "name">): string {
	return oneLine(`${shown(project.key, "(no key)")}  ${shown(project.name, "(no name)")}`);
}

export function labelled(fields: readonly (readonly [string, string])[], style: Style): string[] {
	const width = Math.max(...fields.map(([label]) => label.length));
	return fields.map(([label, value]) => `${style.dim(label.padEnd(width))}  ${value}`);
}

/** Left-aligned columns two spaces apart, without trailing spaces. */
export function columns(rows: readonly (readonly string[])[]): string[] {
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

export function indent(text: string): string {
	return text
		.split(/\r?\n/)
		.map((line) => (line === "" ? "" : `  ${line}`))
		.join("\n");
}

/**
 * When a lease ends, for a person (SHIP-261): the local date and time with the zone's short name, then the ISO 8601
 * value as it came, such as `2026-12-02 16:30 GMT+5:30 (2026-12-02T11:00:00.000Z)`. A value that isn't a date is
 * shown as it is.
 */
export function leaseEnd(iso: string, ctx: Pick<HumanContext, "timeZone">): string {
	const at = new Date(iso);
	if (Number.isNaN(at.getTime())) return iso;
	const part = localParts(at, ctx.timeZone);
	return `${part.year}-${part.month}-${part.day} ${part.hour}:${part.minute} ${part.timeZoneName} (${iso})`;
}

function localParts(at: Date, timeZone: string | undefined): Record<string, string> {
	const options: Intl.DateTimeFormatOptions = {
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
		timeZoneName: "short",
	};
	let format: Intl.DateTimeFormat;
	try {
		format = new Intl.DateTimeFormat("en-US", { ...options, timeZone });
	} catch {
		// An unknown zone in TZ: the system's, as the rest of the process uses.
		format = new Intl.DateTimeFormat("en-US", options);
	}
	return Object.fromEntries(format.formatToParts(at).map((p) => [p.type, p.value]));
}

/** A value from a file, or a placeholder when it is missing or empty. */
/** Who holds a claim: the actor, how it reaches ShipFR and, for an MCP session with one, its agent profile. */
export function holderText(claim: Pick<ClaimView, "actor" | "via" | "agent">): string {
	return `${claim.actor} (${claim.via}${claim.agent == null ? "" : `, agent ${claim.agent}`})`;
}

export function shown(value: string | null, placeholder: string): string {
	return value === null || value.trim() === "" ? placeholder : value;
}

export function count(n: number, noun: string, plural = `${noun}s`): string {
	return `${n} ${n === 1 ? noun : plural}`;
}

export function shortRevision(revision: string): string {
	return revision.replace(/^(sha256:[0-9a-f]{12})[0-9a-f]+$/, "$1");
}

/**
 * Shows a path under the home folder as `~/...`, or `~\...` on Windows. `home` is the home as given, and its real path
 * when that differs (a short 8.3 name or a link): ShipFR records real paths. A Windows home, one with a drive letter
 * or a UNC prefix, is matched case-insensitively and with either separator, as Windows names it (SHIP-364.3).
 */
export function tilde(path: string, home: string | readonly string[] | undefined): string {
	const homes = home === undefined ? [] : typeof home === "string" ? [home] : home;
	for (const each of homes) {
		const shown = underHome(path, each);
		if (shown !== null) return shown;
	}
	return path;
}

/** A Windows machine path: one with a drive letter or a UNC prefix. */
const WINDOWS_PATH = /^(?:[A-Za-z]:[\\/]|\\\\)/;

/**
 * A machine path as one word of a command a person pastes (ADR 0036). A Windows path is given whole, never as `~`
 * (PowerShell expands no `~` in quotes, cmd none at all), as one word of PowerShell, Windows' terminal, the way core's
 * `shellWord` writes doctor's fixes. Elsewhere `~/…` when that needs no quotes (sh expands only a bare `~`), else the
 * whole path as one word of sh.
 */
export function commandPath(path: string, home: string | readonly string[] | undefined): string {
	if (WINDOWS_PATH.test(path)) {
		if (/^[\w.:\\/-]+$/.test(path)) return path;
		if (!/[$`"“”„]/.test(path)) return `"${path}"`;
		return `'${path.replace(/['‘’‚‛]/g, (quote) => quote + quote)}'`;
	}
	const short = tilde(path, home);
	if (short !== path && /^~(?:\/[\w@%+=:,./-]*)?$/.test(short)) return short;
	return shWord(path);
}

/** `text` as one word of sh: bare when plain, else single-quoted, a `'` written `'\''`. */
export function shWord(text: string): string {
	return /^[\w@%+=:,./~-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`;
}

/**
 * A project file's path (`/`-separated, relative) inside a machine folder as shown: with `\` on a Windows path, so
 * `~\dev\atlas` gives `~\dev\atlas\.shipfr\project.md`, and with `/` elsewhere.
 */
export function shownIn(folder: string, file: string): string {
	const windows = folder.includes("\\") && !folder.includes("/");
	return windows ? `${folder}\\${file.replaceAll("/", "\\")}` : `${folder}/${file}`;
}

/** `path` as `~` and the rest when it is `home` or inside it; null otherwise. */
function underHome(path: string, home: string): string | null {
	if (home === "") return null;
	if (/^(?:[A-Za-z]:[\\/]|\\\\)/.test(home)) {
		const root = home.replace(/[\\/]+$/, "");
		// A drive's root (`C:\`) is no home to shorten paths under, as `/` isn't.
		if (/^[A-Za-z]:$/.test(root)) return null;
		const folded = (text: string): string => text.replaceAll("/", "\\").toLowerCase();
		if (folded(path.slice(0, root.length)) !== folded(root)) return null;
		const rest = path.slice(root.length);
		if (rest === "" || /^[\\/]+$/.test(rest)) return "~";
		return /^[\\/]/.test(rest) ? `~${rest}` : null;
	}
	if (home === "/") return null;
	if (path === home) return "~";
	const prefix = home.endsWith("/") ? home : `${home}/`;
	return path.startsWith(prefix) ? `~/${path.slice(prefix.length)}` : null;
}

/** A document's headings, one a line: its line, its level as `#`s, its text and the headings it is under. */
function headingLines(headings: readonly DocumentHeading[]): string[] {
	return columns(
		headings.map((heading) => [
			`line ${heading.line}`,
			`${"#".repeat(heading.level)} ${heading.text}`,
			heading.parents.length === 0 ? "" : `(under ${heading.parents.join(" > ")})`,
		]),
	).map((line) => line.trimEnd());
}
