import {
	FORMAT_VERSION,
	type Outcome,
	type PlanDecision,
	type ProjectDetail,
	REVIEW_REASON_MAX,
	REVIEWS_FOLDER,
	type ReviewAdd,
	type ReviewPlanInput,
	type ReviewVia,
} from "@shipfr/contracts";
import { formatNewFile, parseSource, readPlan, reviewSealMessage } from "@shipfr/markdown";
import { publish } from "./events.ts";
import { parseIdempotencyKey } from "./idempotency.ts";
import { findIssue, loadIssues, parseIssueRef, refOf } from "./issues.ts";
import { journaledWrite } from "./journal.ts";
import { failure, success } from "./outcome.ts";
import type {
	Clock,
	ContentStore,
	EventSink,
	GitReader,
	IdGenerator,
	NewIssueField,
	ProjectLocks,
	Registry,
	ReviewSeals,
	RuntimeStore,
} from "./ports.ts";
import { entryOf, viewProject } from "./project-view.ts";
import { nextReviewId } from "./reviews.ts";
import { wholeSeconds } from "./time.ts";
import { isSingleLine } from "./values.ts";
import { decorate, gateWrite } from "./worktree.ts";
import { checkProjectWritable } from "./writable.ts";

interface ReviewPorts {
	readonly content: ContentStore;
	readonly registry: Registry;
	readonly git: GitReader;
	readonly locks: ProjectLocks;
	readonly clock: Clock;
	readonly ids: IdGenerator;
	readonly runtime: RuntimeStore;
	readonly seals: ReviewSeals;
	readonly events?: EventSink;
}

/** How often a name that appeared after the scan is numbered again before giving up, as for comments. */
const ATTEMPTS = 3;

const PLAN_REVISION = /^sha256:[0-9a-f]{64}$/;
const encoder = new TextEncoder();

/**
 * A person approves, or asks for changes to, the plan revision they were shown (ADR 0026). Only a person's surface
 * may send it: `via` is `web` (the service sets it for a browser call) or `terminal` (the CLI in a terminal, and the
 * service accepts it only from a token call carrying that mark); anything else is `review.person_required`. Under the
 * project lock, core reads the issue's plan: a revision other than the one shown is `conflict.stale_revision` and
 * nothing is written. Then it takes the issue's next number (`<issue ID>-r<n>`), seals the review with the data
 * folder's key and creates the file, never over another; the issue file is not written. With an idempotency key, a
 * repeated call returns the first one's result.
 */
export async function reviewPlan(
	ports: ReviewPorts,
	project: ProjectDetail,
	input: Omit<ReviewPlanInput, "scope">,
): Promise<Outcome<ReviewAdd>> {
	const author = parseAuthor(input.author);
	if (!author.ok) return author;
	const ref = parseIssueRef(input.ref);
	if (!ref.ok) return ref;
	const decision = parseDecision(input.decision);
	if (!decision.ok) return decision;
	if (typeof input.plan_revision !== "string" || !PLAN_REVISION.test(input.plan_revision)) {
		return failure(
			"invalid_input",
			"A review names the plan revision it was made on: sha256: and 64 hex digits.",
			{
				hint: "Show the plan with `shipfr issue plan <ref>` and review the revision it gives.",
				details: { field: "plan_revision" },
			},
		);
	}
	const shown = input.plan_revision;
	const reason = parseReason(decision.value, input.reason);
	if (!reason.ok) return reason;
	const key = parseIdempotencyKey(input.idempotency_key);
	if (!key.ok) return key;
	const keyed =
		key.value === null
			? null
			: {
					key: key.value,
					operation: "review.add" as const,
					projectUid: project.uid,
					// The author is not compared: the same person may resend from the other surface.
					input: {
						ref: input.ref,
						decision: decision.value,
						plan_revision: shown,
						reason: reason.value,
						idempotency_key: key.value,
					},
				};
	return ports.locks.withProjectLock(project.uid, async () => {
		// A paused project writes nothing and settles no journal entry (ADR 0008).
		const gate = await gateWrite(ports, project);
		if (!gate.ok) return gate;
		return decorate(
			await journaledWrite<ReviewAdd>(ports, project, "review.add", keyed, async (session) => {
				// Read again under the lock: the plan may have changed since the person was shown it.
				const current = await viewProject(ports.content, entryOf(project));
				const writable = checkProjectWritable(current);
				if (!writable.ok) return writable;
				const issues = await loadIssues(ports.content, current);
				if (!issues.ok) return issues;
				const found = findIssue(issues.value, ref.value, current, "Review");
				if (!found.ok) return found;
				const { uid: issueUid, id: issueId, file } = found.value.detail;
				if (issueUid === null || issueId === null) {
					return failure(
						"validation.failed",
						`${file} has no valid \`uid\` or \`id\`, so a review can't name it.`,
						{
							hint: `Fix ${file} so \`shipfr issue show\` reads it, then review again.`,
							details: { file },
						},
					);
				}
				const plan = readPlan(found.value.detail.body ?? "");
				if (plan === null || plan.revision !== shown) {
					return failure(
						"conflict.stale_revision",
						plan === null
							? `${issueId} has no plan now, so the plan ${short(shown)} can't be reviewed; nothing was written.`
							: `${issueId}'s plan changed since it was shown: it is ${short(plan.revision)} now, not ${short(shown)}. Nothing was written.`,
						{
							hint: `Read the plan as it is now (\`shipfr issue plan ${issueId}\`), then review that.`,
							details: { field: "plan", current_revision: plan?.revision ?? null },
						},
					);
				}
				const uid = ports.ids.uuid();
				const createdAt = wholeSeconds(ports.clock.now());
				const body = `${plan.text}\n`;
				let name = "";
				for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
					const listed = await ports.content.listReviewFiles(current.path);
					if (listed.kind === "unreadable") {
						return failure(
							"io.failure",
							`${REVIEWS_FOLDER} at ${current.path} can't be read: ${listed.message}.`,
							{ details: { path: current.path } },
						);
					}
					const id = nextReviewId(
						issueId,
						listed.names,
						await frontmatterIds(ports, current, issueId, listed.names),
					);
					name = `${id}.md`;
					const unsealed = newFields(
						{ uid, id, projectUid: current.uid, issueUid, createdAt },
						decision.value,
						shown,
						reason.value,
						author.value,
					);
					// The seal is of the file as it will be read back (ADR 0026), so it checks whatever the quoting.
					const parsed = parseSource(formatNewFile(unsealed, body));
					if (!parsed.ok) {
						return failure(
							"internal",
							"The review ShipFR planned doesn't parse; nothing was written.",
						);
					}
					const seal = await ports.seals.seal(reviewSealMessage(parsed.data, parsed.body));
					const fields = [...unsealed, { key: "seal", value: seal, quote: true }];
					const reviewFile = `${REVIEWS_FOLDER}/${name}`;
					const planned = (revision: string): ReviewAdd => ({
						project: refOf(current),
						issue: { uid: issueUid, id: issueId },
						review: {
							id,
							uid,
							file: reviewFile,
							decision: decision.value,
							plan_revision: shown,
							reason: reason.value,
							move: null,
							actor: author.value.actor,
							agent: null,
							via: author.value.via,
							session: null,
							created_at: createdAt,
							standing: "verified",
							unverified: null,
							body: plan.text,
							revision,
							diagnostics: [],
						},
						state: decision.value,
					});
					const write = await ports.content.createReviewFile(
						current.path,
						name,
						{ fields, body },
						session.attempt({
							issueUid,
							issueId,
							expectedRevision: null,
							planned: (written) => planned(written.newRevision),
						}),
					);
					if (write.kind === "exists") {
						await session.discard();
						continue;
					}
					session.wrote();
					publish(ports.events, {
						kind: "review.added",
						origin: "shipfr",
						project: { uid: current.uid, key: current.key, path: current.path },
						issue: { uid: issueUid, id: issueId, file: found.value.name, previous_file: null },
						revision: write.revision,
						fields: null,
						actor: author.value.actor,
						review: { uid, id, file: reviewFile, decision: decision.value },
					});
					return success(planned(write.revision));
				}
				return failure(
					"conflict.issue_exists",
					`${REVIEWS_FOLDER}/${name} appeared while ShipFR was creating it, ${ATTEMPTS} times; nothing was written.`,
					{
						hint: "Another program is writing review files here. Try again when it has finished.",
						details: { file: `${REVIEWS_FOLDER}/${name}` },
					},
				);
			}),
			gate.value,
			undefined,
		);
	});
}

/** A plan revision as messages show it: `sha256:` and the first 12 hex digits. */
function short(revision: string): string {
	return revision.slice(0, "sha256:".length + 12);
}

/**
 * The `id`s in the frontmatter of the issue's review files, read under the lock, so a file a person named otherwise
 * still holds its number. Only files whose names already say they are the issue's are read.
 */
async function frontmatterIds(
	ports: ReviewPorts,
	project: ProjectDetail,
	issueId: string,
	names: readonly string[],
): Promise<(string | null)[]> {
	const prefix = `${issueId.toLowerCase()}-r`;
	const ids: (string | null)[] = [];
	for (const name of names) {
		if (!name.toLowerCase().startsWith(prefix)) continue;
		const read = await ports.content.readReviewFile(project.path, name);
		if (read.kind !== "read" || !read.source.ok) continue;
		const id = read.source.data.id;
		ids.push(typeof id === "string" ? id : null);
	}
	return ids;
}

/** ADR 0026's keys in the order ShipFR writes them, but for `seal`, which follows them. */
function newFields(
	identity: {
		readonly uid: string;
		readonly id: string;
		readonly projectUid: string;
		readonly issueUid: string;
		readonly createdAt: string;
	},
	decision: PlanDecision,
	planRevision: string,
	reason: string | null,
	author: { readonly actor: string; readonly via: ReviewVia },
): NewIssueField[] {
	return [
		{ key: "schema_version", value: FORMAT_VERSION },
		{ key: "uid", value: identity.uid, quote: true },
		{ key: "id", value: identity.id, quote: true },
		{ key: "project_uid", value: identity.projectUid, quote: true },
		{ key: "issue_uid", value: identity.issueUid, quote: true },
		{ key: "decision", value: decision },
		{ key: "plan_revision", value: planRevision, quote: true },
		...(reason === null ? [] : [{ key: "reason", value: reason, quote: true }]),
		{ key: "actor", value: author.actor, quote: true },
		{ key: "via", value: author.via },
		{ key: "created_at", value: identity.createdAt, quote: true },
	];
}

function parseDecision(decision: unknown): Outcome<PlanDecision> {
	return decision === "approved" || decision === "changes_requested"
		? success(decision)
		: failure("invalid_input", "A review of the plan is approved or changes_requested.", {
				details: { field: "decision" },
			});
}

/** A change request's reason: required, one line, at most `REVIEW_REASON_MAX` bytes. An approval takes none. */
function parseReason(decision: PlanDecision, reason: unknown): Outcome<string | null> {
	if (decision === "approved") {
		return reason === undefined || reason === null
			? success(null)
			: failure("invalid_input", "An approval takes no reason; comment on the issue instead.", {
					details: { field: "reason" },
				});
	}
	if (typeof reason !== "string" || reason.trim() === "") {
		return failure("invalid_input", "A change request says what to change: give a reason.", {
			hint: "Pass --reason <text>.",
			details: { field: "reason" },
		});
	}
	const text = reason.trim();
	if (!isSingleLine(text)) {
		return failure("invalid_input", "A change request's reason is one line.", {
			hint: "Put the longer text in a comment on the issue, and the gist in the reason.",
			details: { field: "reason" },
		});
	}
	const bytes = encoder.encode(text).length;
	if (bytes > REVIEW_REASON_MAX) {
		return failure(
			"invalid_input",
			`The reason is ${bytes} bytes; a reason holds at most ${REVIEW_REASON_MAX} bytes.`,
			{ details: { field: "reason", bytes, max_bytes: REVIEW_REASON_MAX } },
		);
	}
	return success(text);
}

/**
 * Who reviews: a person's actor, and the surface (`web` or `terminal`). Any other `via` is an agent's interface, or a
 * CLI without a terminal: `review.person_required`, before anything else is read (ADR 0026).
 */
function parseAuthor(
	author: ReviewPlanInput["author"] | undefined,
): Outcome<{ readonly actor: string; readonly via: ReviewVia }> {
	const via = author !== null && typeof author === "object" ? author.via : undefined;
	if (via !== "web" && via !== "terminal") {
		return failure(
			"review.person_required",
			"Only a person approves a plan or asks for changes: from the web issue page, or with the CLI in a terminal. Nothing was written.",
			{
				hint: "Open the issue in the web app (`shipfr open`), or run `shipfr issue approve <ref>` yourself in a terminal, without --json.",
				details: { via: typeof via === "string" ? via : null },
			},
		);
	}
	const actor = author?.actor;
	if (typeof actor !== "string" || actor.trim() !== actor || actor === "" || !isSingleLine(actor)) {
		return failure(
			"invalid_input",
			"The review's author has no valid actor: a non-empty single line.",
			{
				details: { field: "author.actor" },
			},
		);
	}
	return success({ actor, via });
}
