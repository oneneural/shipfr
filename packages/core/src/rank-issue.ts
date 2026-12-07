import {
	type ClaimHolder,
	type IssueRank,
	type Outcome,
	type ProjectDetail,
	RANK_PLACES,
	type RankedIssue,
	type RankIssueInput,
	type RankPlace,
} from "@shipfr/contracts";
import { attributionOf, parseActor, parseHolder } from "./claims.ts";
import { parseExpectedRevision, short } from "./edit-issue.ts";
import { publish } from "./events.ts";
import { parseIdempotencyKey } from "./idempotency.ts";
import { fileNameId, numbersOfId } from "./issue-ids.ts";
import { type IssueFile, summarizeIssue } from "./issue-view.ts";
import { byPlace, findIssue, loadProjectIssues, parseIssueRef, placeOf, refOf } from "./issues.ts";
import {
	interrupted,
	isCycleWrite,
	isDescriptorWrite,
	isEpicWrite,
	isExecutionWrite,
	isMilestoneWrite,
	isReleaseWrite,
	journaledWrite,
	type WriteSession,
} from "./journal.ts";
import { failure, success } from "./outcome.ts";
import type {
	Clock,
	ContentStore,
	EventSink,
	GitReader,
	InterruptedWrite,
	ProjectLocks,
	Registry,
	RuntimeStore,
} from "./ports.ts";
import { entryOf, viewProject } from "./project-view.ts";
import { numberKey, type OrderEntry, planRank } from "./rank.ts";
import { checkWorkflowValid } from "./workflow.ts";
import { decorate, gateWrite } from "./worktree.ts";
import { checkProjectWritable } from "./writable.ts";

interface RankPorts {
	readonly content: ContentStore;
	readonly registry: Registry;
	readonly git: GitReader;
	readonly locks: ProjectLocks;
	readonly clock: Clock;
	readonly runtime: RuntimeStore;
	readonly events?: EventSink;
}

/**
 * Moves an issue in its project's manual order (ADR 0018, SHIP-289.1). Under the project lock, after the branch gate
 * and the settling of interrupted writes, core reads every issue file again, finds the moved issue and the anchor
 * there (so an anchor that moved since the caller looked is followed), and plans the rank from the order as it is now:
 * one rank between the new neighbours, or a rebalance of the run of ranked issues around the place. A rebalance writes
 * its files first, each a journaled splice of `rank` alone, in the order that keeps the run's order after every write;
 * then the moved issue's `rank` is spliced in, or inserted as one line. No other byte of any file changes.
 */
export async function rankIssue(
	ports: RankPorts,
	project: ProjectDetail,
	input: Omit<RankIssueInput, "scope">,
): Promise<Outcome<IssueRank>> {
	const ref = parseIssueRef(input.ref);
	if (!ref.ok) return ref;
	const to = input.to as unknown;
	if (typeof to !== "string" || !RANK_PLACES.includes(to as RankPlace)) {
		return failure(
			"invalid_input",
			`Say where the issue goes: ${RANK_PLACES.join(", ")}; found ${JSON.stringify(input.to)}.`,
			{ details: { field: "to", value: input.to ?? null } },
		);
	}
	const place = to as RankPlace;
	const needsAnchor = place === "before" || place === "after";
	if (needsAnchor && input.anchor === undefined) {
		return failure("invalid_input", `A move ${place} another issue names that issue.`, {
			hint: `Give the issue to go ${place} (the CLI's --${place} <ref>).`,
			details: { field: "anchor" },
		});
	}
	if (!needsAnchor && input.anchor !== undefined) {
		return failure("invalid_input", `A move to ${place} names no other issue.`, {
			details: { field: "anchor", value: input.anchor },
		});
	}
	const anchorRef = input.anchor === undefined ? null : parseIssueRef(input.anchor);
	if (anchorRef !== null && !anchorRef.ok) return anchorRef;
	const expected = parseExpectedRevision(input.expected_revision);
	if (!expected.ok) return expected;
	const key = parseIdempotencyKey(input.idempotency_key);
	if (!key.ok) return key;
	let holder: ClaimHolder | null = null;
	if (input.holder !== undefined) {
		const parsed = parseHolder(input.holder);
		if (!parsed.ok) return parsed;
		holder = parsed.value;
	}
	let actor: string | null = null;
	if (input.actor !== undefined) {
		const parsed = parseActor(input.actor);
		if (!parsed.ok) return parsed;
		actor = parsed.value;
	}
	const by = attributionOf(holder, actor);
	const { holder: _holder, actor: _actor, ...submitted } = input;
	const keyed =
		key.value === null
			? null
			: {
					key: key.value,
					operation: "issue.rank" as const,
					projectUid: project.uid,
					input: { ...submitted, idempotency_key: key.value },
				};

	return ports.locks.withProjectLock(project.uid, async () => {
		// A paused project writes nothing and settles no journal entry (ADR 0008).
		const gate = await gateWrite(ports, project);
		if (!gate.ok) return gate;
		const written = await journaledWrite<IssueRank>(
			ports,
			project,
			"issue.rank",
			keyed,
			async (session) => {
				const current = await viewProject(ports.content, entryOf(project));
				const writable = checkProjectWritable(current);
				if (!writable.ok) return writable;
				const read = await loadProjectIssues(ports.content, current);
				if (!read.ok) return read;
				// While the workflow is invalid every issue write is refused (ADR 0012).
				const workflow = checkWorkflowValid(current, read.value.workflow);
				if (!workflow.ok) return workflow;
				const files = read.value.files;
				const found = findIssue(files, ref.value, current, "Rank");
				if (!found.ok) return found;
				const moved = files.find((file) => file.name === found.value.name) as IssueFile;
				const shown = shownOf(moved);
				let anchor: IssueFile | null = null;
				if (anchorRef !== null) {
					const located = findIssue(files, anchorRef.value, current, "Rank");
					if (!located.ok) return located;
					anchor = files.find((file) => file.name === located.value.name) as IssueFile;
					if (anchor.name === moved.name) {
						return failure(
							"invalid_input",
							`${shown} can't go ${place} itself. Nothing was written.`,
							{ details: { field: "anchor", value: input.anchor } },
						);
					}
				}

				// An issue whose interrupted write found it changed is written again only by a move that names its current
				// revision, as for `issue edit`.
				const blockedFor = (file: IssueFile): InterruptedWrite[] =>
					session.blocked.filter(
						(entry) =>
							!isDescriptorWrite(entry) &&
							!isExecutionWrite(entry) &&
							!isMilestoneWrite(entry) &&
							!isEpicWrite(entry) &&
							!isCycleWrite(entry) &&
							!isReleaseWrite(entry) &&
							(entry.file === file.name ||
								(entry.issueUid !== null && entry.issueUid === file.detail.uid)),
					);
				const blocks = blockedFor(moved);
				if (blocks.length > 0) {
					const acknowledged =
						expected.value !== null && (moved.detail.revision?.startsWith(expected.value) ?? false);
					const first = blocks[0] as InterruptedWrite;
					if (!acknowledged)
						return interrupted(shown, moved.detail.file, moved.detail.revision, first);
					for (const entry of blocks) await ports.runtime.dropWrite(entry.id);
				}
				const refused = unwritable(moved);
				if (refused !== null) return refused;
				const revision = moved.detail.revision as string;
				if (expected.value !== null && !revision.startsWith(expected.value)) {
					return stale(shown, moved.detail.file, expected.value, revision);
				}

				const order = [...files].sort(byPlace);
				const others = order.filter((file) => file.name !== moved.name);
				const previousRank = moved.detail.rank ?? null;
				const unchanged = (): Outcome<IssueRank> =>
					success(result(current, order, moved, place, previousRank, revision, revision, []));

				let rank: string | null = null;
				let writes: readonly { readonly file: IssueFile; readonly rank: string }[] = [];
				if (place === "none") {
					if (previousRank === null && !hasBadRank(moved)) return unchanged();
				} else {
					const at =
						place === "top"
							? 0
							: place === "bottom"
								? others.length
								: others.indexOf(anchor as IssueFile) + (place === "after" ? 1 : 0);
					const entries: OrderEntry[] = others.map((file) => ({
						place: placeOf(file),
						ranked: file.detail.rank != null,
					}));
					const firstUnplaced = entries.findIndex((entry) => entry.place === null);
					const target = Math.min(at, firstUnplaced === -1 ? entries.length : firstUnplaced);
					// Already there: the same neighbours on both sides. A bad rank is replaced all the same (ADR 0018).
					if (placeOf(moved) !== null && order.indexOf(moved) === target && !hasBadRank(moved)) {
						return unchanged();
					}
					const plan = planRank(entries, at, nextNumberKey(files));
					if (plan === null) return noRoom(shown, place, anchor);
					rank = plan.rank;
					if (plan.kind === "rebalance") {
						writes = plan.writes.map(({ index, rank: next }) => ({
							file: others[index] as IssueFile,
							rank: next,
						}));
						// Every file of the rebalance must be writable, or none is written.
						for (const { file } of writes) {
							const entry = blockedFor(file)[0];
							const problem =
								unwritable(file) ??
								(entry === undefined
									? null
									: interrupted<never>(
											shownOf(file),
											file.detail.file,
											file.detail.revision,
											entry,
										));
							if (problem !== null) return rebalanceRefused(shown, file, problem);
						}
					}
				}

				// The rebalance first, each file on its own journal entry, then the moved issue.
				const rebalanced: { file: IssueFile; rank: string; revision: string }[] = [];
				for (const write of writes) {
					const done = await writeRank(ports, current, session, write.file, write.rank, false, by);
					if (!done.ok) return done;
					rebalanced.push({ ...write, revision: done.value.revision });
				}
				const done = await writeRank(ports, current, session, moved, rank, true, by);
				if (!done.ok) return done;
				const after = (file: IssueFile, next: string | null, now: string): IssueFile => ({
					...file,
					detail: { ...file.detail, rank: next, revision: now },
				});
				const ranked = new Map<string, IssueFile>(
					rebalanced.map((write) => [
						write.file.name,
						after(write.file, write.rank, write.revision),
					]),
				);
				const movedNow = after(moved, rank, done.value.revision);
				const movedView: IssueFile = {
					...movedNow,
					detail: { ...movedNow.detail, updated_at: done.value.modifiedAt },
				};
				ranked.set(moved.name, movedView);
				const final = files.map((file) => ranked.get(file.name) ?? file).sort(byPlace);
				return success(
					result(
						current,
						final,
						movedView,
						place,
						previousRank,
						revision,
						done.value.revision,
						rebalanced.map(({ file, rank: next }) => rankedOf(after(file, next, ""))),
					),
				);
			},
		);
		return decorate(written, gate.value, undefined);
	});
}

/** The result, from the project's order as it is after the move. */
function result(
	project: ProjectDetail,
	order: readonly IssueFile[],
	moved: IssueFile,
	to: RankPlace,
	previousRank: string | null,
	previousRevision: string,
	revision: string,
	rebalanced: readonly RankedIssue[],
): IssueRank {
	const index = order.findIndex((file) => file.name === moved.name);
	const neighbour = (file: IssueFile | undefined): RankedIssue | null =>
		file === undefined ? null : rankedOf(file);
	return {
		project: refOf(project),
		issue: summarizeIssue(moved.detail),
		change: revision === previousRevision ? "unchanged" : "replaced",
		to,
		previous_rank: previousRank,
		rank: moved.detail.rank ?? null,
		position: index + 1,
		previous: neighbour(order[index - 1]),
		next: neighbour(order[index + 1]),
		rebalanced,
		previous_revision: previousRevision,
		revision,
	};
}

function rankedOf({ detail }: IssueFile): RankedIssue {
	return { uid: detail.uid, id: detail.id, title: detail.title, rank: detail.rank ?? null };
}

/**
 * Splices `rank` into one issue file, or inserts it as one line, journaled; null writes `null` (ADR 0001's clear).
 * A rebalance's file ends its journal entry at once; the moved issue's stays open for the key.
 */
async function writeRank(
	ports: RankPorts,
	project: ProjectDetail,
	session: WriteSession,
	file: IssueFile,
	rank: string | null,
	last: boolean,
	by: ReturnType<typeof attributionOf>,
): Promise<Outcome<{ readonly revision: string; readonly modifiedAt: string | null }>> {
	const { detail, name } = file;
	const shown = shownOf(file);
	const revision = detail.revision as string;
	if (rank === (detail.rank ?? null) && !hasBadRank(file)) {
		return success({ revision, modifiedAt: detail.updated_at });
	}
	const write = await ports.content.editIssueFields(
		project.path,
		name,
		{ fields: [{ key: "rank", value: rank, quote: true }], expectedRevision: revision },
		session.attempt({ issueUid: detail.uid, issueId: detail.id, expectedRevision: revision }),
	);
	switch (write.kind) {
		case "written":
			session.wrote();
			if (!last) await session.finish();
			publish(ports.events, {
				kind: "issue.edited",
				origin: "shipfr",
				project: { uid: project.uid, key: project.key, path: project.path },
				issue: { uid: detail.uid, id: detail.id, file: name, previous_file: null },
				revision: write.revision,
				fields: ["rank"],
				...by,
			});
			return success({ revision: write.revision, modifiedAt: write.modifiedAt });
		case "unchanged":
			return success({ revision, modifiedAt: detail.updated_at });
		case "stale":
			return stale(shown, detail.file, revision, write.currentRevision);
		case "review_exists":
			// Only an issue edit that writes a review with it (an override, ADR 0026) gets this.
			throw new Error("a review was written with an edit that asked for none");
		case "missing":
			return failure("not_found.issue", `${detail.file} was removed while ShipFR was ranking it.`, {
				details: { file: detail.file },
			});
		case "refused":
			return failure(
				"edit.refused",
				`${shown} (${detail.file}) is written in a way ShipFR can't change by replacing its rank, so it was not ranked.`,
				{
					hint: "Write `rank` as one plain value in an editor; the problem below says what stops ShipFR.",
					details: { file: detail.file, diagnostics: write.diagnostics },
				},
			);
	}
}

/** The number key the next new top-level issue will get: a move to the bottom stays below it (ADR 0018). */
function nextNumberKey(files: readonly IssueFile[]): string | null {
	let highest = 0n;
	for (const { name, detail } of files) {
		const id = detail.id ?? fileNameId(name);
		if (id === null) continue;
		const first = BigInt(numbersOfId(id)[0] as string);
		if (first > highest) highest = first;
	}
	return numberKey(`X-${highest + 1n}`);
}

/** True when the file's `rank` is there but isn't a rank (`rank.invalid`): it reads as none, yet a write replaces it. */
function hasBadRank({ detail }: IssueFile): boolean {
	return detail.diagnostics.some((diagnostic) => diagnostic.code === "rank.invalid");
}

function shownOf({ name, detail }: IssueFile): string {
	return detail.id ?? fileNameId(name) ?? detail.uid ?? name;
}

/** Why ShipFR won't write this file, or null when it would. */
function unwritable({ name, detail }: IssueFile): Outcome<never> | null {
	const shown = detail.id ?? fileNameId(name) ?? detail.uid ?? name;
	if (detail.state === "read_only") {
		return failure(
			"schema.unsupported",
			`${shown} (${detail.file}) uses a newer file format than this ShipFR supports, so it is never written.`,
			{
				hint: "Update ShipFR to rank it.",
				details: { file: detail.file, diagnostics: detail.diagnostics },
			},
		);
	}
	if (detail.state === "invalid" || detail.revision === null) {
		return failure(
			"validation.failed",
			`${shown} (${detail.file}) has problems, so ShipFR won't write it until they are fixed.`,
			{
				hint: `Fix the errors below in an editor; \`shipfr issue show ${shown}\` lists them.`,
				details: { file: detail.file, diagnostics: detail.diagnostics },
			},
		);
	}
	return null;
}

/**
 * No rank ShipFR can write sorts in the place asked (SHIP-292): its neighbours have no rank, and readable IDs so long
 * their number keys pass the longest rank. Nothing is written.
 */
function noRoom(shown: string, place: RankPlace, anchor: IssueFile | null): Outcome<never> {
	const where = anchor === null ? `to the ${place}` : `${place} ${shownOf(anchor)}`;
	return failure(
		"invalid_input",
		`${shown} can't go ${where}: the issues on either side have no rank and IDs too long for a rank to fit between them. Nothing was written.`,
		{
			hint: "Move one of those issues first so it has a rank, or move this one somewhere else.",
			details: { field: anchor === null ? "to" : "anchor", reason: "no_room" },
		},
	);
}

/** A rebalance would have to write a file ShipFR won't write: nothing is written. */
function rebalanceRefused(shown: string, file: IssueFile, problem: Outcome<never>): Outcome<never> {
	const cause = problem.ok ? "" : problem.error.message;
	return failure(
		problem.ok ? "internal" : problem.error.code,
		`Moving ${shown} there needs room made in the order by re-ranking ${shownOf(file)}, which ShipFR can't write: ${cause} Nothing was written.`,
		{
			hint: `Fix ${file.detail.file}, or move ${shown} somewhere else.`,
			details: problem.ok ? {} : { ...problem.error.details, rebalance: true },
		},
	);
}

function stale(shown: string, file: string, expected: string, current: string): Outcome<never> {
	return failure(
		"conflict.stale_revision",
		`${shown} changed since revision ${short(expected)}: it is now ${short(current)}. Nothing was written.`,
		{
			hint: `Run \`shipfr issue show ${shown}\` to see the change, then rank it again.`,
			details: { file, expected_revision: expected, current_revision: current },
		},
	);
}
