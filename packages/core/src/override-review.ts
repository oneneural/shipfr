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
import { failure, success } from "./outcome.ts";
import type { ContentReader, NewIssueField, ReviewSeals } from "./ports.ts";
import { nextReviewId } from "./reviews.ts";

// The `override` review a refused move made with `--override --reason` writes with it (ADR 0026, Overrides).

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
): Promise<Outcome<string>> {
	const listed = await content.listReviewFiles(project.path);
	if (listed.kind === "unreadable") {
		return failure(
			"io.failure",
			`${REVIEWS_FOLDER} at ${project.path} can't be read: ${listed.message}.`,
			{ details: { path: project.path } },
		);
	}
	return success(
		nextReviewId(
			issueId,
			listed.names,
			await frontmatterIds(content, project, issueId, listed.names),
		),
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

/** What an override review records, besides its identity. */
export interface OverrideRecord {
	readonly uid: string;
	readonly id: string;
	readonly projectUid: string;
	readonly issueUid: string;
	readonly createdAt: string;
	/** The plan's revision when the move was made; null when the issue has no plan. */
	readonly planRevision: string | null;
	readonly move: { readonly from: string; readonly to: string };
	readonly refused: readonly SkippedReason[];
	readonly reason: string;
	readonly actor: string;
	readonly agent: string | null;
	readonly session: string | null;
	readonly via: OverrideVia;
}

/**
 * An override review's frontmatter in ADR 0026's order, sealed with the data folder's key as every review ShipFR
 * writes is; its body is empty. The seal is of the file as it will be read back, so it checks whatever the quoting.
 */
export async function overrideReviewFields(
	seals: ReviewSeals,
	record: OverrideRecord,
): Promise<Outcome<NewIssueField[]>> {
	const unsealed: NewIssueField[] = [
		{ key: "schema_version", value: FORMAT_VERSION },
		{ key: "uid", value: record.uid, quote: true },
		{ key: "id", value: record.id, quote: true },
		{ key: "project_uid", value: record.projectUid, quote: true },
		{ key: "issue_uid", value: record.issueUid, quote: true },
		{ key: "decision", value: "override" },
		{ key: "plan_revision", value: record.planRevision, quote: true },
		{ key: "move", value: { from: record.move.from, to: record.move.to } },
		{ key: "refused", value: record.refused.map(({ code, message }) => ({ code, message })) },
		{ key: "reason", value: record.reason, quote: true },
		{ key: "actor", value: record.actor, quote: true },
		...(record.agent === null ? [] : [{ key: "agent", value: record.agent, quote: true }]),
		{ key: "via", value: record.via },
		...(record.session === null ? [] : [{ key: "session", value: record.session, quote: true }]),
		{ key: "created_at", value: record.createdAt, quote: true },
	];
	const parsed = parseSource(formatNewFile(unsealed, ""));
	if (!parsed.ok) {
		return failure(
			"internal",
			"The override review ShipFR planned doesn't parse; nothing was written.",
		);
	}
	const seal = await seals.seal(reviewSealMessage(parsed.data, parsed.body));
	return success([...unsealed, { key: "seal", value: seal, quote: true }]);
}
