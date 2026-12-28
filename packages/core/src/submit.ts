import {
	EXECUTIONS_FOLDER,
	type IssueSubmit,
	type MoveReason,
	type Outcome,
	type ProjectDetail,
	type SecretDetails,
	type SubmitIssueInput,
	stateLabel,
	type WorkflowDefinition,
	type WorkflowState,
} from "@shipfr/contracts";
import { type ClaimTarget, callerClaimOf, parseRequest, requireLiveClaim } from "./claims.ts";
import { loadCompletionFiles } from "./completion-gates.ts";
import { loadNamed, NO_LINKED } from "./cross-projects.ts";
import { parseExpectedRevision, short } from "./edit-issue.ts";
import { publish } from "./events.ts";
import type { PlaceRead } from "./execution-places.ts";
import { checkSubmitText } from "./execution-posts.ts";
import { type ExecutionPorts, recordSubmit } from "./execution-writes.ts";
import { parseIdempotencyKey } from "./idempotency.ts";
import { fileNameId } from "./issue-ids.ts";
import { findIssue, loadProjectIssues, parseIssueRef, refOf } from "./issues.ts";
import {
	interrupted,
	isCycleWrite,
	isDescriptorWrite,
	isEpicWrite,
	isExecutionWrite,
	isMilestoneWrite,
	isReleaseWrite,
	journaledWrite,
} from "./journal.ts";
import { moveReasons, needsCompletionFiles, refusedMove } from "./move.ts";
import { failure, success } from "./outcome.ts";
import type { InterruptedWrite, ReviewSeals } from "./ports.ts";
import { entryOf, viewProject } from "./project-view.ts";
import { newSecretIn, policyOf, secretRefusal } from "./secret-writes.ts";
import { checkWorkflowValid, parseState } from "./workflow.ts";
import { checkProjectWritable } from "./writable.ts";

/**
 * `issue submit` (ADR 0014, SHIP-93): the agent's last step, under the project lock the caller holds. Every value is
 * checked first. Then, under the lock and in one journaled write: the caller's live claim, in every workflow (the
 * fence); the issue's revision; the target, a `review` state; and ADR 0012's move rule. A refusal is every reason, and
 * nothing is written. Then the writes in order (call 10): the issue's status, then the execution's `Submitted` entry
 * and end, then the execution's end and the claim's release in one runtime transaction. A submit whose issue is in the
 * review state already moves nothing and finishes the rest, so a resend after a crash completes the job: its claim
 * outlives the settling, and an execution the crash left submitted is answered, never submitted twice.
 */
export async function submitIssue(
	ports: ExecutionPorts & { readonly seals: ReviewSeals },
	project: ProjectDetail,
	input: Omit<SubmitIssueInput, "scope" | "folder">,
	/** The submitting folder's workspace (ADR 0030), read before the lock. */
	place: PlaceRead | null = null,
): Promise<Outcome<IssueSubmit>> {
	const asked = parseRequest("renew", { holder: input.holder });
	if (!asked.ok) return asked;
	const holder = asked.value.holder;
	if (holder === null) throw new Error("a submit has no holder");
	const ref = parseIssueRef(input.ref);
	if (!ref.ok) return ref;
	const text = checkSubmitText(input);
	if (!text.ok) return text;
	const expected = parseExpectedRevision(input.expected_revision);
	if (!expected.ok) return expected;
	const key = parseIdempotencyKey(input.idempotency_key);
	if (!key.ok) return key;
	for (const field of ["keep_claim", "check"] as const) {
		const given = input[field];
		if (given !== undefined && typeof given !== "boolean") {
			return failure("invalid_input", `${field} must be true or false.`, {
				details: { field, value: given },
			});
		}
	}
	const check = input.check === true;
	if (check && key.value !== null) {
		return failure("invalid_input", "A check writes nothing, so it takes no idempotency key.", {
			details: { field: "idempotency_key" },
		});
	}
	if (input.to !== undefined && (typeof input.to !== "string" || input.to.trim() === "")) {
		return failure("invalid_input", "to must name a review state, by slug or label.", {
			details: { field: "to" },
		});
	}
	const { holder: _holder, idempotency_key: _key, check: _check, ...submitted } = input;
	const keyed =
		key.value === null
			? null
			: {
					key: key.value,
					operation: "issue.submit" as const,
					projectUid: project.uid,
					// The holder is left out, as for edits: a resend after a reconnect has a new token.
					input: submitted,
				};

	return journaledWrite(ports, project, "issue.submit", keyed, async (session) => {
		// Read again under the lock: another writer may have changed the project since it was resolved.
		const current = await viewProject(ports.content, entryOf(project));
		const writable = checkProjectWritable(current);
		if (!writable.ok) return writable;
		const read = await loadProjectIssues(ports.content, current);
		if (!read.ok) return read;
		// While the workflow is invalid every issue write is refused (ADR 0012).
		const workflow = checkWorkflowValid(current, read.value.workflow);
		if (!workflow.ok) return workflow;
		const found = findIssue(read.value.files, ref.value, current, "Submit");
		if (!found.ok) return found;
		const { name, detail } = found.value;
		const shown = detail.id ?? fileNameId(name) ?? detail.uid ?? name;
		if (detail.uid === null) {
			return failure(
				"validation.failed",
				`${detail.file} has no valid uid, so it can't be submitted: claims are kept by the issue's UID.`,
				{ details: { file: detail.file, diagnostics: detail.diagnostics } },
			);
		}

		// The fence first, in every workflow: only the caller's live claim submits.
		const fence = await ports.runtime.readFence(
			{ projectUid: current.uid, issueUid: detail.uid },
			holder.token,
		);
		const fenced = requireLiveClaim<IssueSubmit>(fence, ports.clock.now(), {
			shown,
			holder,
			submitted,
		});
		if (fenced !== null) return fenced;

		const blocks = session.blocked.filter(
			(entry) =>
				!isDescriptorWrite(entry) &&
				!isExecutionWrite(entry) &&
				!isMilestoneWrite(entry) &&
				!isEpicWrite(entry) &&
				!isCycleWrite(entry) &&
				!isReleaseWrite(entry) &&
				(entry.file === name || (entry.issueUid !== null && entry.issueUid === detail.uid)),
		);
		if (blocks.length > 0) {
			const acknowledged =
				expected.value !== null && (detail.revision?.startsWith(expected.value) ?? false);
			const first = blocks[0] as InterruptedWrite;
			if (!acknowledged) return interrupted(shown, detail.file, detail.revision, first);
			for (const entry of blocks) await ports.runtime.dropWrite(entry.id);
		}
		if (detail.state === "read_only") {
			return failure(
				"schema.unsupported",
				`${shown} (${detail.file}) uses a newer file format than this ShipFR supports, so it is never written.`,
				{
					hint: "Update ShipFR to submit it.",
					details: { file: detail.file, diagnostics: detail.diagnostics },
				},
			);
		}
		if (detail.state === "invalid" || detail.revision === null || detail.status === null) {
			return failure(
				"validation.failed",
				`${shown} (${detail.file}) has problems, so ShipFR won't write it until they are fixed.`,
				{
					hint: `Fix the errors below in an editor; \`shipfr issue show ${shown}\` lists them.`,
					details: { file: detail.file, diagnostics: detail.diagnostics },
				},
			);
		}
		const revision = detail.revision;
		if (expected.value !== null && !revision.startsWith(expected.value)) {
			return failure(
				"conflict.stale_revision",
				`${shown} changed since revision ${short(expected.value)}: it is now ${short(revision)}. Nothing was written.`,
				{
					hint: `Run \`shipfr issue show ${shown}\` to see the change, then submit again.`,
					details: {
						file: detail.file,
						expected_revision: expected.value,
						current_revision: revision,
					},
				},
			);
		}

		// The summary before any write (ADR 0033): one that adds a secret to the execution's file refuses the submit
		// with nothing moved; a check lists it with the other reasons.
		const policy = policyOf(ports);
		const field = input.body !== undefined ? "body" : "summary";
		const held = await liveExecutionText(ports, current, detail.uid, holder.token);
		const added = newSecretIn(
			policy,
			held?.text ?? null,
			[text.value.text, ...text.value.facts.map(([, value]) => value)].join("\n"),
		);
		const secret: SecretDetails | null =
			added === null
				? null
				: {
						path: held?.path ?? EXECUTIONS_FOLDER,
						field,
						pattern: added.pattern,
						line: added.line,
					};

		// The target, then the move rule: every reason at once.
		const from = detail.status;
		const target = submitTarget(workflow.value, from, input.to);
		if (!target.ok) return target;
		const to = target.value.to;
		// ADR 0026's gates read the issue's review and evidence files, only when the state entered needs them.
		const completion =
			target.value.reason === null && to !== from && needsCompletionFiles(workflow.value, to)
				? await loadCompletionFiles(ports, current, detail)
				: undefined;
		if (completion !== undefined && !completion.ok) return completion;
		const crossBlockedBy = detail.cross_project_blocked_by ?? [];
		const linked =
			target.value.reason !== null || to === from
				? NO_LINKED
				: await loadNamed(ports, project, crossBlockedBy);
		const reasons: MoveReason[] = [
			...(target.value.reason !== null
				? [target.value.reason]
				: to === from
					? []
					: moveReasons(
							workflow.value,
							from,
							to,
							{ blockedBy: detail.blocked_by, crossBlockedBy, body: detail.body ?? "" },
							{
								linked,
								holdsClaim: true,
								files: read.value.files,
								shown,
								...(completion === undefined ? {} : { completion: completion.value }),
							},
						)),
		];
		if (secret !== null && reasons.length === 0 && !check) {
			return secretRefusal(policy, `${shown}'s submit ${field}`, secret);
		}
		if (secret !== null) {
			reasons.push({
				code: "secret",
				message: `The submit ${field} would add a secret to the execution's file (${secret.pattern}, line ${secret.line})`,
				...secret,
			});
		}
		if (reasons.length > 0) {
			const refused = refusedMove<IssueSubmit>(
				workflow.value,
				{ shown, file: detail.file },
				from,
				to,
				reasons,
			);
			if (refused.ok) return refused;
			return {
				ok: false,
				error: {
					...refused.error,
					message: refused.error.message.replace(" can't move from ", " can't be submitted from "),
					hint: "Fix each reason, then submit again; --check (check: true over MCP) answers without writing.",
					details: { ...refused.error.details, submit: true },
				},
			};
		}

		const claimTarget: ClaimTarget = {
			uid: detail.uid,
			id: detail.id,
			title: detail.title,
			file: detail.file,
			name,
		};
		const answer = (
			status: string,
			now: string,
			rest: Pick<IssueSubmit, "opened" | "execution" | "entry" | "claim">,
		): IssueSubmit => ({
			project: refOf(current),
			issue: {
				uid: detail.uid as string,
				id: detail.id,
				title: detail.title,
				file: detail.file,
				status,
			},
			move: to === from ? null : { from, to },
			check,
			...rest,
			previous_revision: revision,
			revision: now,
		});
		const warnings =
			input.revision === undefined || input.revision.trim() === ""
				? [
						{
							code: "execution.no_revision" as const,
							severity: "warning" as const,
							message: `No source revision was given, so the reviewer can't tell which change ${shown} was submitted with.`,
						},
					]
				: [];
		if (check) {
			const live = fence.record;
			return success(
				answer(from, revision, {
					opened: false,
					execution: null,
					entry: null,
					claim:
						live === null
							? null
							: {
									actor: live.actor,
									via: live.via,
									agent: live.agent,
									session: live.session,
									generation: live.generation,
									epoch: live.epoch,
									claimed_at: live.claimedAt,
									renewed_at: live.renewedAt,
									expires_at: live.expiresAt,
								},
				}),
				warnings,
			);
		}

		// 1. The issue's status.
		let now = revision;
		if (to !== from) {
			const write = await ports.content.editIssueFields(
				current.path,
				name,
				{ fields: [{ key: "status", value: to }], expectedRevision: revision },
				session.attempt({ issueUid: detail.uid, issueId: detail.id, expectedRevision: revision }),
			);
			switch (write.kind) {
				case "written":
					session.wrote();
					await session.finish();
					now = write.revision;
					publish(ports.events, {
						kind: "issue.edited",
						origin: "shipfr",
						project: { uid: current.uid, key: current.key, path: current.path },
						issue: { uid: detail.uid, id: detail.id, file: name, previous_file: null },
						revision: now,
						fields: ["status"],
						move: { from, to },
						actor: holder.actor,
						...(holder.agent === undefined ? {} : { agent: holder.agent }),
						...(holder.session === undefined ? {} : { session: holder.session }),
					});
					break;
				case "unchanged":
					break;
				case "stale":
					return failure(
						"conflict.stale_revision",
						`${shown} changed while ShipFR was submitting it: it is now ${short(write.currentRevision)}. Nothing was written.`,
						{
							hint: `Run \`shipfr issue show ${shown}\` to see the change, then submit again.`,
							details: {
								file: detail.file,
								expected_revision: revision,
								current_revision: write.currentRevision,
							},
						},
					);
				case "missing":
					return failure(
						"not_found.issue",
						`${detail.file} was removed while ShipFR was submitting it.`,
						{ details: { ref: input.ref, file: detail.file } },
					);
				case "refused":
					return failure(
						"edit.refused",
						`${shown} (${detail.file}) is written in a way ShipFR can't change by replacing its status, so it was not submitted.`,
						{
							hint: "Write `status` as one plain value in an editor; the problem below says what stops ShipFR.",
							details: { file: detail.file, diagnostics: write.diagnostics },
						},
					);
			}
		}

		// 2 and 3. The execution's Submitted entry and end, then its end and the claim's release.
		const recorded = await recordSubmit(
			ports,
			current,
			session,
			asked.value,
			claimTarget,
			{
				facts: [...text.value.facts, ["To", to]],
				text: text.value.text,
				keepClaim: input.keep_claim === true,
				moved: to !== from,
			},
			place,
		);
		if (!recorded.ok) return recorded;
		return success(answer(to, now, recorded.value), [...recorded.warnings, ...warnings]);
	});
}

/**
 * Where a submit goes (ADR 0014): `to`, which must be a state of the `review` category; or else the issue's own state
 * when it is in one already (a resend moves nothing); or else the first `review` state, in workflow order, that the
 * current state may move to. None: the reason `review_state`.
 */
export function submitTarget(
	workflow: WorkflowDefinition,
	from: string,
	to: string | undefined,
): Outcome<{ readonly to: string; readonly reason: MoveReason | null }> {
	const { states } = workflow;
	const review = states.filter((state) => state.category === "review");
	const source = states.find((state) => state.slug === from);
	if (to !== undefined) {
		const slug = parseState(to, states);
		if (!slug.ok) return slug;
		if (!review.some((state) => state.slug === slug.value)) {
			return failure(
				"invalid_input",
				`${stateLabel(states, slug.value)} is not a review state, so an issue can't be submitted to it.${review.length === 0 ? " This workflow has none." : ` Use ${review.map((state) => state.slug).join(" or ")}.`}`,
				{ details: { field: "to", to: slug.value, review: review.map((state) => state.slug) } },
			);
		}
		return success({ to: slug.value, reason: null });
	}
	if (source?.category === "review") return success({ to: from, reason: null });
	const next = review.find((state) => source === undefined || allows(source, state.slug));
	if (next !== undefined) return success({ to: next.slug, reason: null });
	const moves = source === undefined || source.next === "any" ? [] : source.next;
	const fromLabel = stateLabel(states, from);
	return success({
		to: review[0]?.slug ?? from,
		reason: {
			code: "review_state",
			message:
				review.length === 0
					? "The workflow has no review state to submit to"
					: `${fromLabel} can't move to a review state (${review.map((state) => state.label).join(", ")}): from ${fromLabel} an issue moves to ${moves.length === 0 ? "nothing" : moves.map((slug) => stateLabel(states, slug)).join(", ")}`,
			review: review.map((state) => state.slug),
			next: moves,
		},
	});
}

function allows(state: WorkflowState, to: string): boolean {
	return state.next === "any" || state.next.includes(to);
}

/**
 * The text of the caller's live execution file, the one a submit appends to, and its path; null when it has none yet
 * (the submit opens one) or the file can't be read (the append says why).
 */
async function liveExecutionText(
	ports: ExecutionPorts,
	project: ProjectDetail,
	issueUid: string,
	token: string,
): Promise<{ readonly path: string; readonly text: string } | null> {
	const read = await ports.runtime.readClaim({ projectUid: project.uid, issueUid }, token);
	const claim = callerClaimOf(read, ports.clock.now());
	if (read.kind !== "read" || claim === null) return null;
	const row = read.executions.find(
		(candidate) => candidate.endedAt === null && candidate.generation === claim.generation,
	);
	if (row === undefined) return null;
	const file = await ports.content.readExecutionFile(
		project.path,
		row.file.slice(EXECUTIONS_FOLDER.length + 1),
	);
	if (file.kind !== "read") return null;
	const text =
		file.bytes === undefined
			? file.source.ok
				? [JSON.stringify(file.source.data), file.source.body].join("\n")
				: null
			: new TextDecoder().decode(file.bytes);
	return text === null ? null : { path: row.file, text };
}
