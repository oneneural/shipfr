import {
	type Diagnostic,
	type IssueState,
	type Outcome,
	RANK_PLACES,
	type RankPlace,
} from "@shipfr/contracts";
import { short } from "./edit-issue.ts";
import { interrupted, type WriteSession } from "./journal.ts";
import { failure, success } from "./outcome.ts";
import type { FieldsEdit, InterruptedWrite, IssueWrite, WriteJournal } from "./ports.ts";
import { nullLast, type OrderEntry, planRank } from "./rank.ts";

// A move in a manual order (ADR 0018), for every record that keeps one: a project's issues, and its milestones. What
// a move asks, where it lands, the rebalance that makes room and the writes in their order are the same; each kind of
// record gives its files, how one is spliced, and what tells its clients.

/** The kinds of record with a manual order, as messages and commands name them. */
type OrderedNoun = "issue" | "milestone";

/** One file of an order, as a move sees it. */
export interface OrderedFile {
	/** Its name in its folder. */
	readonly name: string;
	/** Its path from the project root, as messages name it. */
	readonly file: string;
	/** What messages call it: its ID, else its UID or its name. */
	readonly shown: string;
	readonly uid: string | null;
	readonly id: string | null;
	readonly title: string | null;
	/** Its stored rank; null for none, or a bad one. */
	readonly rank: string | null;
	/** Where it sorts with no rank: its number key; null for a file with no readable number. */
	readonly numberKey: string | null;
	readonly state: IssueState;
	readonly diagnostics: readonly Diagnostic[];
	readonly revision: string | null;
	readonly updatedAt: string | null;
}

/** Where a file sorts: its rank, else its number key; null when it has neither, so it sorts last. */
function placeOf(file: OrderedFile): string | null {
	return file.rank ?? file.numberKey;
}

/** Where a move asks to go, checked: the place, and the record it goes beside for `before` and `after`. */
export function parsePlace<Ref>(
	noun: OrderedNoun,
	input: { readonly to: RankPlace; readonly anchor?: string },
	parseRef: (ref: string) => Outcome<Ref>,
): Outcome<{ readonly place: RankPlace; readonly anchor: Ref | null }> {
	const to = input.to as unknown;
	if (typeof to !== "string" || !RANK_PLACES.includes(to as RankPlace)) {
		return failure(
			"invalid_input",
			`Say where the ${noun} goes: ${RANK_PLACES.join(", ")}; found ${JSON.stringify(input.to)}.`,
			{ details: { field: "to", value: input.to ?? null } },
		);
	}
	const place = to as RankPlace;
	const needsAnchor = place === "before" || place === "after";
	if (needsAnchor && input.anchor === undefined) {
		return failure("invalid_input", `A move ${place} another ${noun} names that ${noun}.`, {
			hint: `Give the ${noun} to go ${place} (the CLI's --${place} <ref>).`,
			details: { field: "anchor" },
		});
	}
	if (!needsAnchor && input.anchor !== undefined) {
		return failure("invalid_input", `A move to ${place} names no other ${noun}.`, {
			details: { field: "anchor", value: input.anchor },
		});
	}
	if (input.anchor === undefined) return success({ place, anchor: null });
	const anchor = parseRef(input.anchor);
	return anchor.ok ? success({ place, anchor: anchor.value }) : anchor;
}

/** A move ready to make, under the project lock: the files as they are now, and what this kind of record brings. */
export interface OrderMove<F extends OrderedFile> {
	readonly noun: OrderedNoun;
	readonly files: readonly F[];
	/** Settles two files with the same place (ADR 0018), the same way on every machine. */
	readonly tie: (a: F, b: F) => number;
	/** The number key the next new record will get: a move to the bottom stays below it. */
	readonly nextNumberKey: string | null;
	readonly moved: F;
	readonly place: RankPlace;
	/** The file it goes beside, for `before` and `after`, with the reference the caller gave. */
	readonly anchor: { readonly file: F; readonly ref: string } | null;
	/** The moved file's revision the caller read, when it named one. */
	readonly expected: string | null;
	readonly session: WriteSession;
	/** The interrupted writes of this kind of file that found it changed: which of the session's are about `file`. */
	readonly blockedFor: (file: F) => readonly InterruptedWrite[];
	readonly dropWrite: (id: string) => Promise<void>;
	/** Splices the fields into the file, as the kind's own edit does. */
	readonly edit: (name: string, edit: FieldsEdit, journal: WriteJournal) => Promise<IssueWrite>;
	/** Tells the kind's clients that a file's rank was written. */
	readonly written: (file: F, revision: string) => void;
}

/** What a move did. */
export interface OrderMoved<F extends OrderedFile> {
	/** `unchanged` when the record was already in the place, or had no rank to clear: nothing was written. */
	readonly change: "replaced" | "unchanged";
	readonly previousRank: string | null;
	readonly previousRevision: string;
	readonly revision: string;
	/** The moved file as it is now. */
	readonly moved: F;
	/** Its 1-based place in the order now, and the files beside it. */
	readonly position: number;
	readonly previous: F | null;
	readonly next: F | null;
	/** The other files a rebalance re-ranked, in the order they were written. */
	readonly rebalanced: readonly F[];
}

/**
 * Makes a move (ADR 0018), under the project lock. The rank is planned from the order as it is now: one rank between
 * the new neighbours, or a rebalance of the run of ranked files around the place. A rebalance writes its files first,
 * each a journaled splice of `rank` alone, in the order that keeps the run's order after every write; then the moved
 * file's `rank` is spliced in, or inserted as one line. No other byte of any file changes.
 */
export async function moveInOrder<F extends OrderedFile>(
	move: OrderMove<F>,
): Promise<Outcome<OrderMoved<F>>> {
	const { noun, files, moved, place, anchor, expected } = move;
	if (anchor !== null && anchor.file.name === moved.name) {
		return failure(
			"invalid_input",
			`${moved.shown} can't go ${place} itself. Nothing was written.`,
			{ details: { field: "anchor", value: anchor.ref } },
		);
	}

	// A file whose interrupted write found it changed is written again only by a move that names its current revision,
	// as for an edit.
	const blocks = move.blockedFor(moved);
	if (blocks.length > 0) {
		const acknowledged = expected !== null && (moved.revision?.startsWith(expected) ?? false);
		const first = blocks[0] as InterruptedWrite;
		if (!acknowledged) return interrupted(moved.shown, moved.file, moved.revision, first);
		for (const entry of blocks) await move.dropWrite(entry.id);
	}
	const refused = unwritable(noun, moved);
	if (refused !== null) return refused;
	const revision = moved.revision as string;
	if (expected !== null && !revision.startsWith(expected)) {
		return stale(noun, moved, expected, revision);
	}

	const byPlace = (a: F, b: F): number => nullLast(placeOf(a), placeOf(b)) || move.tie(a, b);
	const order = [...files].sort(byPlace);
	const result = (now: readonly F[], file: F, rebalanced: readonly F[]): OrderMoved<F> => {
		const index = now.findIndex((other) => other.name === file.name);
		return {
			change: file.revision === revision ? "unchanged" : "replaced",
			previousRank: moved.rank,
			previousRevision: revision,
			revision: file.revision as string,
			moved: file,
			position: index + 1,
			previous: now[index - 1] ?? null,
			next: now[index + 1] ?? null,
			rebalanced,
		};
	};
	const unchanged = (): Outcome<OrderMoved<F>> => success(result(order, moved, []));

	let rank: string | null = null;
	let writes: readonly { readonly file: F; readonly rank: string }[] = [];
	if (place === "none") {
		if (moved.rank === null && !hasBadRank(moved)) return unchanged();
	} else {
		const others = order.filter((file) => file.name !== moved.name);
		const at =
			place === "top"
				? 0
				: place === "bottom"
					? others.length
					: others.findIndex((file) => file.name === anchor?.file.name) +
						(place === "after" ? 1 : 0);
		const entries: OrderEntry[] = others.map((file) => ({
			place: placeOf(file),
			ranked: file.rank !== null,
		}));
		const firstUnplaced = entries.findIndex((entry) => entry.place === null);
		const target = Math.min(at, firstUnplaced === -1 ? entries.length : firstUnplaced);
		// Already there: the same neighbours on both sides. A bad rank is replaced all the same (ADR 0018).
		if (placeOf(moved) !== null && order.indexOf(moved) === target && !hasBadRank(moved)) {
			return unchanged();
		}
		const plan = planRank(entries, at, move.nextNumberKey);
		if (plan === null) return noRoom(noun, moved, place, anchor?.file ?? null);
		rank = plan.rank;
		if (plan.kind === "rebalance") {
			writes = plan.writes.map(({ index, rank: next }) => ({
				file: others[index] as F,
				rank: next,
			}));
			// Every file of the rebalance must be writable, or none is written.
			for (const { file } of writes) {
				const entry = move.blockedFor(file)[0];
				const problem =
					unwritable(noun, file) ??
					(entry === undefined
						? null
						: interrupted<never>(file.shown, file.file, file.revision, entry));
				if (problem !== null) return rebalanceRefused(moved, file, problem);
			}
		}
	}

	// The rebalance first, each file on its own journal entry, then the moved file.
	const rebalanced: F[] = [];
	for (const write of writes) {
		const done = await writeRank(move, write.file, write.rank, false);
		if (!done.ok) return done;
		rebalanced.push(done.value);
	}
	const done = await writeRank(move, moved, rank, true);
	if (!done.ok) return done;
	const now = new Map([...rebalanced, done.value].map((file) => [file.name, file]));
	return success(
		result(files.map((file) => now.get(file.name) ?? file).sort(byPlace), done.value, rebalanced),
	);
}

/**
 * Splices `rank` into one file, or inserts it as one line, journaled; null writes `null` (ADR 0001's clear). A
 * rebalance's file ends its journal entry at once; the moved one's stays open for the key. The file as it is after.
 */
async function writeRank<F extends OrderedFile>(
	move: OrderMove<F>,
	file: F,
	rank: string | null,
	last: boolean,
): Promise<Outcome<F>> {
	const { noun, session } = move;
	const revision = file.revision as string;
	if (rank === file.rank && !hasBadRank(file)) return success(file);
	const write = await move.edit(
		file.name,
		{ fields: [{ key: "rank", value: rank, quote: true }], expectedRevision: revision },
		session.attempt({ issueUid: file.uid, issueId: file.id, expectedRevision: revision }),
	);
	switch (write.kind) {
		case "written":
			session.wrote();
			if (!last) await session.finish();
			move.written(file, write.revision);
			return success({
				...file,
				rank,
				revision: write.revision,
				updatedAt: write.modifiedAt,
				diagnostics: file.diagnostics.filter(({ code }) => code !== "rank.invalid"),
			});
		case "unchanged":
			return success({ ...file, rank });
		case "stale":
			return stale(noun, file, revision, write.currentRevision);
		case "review_exists":
			// Only an issue edit that writes a review with it (an override, ADR 0026) gets this.
			throw new Error("a review was written with an edit that asked for none");
		case "missing":
			return failure(
				noun === "issue" ? "not_found.issue" : "not_found.milestone",
				`${file.file} was removed while ShipFR was ranking it.`,
				{ details: { file: file.file } },
			);
		case "refused":
			return failure(
				"edit.refused",
				`${file.shown} (${file.file}) is written in a way ShipFR can't change by replacing its rank, so it was not ranked.`,
				{
					hint: "Write `rank` as one plain value in an editor; the problem below says what stops ShipFR.",
					details: { file: file.file, diagnostics: write.diagnostics },
				},
			);
	}
}

/** True when the file's `rank` is there but isn't a rank (`rank.invalid`): it reads as none, yet a write replaces it. */
function hasBadRank({ diagnostics }: OrderedFile): boolean {
	return diagnostics.some((diagnostic) => diagnostic.code === "rank.invalid");
}

/** Why ShipFR won't write this file, or null when it would. */
function unwritable(noun: OrderedNoun, file: OrderedFile): Outcome<never> | null {
	const { shown, diagnostics } = file;
	if (file.state === "read_only") {
		return failure(
			"schema.unsupported",
			`${shown} (${file.file}) uses a newer file format than this ShipFR supports, so it is never written.`,
			{ hint: "Update ShipFR to rank it.", details: { file: file.file, diagnostics } },
		);
	}
	if (file.state === "invalid" || file.revision === null) {
		return failure(
			"validation.failed",
			`${shown} (${file.file}) has problems, so ShipFR won't write it until they are fixed.`,
			{
				hint: `Fix the errors below in an editor; \`shipfr ${noun} show ${shown}\` lists them.`,
				details: { file: file.file, diagnostics },
			},
		);
	}
	return null;
}

/**
 * No rank ShipFR can write sorts in the place asked (SHIP-292): its neighbours have no rank, and readable IDs so long
 * their number keys pass the longest rank. Nothing is written.
 */
function noRoom(
	noun: OrderedNoun,
	moved: OrderedFile,
	place: RankPlace,
	anchor: OrderedFile | null,
): Outcome<never> {
	const where = anchor === null ? `to the ${place}` : `${place} ${anchor.shown}`;
	return failure(
		"invalid_input",
		`${moved.shown} can't go ${where}: the ${noun}s on either side have no rank and IDs too long for a rank to fit between them. Nothing was written.`,
		{
			hint: `Move one of those ${noun}s first so it has a rank, or move this one somewhere else.`,
			details: { field: anchor === null ? "to" : "anchor", reason: "no_room" },
		},
	);
}

/** A rebalance would have to write a file ShipFR won't write: nothing is written. */
function rebalanceRefused(
	moved: OrderedFile,
	file: OrderedFile,
	problem: Outcome<never>,
): Outcome<never> {
	const cause = problem.ok ? "" : problem.error.message;
	return failure(
		problem.ok ? "internal" : problem.error.code,
		`Moving ${moved.shown} there needs room made in the order by re-ranking ${file.shown}, which ShipFR can't write: ${cause} Nothing was written.`,
		{
			hint: `Fix ${file.file}, or move ${moved.shown} somewhere else.`,
			details: problem.ok ? {} : { ...problem.error.details, rebalance: true },
		},
	);
}

function stale(
	noun: OrderedNoun,
	{ shown, file }: OrderedFile,
	expected: string,
	current: string,
): Outcome<never> {
	return failure(
		"conflict.stale_revision",
		`${shown} changed since revision ${short(expected)}: it is now ${short(current)}. Nothing was written.`,
		{
			hint: `Run \`shipfr ${noun} show ${shown}\` to see the change, then rank it again.`,
			details: { file, expected_revision: expected, current_revision: current },
		},
	);
}
