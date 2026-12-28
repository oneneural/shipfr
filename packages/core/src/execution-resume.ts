import type {
	ClaimHolder,
	Diagnostic,
	ExecutionResume,
	ExecutionSummary,
	Outcome,
	ProjectDetail,
	ResumeExecutionInput,
} from "@shipfr/contracts";
import { attributionOf, decideResume, parseRequest } from "./claims.ts";
import { attemptControls } from "./control-reads.ts";
import { publish } from "./events.ts";
import {
	attemptsOf,
	executionRequestsOf,
	shownExecution,
	withControls,
} from "./execution-reads.ts";
import {
	appendTo,
	changeOf,
	createFile,
	type ExecutionPorts,
	findTarget,
	issueLiveness,
	readAfter,
	summaryNow,
	writeExecutions,
} from "./execution-writes.ts";
import {
	type ExecutionFile,
	findAttempts,
	livenessOf,
	parseExecutionRef,
	shownEnd,
	splitExecutionId,
} from "./executions.ts";
import { journaledWrite } from "./journal.ts";
import { failure, success } from "./outcome.ts";
import { wholeSeconds } from "./time.ts";
import { beforeFirstChange } from "./worktree.ts";

/**
 * `execution resume` (ADR 0014, the reconnect handle): a new session, after a restart, takes over a live execution by
 * its handle, the execution's ID or UID. Under the project lock the caller holds and with the journal, in one
 * transaction of the runtime store, the execution must have no end (recorded or derived: one derived now is recorded,
 * and its file gets `## Ended`), and the caller must have its profile (or, without one, be its actor). Then the
 * caller holds the claim at the next generation, the row moves with it, and the file gets `## Resumed <n>`. The answer
 * is `execution show`'s. The caller's own live execution is returned as it is (`unchanged`).
 */
export async function resumeExecution(
	ports: ExecutionPorts,
	project: ProjectDetail,
	input: Omit<ResumeExecutionInput, "scope">,
): Promise<Outcome<ExecutionResume>> {
	const asked = parseRequest("claim", { holder: input.holder });
	if (!asked.ok) return asked;
	const holder = asked.value.holder as ClaimHolder;
	const found = await findExecution(ports, project, input.ref);
	if (!found.ok) return found;
	const file = found.value;
	const shownId = file.id ?? input.ref;
	if (file.uid === null || file.issueUid === null) {
		return failure(
			"validation.failed",
			`${file.file} has no valid uid or issue_uid, so it can't be resumed.`,
			{ hint: "Fix its frontmatter.", details: { file: file.file } },
		);
	}
	const executionUid = file.uid;
	if (file.outcome !== null) {
		// Only the file of an execution this machine has no record of says that it ended.
		const read = await ports.runtime.readClaim({
			projectUid: project.uid,
			issueUid: file.issueUid,
		});
		if (read.kind === "read" && !read.executions.some((row) => row.uid === executionUid)) {
			return ended(shownId, file.outcome, file.endedAt, file.file);
		}
	}

	return journaledWrite(ports, project, "execution.append", null, async (session) => {
		const target = await findTarget(ports.content, project, file.issueUid as string, "Resume");
		if (!target.ok) return target;
		await beforeFirstChange(ports.locks, project.uid);
		const decided = await ports.runtime.updateClaim(
			{ projectUid: project.uid, issueUid: target.value.uid },
			holder.token,
			(state) => decideResume(state, ports.clock.now(), holder, executionUid),
		);
		switch (decided.kind) {
			case "orphaned":
				return failure(
					"not_found.execution",
					`${shownId} has no record in this machine's runtime store (it was started on another machine, or before the store was moved aside), so it can't be resumed.`,
					{
						hint: `Claim the issue with \`shipfr execution start ${target.value.id ?? target.value.file}\` (MCP: issue_claim with start), which opens a new execution, and read this one's handoff with \`shipfr execution show ${shownId}\`.`,
						details: { ref: input.ref, reason: "orphaned" },
					},
				);
			case "ended": {
				// A file that doesn't record the end yet (an expiry, a reset, or an end a paused project kept in the runtime
				// store) gets its `## Ended` now, as any write that touches the issue gives it (ADR 0014, call 5).
				const written = await writeExecutions(ports, project, session, target.value, null, {
					started: null,
					live: null,
					ended: [decided.end],
				});
				if (!written.ok) return written;
				const { outcome, at } = decided.end.end;
				return ended(shownId, outcome, shownEnd(file, outcome, at), file.file);
			}
			case "wrong_agent":
				return failure(
					"execution.wrong_agent",
					decided.agent !== null
						? `${shownId} runs under the agent profile ${decided.agent}, and this session ${holder.agent === undefined ? "has none" : `is ${holder.agent}`}, so it was not resumed.`
						: `${shownId} was started by ${decided.actor} without an agent profile, and you are ${holder.actor}, so it was not resumed.`,
					{
						hint:
							decided.agent !== null
								? `Resume it from an MCP session started with \`shipfr mcp start --agent ${decided.agent}\`.`
								: `Resume it as ${decided.actor}, or claim other work.`,
						details: { agent: decided.agent, actor: decided.actor },
					},
				);
			case "unchanged":
			case "resumed":
				break;
		}
		const { claim, row } = decided;
		// The answer is `execution show`'s, from the file as it stands after the entry and the store as the call left it.
		let now: { readonly file: ExecutionFile; readonly summary: ExecutionSummary } | null = null;
		const remade: Diagnostic[] = [];
		if (decided.kind === "resumed") {
			publish(ports.events, {
				kind: "issue.claimed",
				origin: "shipfr",
				project: { uid: project.uid, key: project.key, path: project.path },
				issue: {
					uid: target.value.uid,
					id: target.value.id,
					file: target.value.name,
					previous_file: null,
				},
				revision: null,
				fields: null,
				...attributionOf(holder, null),
			});
			const at = wholeSeconds(ports.clock.now());
			// The file that holds it, made again when it is gone.
			const held = await createFile(ports, project, session, target.value, row, holder, [], null);
			if (!held.ok) return held;
			remade.push(...held.warnings);
			const record = { ...row, file: held.value.file.file };
			// Another attempt's file has its name: the runtime store has the resume, and the answer says that none is written.
			const taken = held.value.file.lost?.taken === true;
			if (taken) now = { file: held.value.file, summary: held.value.summary };
			const appended = taken
				? success(null)
				: await appendTo(
						ports,
						project,
						session,
						target.value,
						record,
						(current) => {
							const n = (current.body?.entries.filter((e) => e.kind === "Resumed").length ?? 0) + 1;
							return {
								entry: {
									heading: `Resumed ${n}`,
									facts: [
										["At", at],
										...(holder.session === undefined
											? []
											: ([["Session", holder.session]] as const)),
										["Actor", holder.actor],
										["Via", holder.via],
										["Generation", String(claim.generation)],
									],
								},
							};
						},
						{ actor: claim.actor },
					);
			// The claim moved already: a file that can't take the entry (gone, invalid) is reported,
			// and the runtime store keeps the resume.
			if (!appended.ok) return appended;
			if (appended.value !== null) {
				now = await readAfter(ports, project, record, appended.value.file, target.value);
				publish(ports.events, {
					...changeOf(
						project,
						target.value,
						"execution.updated",
						appended.value.revision,
						holder,
						null,
					),
					execution: { uid: record.uid, id: record.id, file: record.file },
				});
			}
		}
		now ??= { file, summary: await summaryNow(ports, project, file, target.value) };
		const requests = await executionRequestsOf(ports, project, now.summary);
		const liveness = await issueLiveness(ports, project, target.value);
		const attempts = await attemptsOf(ports.content, project, now.file, liveness, target.value.id);
		const shown = withControls(
			shownExecution(
				project,
				now.file,
				now.summary,
				{},
				requests.warnings,
				requests.requests,
				attempts,
				liveness,
			),
			await attemptControls(
				{
					content: ports.content,
					claims: { reader: ports.runtime, clock: ports.clock },
					seals: ports.seals,
				},
				project,
				now.file.uid,
			),
		);
		if (!shown.ok) return shown;
		return success(
			{
				...shown.value,
				change: decided.kind,
				issue: {
					uid: target.value.uid,
					id: target.value.id,
					title: target.value.title,
					file: target.value.file,
				},
				claim,
			},
			[...shown.warnings, ...remade],
		);
	});
}

/** The execution a handle names: its ID (any case) or UID, one file. An issue's reference is not a handle. */
async function findExecution(
	ports: Pick<ExecutionPorts, "content" | "runtime" | "clock">,
	project: ProjectDetail,
	ref: string,
): Promise<Outcome<ExecutionFile>> {
	const parsed = parseExecutionRef(ref);
	if (parsed.kind === "other") {
		return failure(
			"invalid_input",
			`"${ref}" is not an execution handle: give the execution's ID, such as ATL-44-e1, or its UID.`,
			{
				hint: "Find your live executions with `shipfr execution list --live` (MCP: execution_list with live: true).",
				details: { ref },
			},
		);
	}
	// By ID or UID, whatever its file is named, and also without one when it was started here.
	const liveness = livenessOf(await ports.runtime.readExecutions(project.uid), ports.clock.now());
	const found = await findAttempts(ports.content, project, parsed, liveness);
	if (!found.ok) return found;
	const candidates = found.value;
	if (candidates.length === 1) return success(candidates[0] as ExecutionFile);
	if (candidates.length === 0) {
		return failure(
			"not_found.execution",
			`No execution in ${project.key ?? project.path} is ${ref}.`,
			{
				hint: "Find your live executions with `shipfr execution list --live` (MCP: execution_list with live: true).",
				details: { ref, reason: "missing" },
			},
		);
	}
	return failure(
		"not_found.execution",
		`${candidates.length} files in .shipfr/executions are ${ref}: ${candidates.map((file) => file.file).join(", ")}.`,
		{
			hint: "Resume one by its UID, and give the copied file a new uid and id.",
			details: {
				ref,
				reason: "duplicate",
				candidates: candidates.map(({ uid, id, file }) => ({ uid, id, file })),
			},
		},
	);
}

function ended<T>(id: string, outcome: string, endedAt: string | null, file: string): Outcome<T> {
	const issue = splitExecutionId(id)?.issue ?? "<issue>";
	return failure(
		"execution.ended",
		`${id} ended (${outcome})${endedAt === null ? "" : ` at ${endedAt}`}, so it can't be resumed.`,
		{
			hint: `Claim the issue again with \`shipfr execution start ${issue}\` (MCP: issue_claim with start), which opens a new execution, and read this one's handoff with \`shipfr execution show ${id}\`.`,
			details: { outcome, ended_at: endedAt, file },
		},
	);
}
