import type {
	MilestoneRank,
	Outcome,
	ProjectDetail,
	RankedMilestone,
	RankMilestoneInput,
} from "@shipfr/contracts";
import { parseExpectedRevision } from "./edit-issue.ts";
import { hasError } from "./frontmatter-rules.ts";
import { parseIdempotencyKey } from "./idempotency.ts";
import { refOf } from "./issues.ts";
import { isMilestoneWrite, journaledWrite } from "./journal.ts";
import { readWithIssues, summarizeMilestone } from "./milestone-views.ts";
import { type MilestonePorts, publishMilestones } from "./milestone-writes.ts";
import {
	byNumber,
	findMilestone,
	type MilestoneFile,
	milestoneNameId,
	nextMilestoneId,
	numberPlaceOf,
	parseMilestoneRef,
} from "./milestones.ts";
import { success } from "./outcome.ts";
import { entryOf, viewProject } from "./project-view.ts";
import { numberKey } from "./rank.ts";
import { moveInOrder, type OrderedFile, parsePlace } from "./rank-move.ts";
import { decorate, gateWrite } from "./worktree.ts";
import { checkProjectWritable } from "./writable.ts";

/**
 * Moves a milestone in its project's order of milestones (ADR 0018, SHIP-347.1), as `rankIssue` moves an issue: under
 * the project lock, core reads every milestone file again, finds the moved one and the anchor there, and makes the move
 * (`moveInOrder`). Done milestones keep their places, so a move can go beside one. No issue changes.
 */
export async function rankMilestone(
	ports: MilestonePorts,
	project: ProjectDetail,
	input: Omit<RankMilestoneInput, "scope" | "actor">,
): Promise<Outcome<MilestoneRank>> {
	const ref = parseMilestoneRef(input.ref);
	if (!ref.ok) return ref;
	const asked = parsePlace("milestone", input, (text) => parseMilestoneRef(text, "anchor"));
	if (!asked.ok) return asked;
	const { place, anchor: anchorRef } = asked.value;
	const expected = parseExpectedRevision(input.expected_revision);
	if (!expected.ok) return expected;
	const key = parseIdempotencyKey(input.idempotency_key);
	if (!key.ok) return key;
	const keyed =
		key.value === null
			? null
			: {
					key: key.value,
					operation: "milestone.rank" as const,
					projectUid: project.uid,
					input: { ...input, idempotency_key: key.value },
				};

	return ports.locks.withProjectLock(project.uid, async () => {
		// A paused project writes nothing and settles no journal entry (ADR 0008).
		const gate = await gateWrite(ports, project);
		if (!gate.ok) return gate;
		const written = await journaledWrite<MilestoneRank>(
			ports,
			project,
			"milestone.rank",
			keyed,
			async (session) => {
				const current = await viewProject(ports.content, entryOf(project));
				const writable = checkProjectWritable(current);
				if (!writable.ok) return writable;
				const read = await readWithIssues(ports.content, current);
				if (!read.ok) return read;
				const { milestones, detail } = read.value;
				const found = findMilestone(milestones, ref.value, current);
				if (!found.ok) return found;
				const ordered = milestones.map(orderedOf);
				const named = (name: string): OrderedMilestone =>
					ordered.find((file) => file.name === name) as OrderedMilestone;
				let anchor: { file: OrderedMilestone; ref: string } | null = null;
				if (anchorRef !== null) {
					const located = findMilestone(milestones, anchorRef, current);
					if (!located.ok) return located;
					anchor = { file: named(located.value.name), ref: input.anchor as string };
				}
				const done = await moveInOrder<OrderedMilestone>({
					noun: "milestone",
					files: ordered,
					tie: (a, b) => byNumber(a.milestone, b.milestone),
					nextNumberKey: numberKey(nextMilestoneId(milestones)),
					moved: named(found.value.name),
					place,
					anchor,
					expected: expected.value,
					session,
					blockedFor: (file) =>
						session.blocked.filter(
							(entry) =>
								isMilestoneWrite(entry) &&
								(entry.file === file.name ||
									(entry.issueUid !== null && entry.issueUid === file.uid)),
						),
					dropWrite: (id) => ports.runtime.dropWrite(id),
					edit: (name, edit, journal) =>
						ports.content.editMilestoneFields(current.path, name, edit, journal),
					written: () => publishMilestones(ports, current),
				});
				if (!done.ok) return done;
				const { moved, previous, next } = done.value;
				return success({
					project: refOf(current),
					milestone: {
						...summarizeMilestone(detail(moved.milestone)),
						rank: moved.rank,
						diagnostics: moved.diagnostics,
						revision: moved.revision,
						updated_at: moved.updatedAt,
					},
					change: done.value.change,
					to: place,
					previous_rank: done.value.previousRank,
					rank: moved.rank,
					position: done.value.position,
					previous: previous === null ? null : rankedOf(previous),
					next: next === null ? null : rankedOf(next),
					rebalanced: done.value.rebalanced.map(rankedOf),
					previous_revision: done.value.previousRevision,
					revision: done.value.revision,
				});
			},
		);
		return decorate(written, gate.value, undefined);
	});
}

/** A milestone file as a move in the order sees it, with the milestone itself. */
interface OrderedMilestone extends OrderedFile {
	readonly milestone: MilestoneFile;
}

function orderedOf(milestone: MilestoneFile): OrderedMilestone {
	const { name, fields, diagnostics, newerSchema } = milestone;
	return {
		name,
		file: fields.file,
		shown: fields.id ?? milestoneNameId(name) ?? fields.uid ?? name,
		uid: fields.uid,
		id: fields.id,
		title: fields.title,
		rank: fields.rank,
		numberKey: numberPlaceOf(milestone),
		state: newerSchema ? "read_only" : hasError(diagnostics) ? "invalid" : "ok",
		diagnostics,
		revision: fields.revision,
		updatedAt: fields.updated_at,
		milestone,
	};
}

function rankedOf({ uid, id, title, rank }: OrderedMilestone): RankedMilestone {
	return { uid, id, title, rank };
}
