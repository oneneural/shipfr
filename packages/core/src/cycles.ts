import {
	CYCLES_FOLDER,
	type CycleDetail,
	type CycleLink,
	type CyclePhase,
	type Diagnostic,
	type Outcome,
	type ProjectDetail,
	type WorkflowState,
} from "@shipfr/contracts";
import { type FileRules, locate, type ReadSource, sortDiagnostics } from "./frontmatter-rules.ts";
import type { IssueFile } from "./issue-view.ts";
import { failure, success } from "./outcome.ts";
import {
	loadRecords,
	parseRecordRef,
	type RecordFile,
	type RecordKind,
	type RecordRef,
	recordDetail,
	recordNameId,
	resolveLinkTarget,
	resolveRecord,
	withRecordLinks,
} from "./planning-records.ts";
import type { Clock, ContentReader } from "./ports.ts";
import { date, singleLine } from "./values.ts";

// Cycles (ADR 0031, call 4): planning records in `.shipfr/cycles/`, named `cycle-<n>[-<slug>].md`, with dated `starts`
// and `ends` and no status: upcoming, current and past are derived from the local date. Issues point to one with
// `cycle_uid`. A project has cycles once it has a cycle file; no two cycles' dates overlap.

const PREFIX = "cycle";

/** ADR 0031's keys of a cycle file: the shared ones, with dates in place of a status and due date, and an optional title. */
function rules(shared: FileRules): FileRules {
	const { status: _status, due: _due, ...keys } = shared.keys;
	return {
		...shared,
		noun: "The cycle",
		keys: {
			...keys,
			starts: { required: true, check: date },
			ends: { required: true, check: date },
			title: { required: false, check: singleLine },
		},
	};
}

export const CYCLE: RecordKind<never> = {
	folder: CYCLES_FOLDER,
	prefix: PREFIX,
	noun: "cycle",
	statuses: [],
	issueKey: "cycle_uid",
	unresolved: "link.cycle_unresolved",
	notFound: "not_found.cycle",
	listCommand: "shipfr cycle list",
	rules,
};

export type CycleFile = RecordFile<never>;

/** A cycle's dates as `YYYY-MM-DD`, when both follow their rule and `ends` isn't before `starts`. */
export interface CycleDates {
	readonly starts: string;
	readonly ends: string;
}

/** The dates of a cycle file, or null when either can't be read or they are the wrong way round. */
export function datesOf(file: CycleFile): CycleDates | null {
	const starts = file.values.starts;
	const ends = file.values.ends;
	if (typeof starts !== "string" || typeof ends !== "string" || ends < starts) return null;
	return { starts, ends };
}

/** The cycle's title as written, when it follows its rule. */
function titleOf(file: CycleFile): string | null {
	const title = file.values.title;
	return typeof title === "string" ? title : null;
}

/** The days from one `YYYY-MM-DD` date to another: 0 for the same day. */
export function daysBetween(from: string, to: string): number {
	return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** The date `days` after a `YYYY-MM-DD` date. */
export function addDays(day: string, days: number): string {
	return new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** Today in the machine's time zone, `YYYY-MM-DD`: the local date a cycle's phase is derived from (ADR 0031). */
export function localToday(clock: Clock): string {
	const now = clock.now();
	const pad = (n: number): string => String(n).padStart(2, "0");
	return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** Where dates are in time from `today`. */
function phaseOf(dates: CycleDates, today: string): CyclePhase {
	if (today < dates.starts) return "upcoming";
	if (today > dates.ends) return "past";
	return "current";
}

/** Whether two cycles' dates share a day. */
export function overlaps(a: CycleDates, b: CycleDates): boolean {
	return a.starts <= b.ends && b.starts <= a.ends;
}

/**
 * A cycle file's one rule beyond its keys' own (ADR 0031): `ends` before `starts` makes it invalid. `values` are the
 * keys that follow their own rule; a read and an upgrade both judge a file by it.
 */
export function datesOrderErrors(
	values: Readonly<Record<string, unknown>>,
	source: Pick<ReadSource, "keyLines">,
): Diagnostic[] {
	const { starts, ends } = values;
	if (typeof starts !== "string" || typeof ends !== "string" || ends >= starts) return [];
	return [
		{
			code: "validation.bad_value",
			severity: "error",
			message: `\`ends\` is ${ends}, before \`starts\`, ${starts}; it must be the same day or later.`,
			...locate(source)("ends"),
		},
	];
}

/**
 * The checks of a cycle file beyond its keys' own rules (ADR 0031): `ends` before `starts` makes it invalid; two
 * readable cycles whose dates share a day, made by hand, each get the warning `cycle.overlap`.
 */
function checkCycles(files: readonly CycleFile[]): CycleFile[] {
	const extra = new Map<CycleFile, Diagnostic[]>(files.map((file) => [file, []]));
	for (const file of files) extra.get(file)?.push(...datesOrderErrors(file.values, file));
	const dated = files.flatMap((file) => {
		const dates = datesOf(file);
		return dates === null ? [] : [{ file, dates }];
	});
	for (const one of dated) {
		for (const other of dated) {
			if (other === one || !overlaps(one.dates, other.dates)) continue;
			extra.get(one.file)?.push({
				code: "cycle.overlap",
				severity: "warning",
				message: `Its dates (${one.dates.starts} to ${one.dates.ends}) overlap ${shownOf(other.file)}'s (${other.dates.starts} to ${other.dates.ends}); a day can be in one cycle only.`,
				...locate(one.file)("starts"),
			});
		}
	}
	return files.map((file) => {
		const more = extra.get(file) ?? [];
		return more.length === 0
			? file
			: { ...file, diagnostics: sortDiagnostics([...file.diagnostics, ...more]) };
	});
}

/** A cycle file's ID, or the ID its name starts with, or its file. */
export function shownOf(file: CycleFile): string {
	return file.fields.id ?? recordNameId(CYCLE, file.name) ?? file.fields.file;
}

/**
 * Every cycle file of the project, checked on its own and against the others, by `starts` (files without readable
 * dates last, by the number in their ID).
 */
export async function loadCycles(
	content: ContentReader,
	project: ProjectDetail,
): Promise<Outcome<CycleFile[]>> {
	const loaded = await loadRecords(
		CYCLE,
		{
			list: (root) => content.listCycleFiles(root),
			read: (root, name) => content.readCycleFile(root, name),
		},
		project,
	);
	if (!loaded.ok) return loaded;
	// A stable sort: files with the same start, or without dates, keep their ID order.
	const checked = checkCycles(loaded.value);
	return success(
		checked
			.map((file, index) => ({ file, index, starts: datesOf(file)?.starts ?? null }))
			.sort((a, b) => {
				if (a.starts !== b.starts) {
					if (a.starts === null) return 1;
					if (b.starts === null) return -1;
					return a.starts < b.starts ? -1 : 1;
				}
				return a.index - b.index;
			})
			.map(({ file }) => file),
	);
}

/** What a read that only links issues to their cycles has: the cycle files, or none and `cycles.unreadable`. */
export interface ReadableCycles {
	readonly cycles: Outcome<CycleFile[]>;
	readonly files: readonly CycleFile[];
	readonly warnings: readonly Diagnostic[];
}

/** The project's cycles for a read that links issues to them: a folder that can't be read is a warning (ADR 0031). */
export async function readCyclesForLinks(
	content: ContentReader,
	project: ProjectDetail,
): Promise<ReadableCycles> {
	const cycles = await loadCycles(content, project);
	if (cycles.ok) return { cycles, files: cycles.value, warnings: [] };
	return {
		cycles,
		files: [],
		warnings: [{ code: "cycles.unreadable", severity: "warning", message: cycles.error.message }],
	};
}

/** A cycle reference: its ID (`cycle-12`, any case) or UID. */
export function parseCycleRef(ref: string, field = "ref"): Outcome<RecordRef> {
	return parseRecordRef(CYCLE, ref, field);
}

/** A cycle's name: its title, else "Cycle 12" from its ID. */
function nameOf(file: CycleFile): string | null {
	const title = titleOf(file);
	if (title !== null) return title;
	const id = file.fields.id ?? recordNameId(CYCLE, file.name);
	return id === null ? null : `Cycle ${id.slice(PREFIX.length + 1)}`;
}

/** The cycle a file's values describe, with its phase from `today` and its progress over `issues`. */
export function cycleDetailOf(
	file: CycleFile,
	issues: readonly IssueFile[],
	states: readonly WorkflowState[],
	today: string,
): CycleDetail {
	const record = recordDetail(CYCLE, file, issues, states);
	const dates = datesOf(file);
	const phase = dates === null ? null : phaseOf(dates, today);
	// Key order is the JSON order: the summary fields first, then the rest of the file.
	return {
		uid: record.uid,
		id: record.id,
		title: titleOf(file),
		name: nameOf(file),
		starts: dates?.starts ?? stringValue(file, "starts"),
		ends: dates?.ends ?? stringValue(file, "ends"),
		phase,
		days: dates === null ? null : daysBetween(dates.starts, dates.ends) + 1,
		days_left: dates !== null && phase === "current" ? daysBetween(today, dates.ends) + 1 : null,
		starts_in: dates !== null && phase === "upcoming" ? daysBetween(today, dates.starts) : null,
		file: record.file,
		state: record.state,
		valid: record.valid,
		diagnostics: record.diagnostics,
		revision: record.revision,
		updated_at: record.updated_at,
		progress: record.progress,
		project_uid: record.project_uid,
		created_at: record.created_at,
		body: record.body,
	};
}

/** A date key's value when it follows its rule, even with the other one broken or the two the wrong way round. */
function stringValue(file: CycleFile, key: "starts" | "ends"): string | null {
	const value = file.values[key];
	return typeof value === "string" ? value : null;
}

/** The issue's cycle as a link, with its ID, name, dates and phase; null when it has none. */
export function cycleLinkOf(
	files: readonly CycleFile[],
	uid: string | null,
	today: string,
): CycleLink | null {
	if (uid === null) return null;
	const found = files.find(({ fields }) => fields.uid === uid);
	if (found === undefined) {
		return { uid, resolved: false, id: null, name: null, starts: null, ends: null, phase: null };
	}
	const dates = datesOf(found);
	return {
		uid,
		resolved: true,
		id: found.fields.id,
		name: nameOf(found),
		starts: dates?.starts ?? null,
		ends: dates?.ends ?? null,
		phase: dates === null ? null : phaseOf(dates, today),
	};
}

/** The issues with `link.cycle_unresolved` where their `cycle_uid` names no cycle file (ADR 0031). */
export function withCycleLinks(
	issues: readonly IssueFile[],
	cycles: readonly CycleFile[],
): IssueFile[] {
	return withRecordLinks(CYCLE, issues, cycles);
}

/** A reference that names a cycle by when it is: `current` or `next`, any case; null for an ID or UID. */
export function relativeCycle(ref: string): "current" | "next" | null {
	const word = typeof ref === "string" ? ref.trim().toLowerCase() : "";
	return word === "current" || word === "next" ? word : null;
}

/**
 * The cycle `current` or `next` names on `today`: the one holding today, or the first one starting after today. None
 * is `not_found.cycle`; two current ones (an overlap made by hand) are `cycle.overlap`.
 */
export function cycleWhen(
	files: readonly CycleFile[],
	when: "current" | "next",
	today: string,
	project: ProjectDetail,
	ref: string,
): Outcome<CycleFile> {
	const dated = files.flatMap((file) => {
		const dates = datesOf(file);
		return dates === null ? [] : [{ file, dates }];
	});
	const matches =
		when === "current"
			? dated.filter(({ dates }) => phaseOf(dates, today) === "current")
			: dated
					.filter(({ dates }) => dates.starts > today)
					.sort((a, b) => (a.dates.starts < b.dates.starts ? -1 : 1))
					.slice(0, 1);
	const [match] = matches;
	if (match === undefined) {
		return failure(
			"not_found.cycle",
			when === "current"
				? `${project.key ?? project.path} has no current cycle on ${today}.`
				: `${project.key ?? project.path} has no cycle starting after ${today}.`,
			{
				hint: "Run `shipfr cycle list` to see the project's cycles, or `shipfr cycle create` to add one.",
				details: { ref, today },
			},
		);
	}
	if (matches.length > 1) {
		return failure(
			"cycle.overlap",
			`${matches.map(({ file }) => shownOf(file)).join(" and ")} both hold ${today}: their dates overlap, so ${when} names no one cycle.`,
			{
				hint: "Change one cycle's dates with `shipfr cycle edit`, or name the cycle by its ID.",
				details: {
					ref,
					today,
					cycles: matches.map(({ file, dates }) => ({
						uid: file.fields.uid,
						id: file.fields.id,
						...dates,
					})),
				},
			},
		);
	}
	return success(match.file);
}

/** A cycle an issue is put in, as asked: a reference, or `current` or `next` from the local date (ADR 0031). */
export type CycleAsk =
	| RecordRef
	| { readonly kind: "when"; readonly when: "current" | "next"; readonly ref: string };

/** A cycle as asked for an issue: its ID, UID, `current` or `next`; null takes the issue out of its cycle. */
export function parseCycleAsk(given: string | null): Outcome<CycleAsk | null> {
	if (given === null) return success(null);
	if (typeof given !== "string") {
		return failure(
			"invalid_input",
			"A cycle must be its ID, such as cycle-1, its UID, current or next.",
			{ details: { field: "cycle", value: given } },
		);
	}
	const when = relativeCycle(given);
	if (when !== null) return success({ kind: "when", when, ref: given });
	return parseCycleRef(given, "cycle");
}

/**
 * The cycle `issue list --cycle` keeps the issues of: `current` or `next` from `today`, or the one a reference names.
 * A read never refuses a cycle for its problems (only writes do): a file with a readable UID and ID is used, and its
 * diagnostics come back as warnings naming the file. One without a readable UID or ID can't be matched, and is refused.
 */
export function resolveCycleFilter(
	files: readonly CycleFile[],
	asked: CycleAsk,
	today: string,
	project: ProjectDetail,
): Outcome<{
	readonly uid: string;
	readonly id: string;
	readonly warnings: readonly Diagnostic[];
}> {
	let file: CycleFile;
	if (asked.kind === "when") {
		const found = cycleWhen(files, asked.when, today, project, asked.ref);
		if (!found.ok) return found;
		file = found.value;
	} else {
		const found = resolveRecord(CYCLE, files, asked, project);
		if (!found.ok) return found;
		file = found.value.file;
	}
	const id = file.fields.id ?? recordNameId(CYCLE, file.name);
	if (file.fields.uid === null || id === null) {
		return failure(
			"validation.failed",
			`${id ?? asked.ref} (${file.fields.file}) has no readable ${file.fields.uid === null ? "uid" : "id"}, so its issues can't be found until the file is fixed.`,
			{ details: { file: file.fields.file, diagnostics: file.diagnostics } },
		);
	}
	const warnings = file.diagnostics
		.filter((d) => d.severity !== "note")
		.map((d) => ({
			...d,
			severity: "warning" as const,
			message: `${id} (${file.fields.file}): ${d.message}`,
		}));
	return success({ uid: file.fields.uid, id, warnings });
}

/**
 * The cycle an issue is to be put in, from the project's cycle files: `current` or `next` from `today`, or the one a
 * reference names; an invalid file is refused with its diagnostics, as an epic is (`resolveLinkTarget`).
 */
export function resolveCycleAsk(
	files: readonly CycleFile[],
	asked: CycleAsk,
	today: string,
	project: ProjectDetail,
): Outcome<{ readonly uid: string; readonly id: string }> {
	if (asked.kind === "when") {
		const found = cycleWhen(files, asked.when, today, project, asked.ref);
		if (!found.ok) return found;
		const id = found.value.fields.id ?? recordNameId(CYCLE, found.value.name);
		const uidOf = found.value.fields.uid;
		const errors = found.value.diagnostics.filter((d) => d.severity === "error");
		if (uidOf === null || id === null || errors.length > 0) {
			return failure(
				"validation.failed",
				`${shownOf(found.value)} (${found.value.fields.file}) is invalid, so no issue can be put in it until the file is fixed.`,
				{ details: { file: found.value.fields.file, diagnostics: found.value.diagnostics } },
			);
		}
		return success({ uid: uidOf, id });
	}
	const found = resolveLinkTarget(CYCLE, files, asked, project);
	return found.ok ? success({ uid: found.value.uid, id: found.value.id }) : found;
}
