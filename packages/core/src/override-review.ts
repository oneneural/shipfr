import {
	FORMAT_VERSION,
	type MoveReason,
	type Outcome,
	type OverrideVia,
	PERSON_GATES,
	type ProjectDetail,
	REVIEWS_FOLDER,
	type SkippedReason,
} from "@shipfr/contracts";
import { formatNewFile, parseSource, reviewSealMessage } from "@shipfr/markdown";
import { folderFailure } from "./link-out.ts";
import { failure, success } from "./outcome.ts";
import type { ContentReader, NewIssueField, ReviewSeals } from "./ports.ts";
import { nextReviewId } from "./reviews.ts";

// The reviews a move writes with it (ADR 0026): the `override` review of a refused move made with `--override --reason`
// (Overrides), and the `reopened` review of a move out of Done (Reopening).

/**
 * Whether an override of these refusal reasons needs a person (ADR 0026, call E): one of them is a gate only a person
 * may stand in for, a missing plan approval.
 */
export function overrideNeedsPerson(reasons: readonly Pick<MoveReason, "code">[]): boolean {
	return reasons.some((reason) => PERSON_GATES.includes(reason.code));
}

/** The refusal's reasons as the review records them: each code and message, in the refusal's order. */
export function skippedOf(reasons: readonly MoveReason[]): SkippedReason[] {
	return reasons.map(({ code, message }) => ({ code, message }));
}

/**
 * The issue's next review number now, `<issue ID>-r<n>` (ADR 0026): one more than the highest among its review file
 * names and the `id`s in their frontmatter, read under the lock, so a gap is never filled.
 */
export async function nextReviewIdNow(
	content: ContentReader,
	project: ProjectDetail,
	issueId: string,
	/** The IDs of the decisions given here: a number is never used again, though its file is missing. */
	recorded: readonly string[],
): Promise<Outcome<string>> {
	const listed = await content.listReviewFiles(project.path);
	if (listed.kind === "unreadable") {
		return folderFailure(REVIEWS_FOLDER, project.path, listed);
	}
	return success(
		nextReviewId(issueId, listed.names, [
			...(await frontmatterIds(content, project, issueId, listed.names)),
			...recorded,
		]),
	);
}

/**
 * The `id`s in the frontmatter of the issue's review files, read under the lock, so a file a person named otherwise
 * still holds its number. Only files whose names already say they are the issue's are read.
 */
async function frontmatterIds(
	content: ContentReader,
	project: ProjectDetail,
	issueId: string,
	names: readonly string[],
): Promise<(string | null)[]> {
	const prefix = `${issueId.toLowerCase()}-r`;
	const ids: (string | null)[] = [];
	for (const name of names) {
		if (!name.toLowerCase().startsWith(prefix)) continue;
		const read = await content.readReviewFile(project.path, name);
		if (read.kind !== "read" || !read.source.ok) continue;
		const id = read.source.data.id;
		ids.push(typeof id === "string" ? id : null);
	}
	return ids;
}

/** What a move's review records (an override's or a reopen's, ADR 0026), besides its identity. */
export interface MoveReviewRecord {
	readonly decision: "override" | "reopened";
	readonly uid: string;
	readonly id: string;
	readonly projectUid: string;
	readonly issueUid: string;
	readonly createdAt: string;
	/** The plan's revision when the move was made; null when the issue has no plan. */
	readonly planRevision: string | null;
	readonly move: { readonly from: string; readonly to: string };
	/** The reasons an override skipped; none for a reopen. */
	readonly refused: readonly SkippedReason[];
	/** Why: required for an override, optional for a reopen. */
	readonly reason: string | null;
	readonly actor: string;
	readonly agent: string | null;
	readonly session: string | null;
	/** How the move was made: an override's `terminal` or `cli`; a reopen's also `web` or `mcp <client>`. */
	readonly via: OverrideVia | string;
}

/**
 * A move review's frontmatter in ADR 0026's order (an `override`, or a `reopened` review), sealed with the data
 * folder's key as every review ShipFR writes is; its body is empty. The seal is of the file as it will be read back, so
 * it checks whatever the quoting.
 */
export async function moveReviewFields(
	seals: ReviewSeals,
	record: MoveReviewRecord,
): Promise<Outcome<NewIssueField[]>> {
	const unsealed: NewIssueField[] = [
		{ key: "schema_version", value: FORMAT_VERSION },
		{ key: "uid", value: record.uid, quote: true },
		{ key: "id", value: record.id, quote: true },
		{ key: "project_uid", value: record.projectUid, quote: true },
		{ key: "issue_uid", value: record.issueUid, quote: true },
		{ key: "decision", value: record.decision },
		{ key: "plan_revision", value: record.planRevision, quote: true },
		{ key: "move", value: { from: record.move.from, to: record.move.to } },
		...(record.decision === "override"
			? [{ key: "refused", value: record.refused.map(({ code, message }) => ({ code, message })) }]
			: []),
		...(record.reason === null ? [] : [{ key: "reason", value: record.reason, quote: true }]),
		{ key: "actor", value: record.actor, quote: true },
		...(record.agent === null ? [] : [{ key: "agent", value: record.agent, quote: true }]),
		{ key: "via", value: record.via, quote: record.via.includes(" ") },
		...(record.session === null ? [] : [{ key: "session", value: record.session, quote: true }]),
		{ key: "created_at", value: record.createdAt, quote: true },
	];
	const parsed = parseSource(formatNewFile(unsealed, ""));
	if (!parsed.ok) {
		return failure(
			"internal",
			`The ${record.decision === "override" ? "override" : "reopen"} review ShipFR planned doesn't parse; nothing was written.`,
		);
	}
	const seal = await seals.seal(reviewSealMessage(parsed.data, parsed.body));
	return success([...unsealed, { key: "seal", value: seal, quote: true }]);
}
