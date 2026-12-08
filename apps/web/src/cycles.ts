import { answerLost } from "@shipfr/client";
import type {
	CreateCycleInput,
	CycleCreate,
	CycleEdit,
	CycleMoveUnfinished,
	CyclePhase,
	CycleSummary,
	EditCycleInput,
	MoveUnfinishedInput,
	Outcome,
} from "@shipfr/contracts";
import { NO_FOLDER, service } from "./api.ts";
import { newKey } from "./edits.ts";

/** A cycle's phase in words. */
export const CYCLE_PHASE_LABEL: Readonly<Record<CyclePhase, string>> = {
	current: "Current",
	upcoming: "Upcoming",
	past: "Past",
};

/**
 * What the app names a cycle by in a URL and a write: its UID, which two files never share in a valid project, else
 * its ID; null for a file with neither, which can't be opened.
 */
export function cycleRef(cycle: Pick<CycleSummary, "id" | "uid">): string | null {
	return cycle.uid ?? cycle.id;
}

/** `3 days`, `1 day`. */
export function days(count: number): string {
	return `${count} ${count === 1 ? "day" : "days"}`;
}

/** Where a cycle is in time, in words: `3 days left`, `Starts in 5 days`, `Ended` or nothing for unreadable dates. */
export function whenText(cycle: Pick<CycleSummary, "phase" | "days_left" | "starts_in">): string {
	if (cycle.phase === "current") {
		return cycle.days_left === null ? "Current" : `${days(cycle.days_left)} left`;
	}
	if (cycle.phase === "upcoming") {
		return cycle.starts_in === null ? "Upcoming" : `Starts in ${days(cycle.starts_in)}`;
	}
	return cycle.phase === "past" ? "Ended" : "";
}

/** `Nov 29 – Dec 12`, read as dates without a time zone, or the dates as written when they don't read. */
export function datesText(cycle: {
	readonly starts: string | null;
	readonly ends: string | null;
}): string {
	const show = (date: string | null): string => {
		if (date === null || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return date ?? "?";
		return new Date(`${date}T00:00:00Z`).toLocaleDateString(undefined, {
			month: "short",
			day: "numeric",
			timeZone: "UTC",
		});
	};
	return `${show(cycle.starts)} to ${show(cycle.ends)}`;
}

/** The cycles in the order the page shows them: current first, then upcoming by start, then past, latest first. */
export function cycleSections(
	cycles: readonly CycleSummary[],
): readonly { readonly phase: CyclePhase | null; readonly cycles: readonly CycleSummary[] }[] {
	const of = (phase: CyclePhase | null) => cycles.filter((cycle) => cycle.phase === phase);
	return [
		{ phase: "current" as const, cycles: of("current") },
		{ phase: "upcoming" as const, cycles: of("upcoming") },
		{ phase: "past" as const, cycles: [...of("past")].reverse() },
		{ phase: null, cycles: of(null) },
	].filter((section) => section.cycles.length > 0);
}

/** A cycle as a picker or filter offers it: its UID (what an issue stores), ID, name and phase. */
export interface CycleChoice {
	readonly uid: string;
	readonly id: string;
	readonly title: string | null;
	readonly phase: CyclePhase | null;
	/**
	 * Why no issue can be put in it, which the service would refuse: its file is invalid (unreadable dates too) or
	 * read-only. Null when it takes issues. A filter still offers such a cycle; a picker shows it disabled.
	 */
	readonly unusable: string | null;
}

/** Why a cycle can't take issues, or null when it can. */
function unusableOf(cycle: CycleSummary): string | null {
	if (cycle.state === "read_only") return "Read-only: a newer ShipFR wrote it";
	if (!cycle.valid || cycle.phase === null) return "Its file has problems to fix first";
	return null;
}

/**
 * The cycles a picker or filter offers: each with a UID and an ID, current first, then upcoming, then past, and
 * whether it can take issues.
 */
export function cycleChoices(cycles: readonly CycleSummary[]): readonly CycleChoice[] {
	return cycleSections(cycles).flatMap((section) =>
		section.cycles.flatMap((cycle) =>
			cycle.uid === null || cycle.id === null
				? []
				: [
						{
							uid: cycle.uid,
							id: cycle.id,
							title: cycle.name,
							phase: cycle.phase,
							unusable: unusableOf(cycle),
						},
					],
		),
	);
}

/**
 * The cycles `current` and `next` name, as `issue list --cycle` resolves them (ADR 0031): the one cycle holding today
 * (none when two overlap) and the first starting after today, by the phases the service gave for its today. A UID
 * that is null names no cycle, so a filter by it keeps no issue, as core's does.
 */
export function relativeCycles(cycles: readonly Pick<CycleSummary, "uid" | "phase" | "starts">[]): {
	readonly current: string | null;
	readonly next: string | null;
} {
	const current = cycles.filter((cycle) => cycle.phase === "current");
	const [next] = cycles
		.filter((cycle) => cycle.phase === "upcoming" && cycle.starts !== null)
		.sort((a, b) => ((a.starts ?? "") < (b.starts ?? "") ? -1 : 1));
	return {
		current: current.length === 1 ? (current[0]?.uid ?? null) : null,
		next: next?.uid ?? null,
	};
}

/**
 * The words a filter may name a cycle by besides its ID (ADR 0031): its UID, and `current` or `next` when it is the
 * one they name.
 */
export function cycleNames(
	uid: string,
	when: { readonly current: string | null; readonly next: string | null },
): string[] {
	return [
		uid,
		...(when.current === uid ? ["current"] : []),
		...(when.next === uid ? ["next"] : []),
	];
}

/** The dates a new cycle gets when left as they are (ADR 0031): the day after the latest ends, as long as it. */
export function nextDates(
	cycles: readonly CycleSummary[],
): { readonly starts: string; readonly ends: string } | null {
	let latest: { starts: string; ends: string } | null = null;
	for (const cycle of cycles) {
		if (cycle.starts === null || cycle.ends === null || cycle.phase === null) continue;
		if (latest === null || cycle.ends > latest.ends)
			latest = { starts: cycle.starts, ends: cycle.ends };
	}
	if (latest === null) return null;
	const day = (date: string, add: number): string =>
		new Date(Date.parse(`${date}T00:00:00Z`) + add * 86_400_000).toISOString().slice(0, 10);
	const length = Math.round(
		(Date.parse(`${latest.ends}T00:00:00Z`) - Date.parse(`${latest.starts}T00:00:00Z`)) /
			86_400_000,
	);
	const starts = day(latest.ends, 1);
	return { starts, ends: day(starts, length) };
}

const scopeOf = (projectUid: string) => ({ cwd: NO_FOLDER, project: projectUid });

/**
 * Creates a cycle from the browser (ADR 0031, through ADR 0020's browser routes, as the local user). The write has an
 * idempotency key, so a lost answer is sent once more with the same key.
 */
export async function createCycle(
	projectUid: string,
	fields: Pick<CreateCycleInput, "starts" | "ends" | "title">,
): Promise<Outcome<CycleCreate>> {
	const input: CreateCycleInput = {
		scope: scopeOf(projectUid),
		...fields,
		idempotency_key: newKey(),
	};
	const outcome = await service.createCycle(input);
	return answerLost(outcome) ? service.createCycle(input) : outcome;
}

/** What the cycle page changes: its title (null removes it), dates or body. */
export type CycleChange = Pick<EditCycleInput, "title" | "starts" | "ends" | "body">;

/** Changes a cycle's fields under the revision the page read; a lost answer goes once more with the same key. */
export async function editCycleFields(
	projectUid: string,
	ref: string,
	change: CycleChange,
	revision: string,
): Promise<Outcome<CycleEdit>> {
	const input: EditCycleInput = {
		scope: scopeOf(projectUid),
		ref,
		...change,
		expected_revision: revision,
		idempotency_key: newKey(),
	};
	const outcome = await service.editCycle(input);
	return answerLost(outcome) ? service.editCycle(input) : outcome;
}

/**
 * Moves a cycle's unfinished issues to the next cycle, each its own issue edit; the answer says how each went. The key
 * makes a resend move none twice.
 */
export async function moveUnfinished(
	projectUid: string,
	ref: string,
): Promise<Outcome<CycleMoveUnfinished>> {
	const input: MoveUnfinishedInput = { scope: scopeOf(projectUid), ref, idempotency_key: newKey() };
	const outcome = await service.moveUnfinished(input);
	return answerLost(outcome) ? service.moveUnfinished(input) : outcome;
}
