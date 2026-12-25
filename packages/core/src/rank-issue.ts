import type {
	ClaimHolder,
	IssueRank,
	Outcome,
	ProjectDetail,
	RankedIssue,
	RankIssueInput,
	RankPlace,
} from "@shipfr/contracts";
import { attributionOf, parseActor, parseHolder } from "./claims.ts";
import { parseExpectedRevision } from "./edit-issue.ts";
import { publish } from "./events.ts";
import { parseIdempotencyKey } from "./idempotency.ts";
import { fileNameId, numbersOfId } from "./issue-ids.ts";
import { type IssueFile, summarizeIssue } from "./issue-view.ts";
import {
	byNumber,
	findIssue,
	loadProjectIssues,
	numberPlaceOf,
	parseIssueRef,
	refOf,
} from "./issues.ts";
import {
	isCycleWrite,
	isDescriptorWrite,
	isEpicWrite,
	isExecutionWrite,
	isMilestoneWrite,
	isReleaseWrite,
	journaledWrite,
} from "./journal.ts";
import { success } from "./outcome.ts";
import type {
	Clock,
	ContentStore,
	EventSink,
	GitReader,
	ProjectLocks,
	Registry,
	RuntimeStore,
} from "./ports.ts";
import { entryOf, viewProject } from "./project-view.ts";
import { numberKey } from "./rank.ts";
import { moveInOrder, type OrderedFile, type OrderMoved, parsePlace } from "./rank-move.ts";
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
 * there (so an anchor that moved since the caller looked is followed), and makes the move (`moveInOrder`).
 */
export async function rankIssue(
	ports: RankPorts,
	project: ProjectDetail,
	input: Omit<RankIssueInput, "scope">,
): Promise<Outcome<IssueRank>> {
	const ref = parseIssueRef(input.ref);
	if (!ref.ok) return ref;
	const asked = parsePlace("issue", input, parseIssueRef);
	if (!asked.ok) return asked;
	const { place, anchor: anchorRef } = asked.value;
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
				const ordered = files.map(orderedOf);
				const named = (name: string): OrderedIssue =>
					ordered.find((file) => file.name === name) as OrderedIssue;
				let anchor: { file: OrderedIssue; ref: string } | null = null;
				if (anchorRef !== null) {
					const located = findIssue(files, anchorRef, current, "Rank");
					if (!located.ok) return located;
					anchor = { file: named(located.value.name), ref: input.anchor as string };
				}
				const moved = await moveInOrder<OrderedIssue>({
					noun: "issue",
					files: ordered,
					tie: (a, b) => byNumber(a.issue, b.issue),
					nextNumberKey: nextNumberKey(files),
					moved: named(found.value.name),
					place,
					anchor,
					expected: expected.value,
					session,
					blockedFor: (file) =>
						session.blocked.filter(
							(entry) =>
								!isDescriptorWrite(entry) &&
								!isExecutionWrite(entry) &&
								!isMilestoneWrite(entry) &&
								!isEpicWrite(entry) &&
								!isCycleWrite(entry) &&
								!isReleaseWrite(entry) &&
								(entry.file === file.name ||
									(entry.issueUid !== null && entry.issueUid === file.uid)),
						),
					dropWrite: (id) => ports.runtime.dropWrite(id),
					edit: (name, edit, journal) =>
						ports.content.editIssueFields(current.path, name, edit, journal),
					written: (file, revision) =>
						publish(ports.events, {
							kind: "issue.edited",
							origin: "shipfr",
							project: { uid: current.uid, key: current.key, path: current.path },
							issue: { uid: file.uid, id: file.id, file: file.name, previous_file: null },
							revision,
							fields: ["rank"],
							...by,
						}),
				});
				return moved.ok ? success(resultOf(current, place, moved.value)) : moved;
			},
		);
		return decorate(written, gate.value, undefined);
	});
}

/** An issue file as a move in the order sees it, with the issue itself. */
interface OrderedIssue extends OrderedFile {
	readonly issue: IssueFile;
}

function orderedOf(issue: IssueFile): OrderedIssue {
	const { name, detail } = issue;
	return {
		name,
		file: detail.file,
		shown: detail.id ?? fileNameId(name) ?? detail.uid ?? name,
		uid: detail.uid,
		id: detail.id,
		title: detail.title,
		rank: detail.rank ?? null,
		numberKey: numberPlaceOf(issue),
		state: detail.state,
		diagnostics: detail.diagnostics,
		revision: detail.revision,
		updatedAt: detail.updated_at,
		issue,
	};
}

/** The result, from the project's order as it is after the move. */
function resultOf(
	project: ProjectDetail,
	to: RankPlace,
	done: OrderMoved<OrderedIssue>,
): IssueRank {
	const { moved } = done;
	const beside = (file: OrderedIssue | null): RankedIssue | null =>
		file === null ? null : rankedOf(file);
	return {
		project: refOf(project),
		issue: summarizeIssue({
			...moved.issue.detail,
			rank: moved.rank,
			revision: moved.revision,
			updated_at: moved.updatedAt,
			diagnostics: moved.diagnostics,
		}),
		change: done.change,
		to,
		previous_rank: done.previousRank,
		rank: moved.rank,
		position: done.position,
		previous: beside(done.previous),
		next: beside(done.next),
		rebalanced: done.rebalanced.map(rankedOf),
		previous_revision: done.previousRevision,
		revision: done.revision,
	};
}

function rankedOf({ uid, id, title, rank }: OrderedIssue): RankedIssue {
	return { uid, id, title, rank };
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
