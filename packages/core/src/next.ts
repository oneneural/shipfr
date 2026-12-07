import type {
	NextIssue,
	NextIssueInput,
	Outcome,
	ProjectDetail,
	ReadyExclusion,
} from "@shipfr/contracts";
import { AGENT_NAME } from "./agents.ts";
import { type Asked, parseRequest } from "./claims.ts";
import {
	claimAndRecord,
	dispatchedFirst,
	type ExecutionPorts,
	findTarget,
	type Opening,
	orphanedStart,
} from "./execution-writes.ts";
import { parseIdempotencyKey, takeKey } from "./idempotency.ts";
import { refOf } from "./issues.ts";
import { failure, success } from "./outcome.ts";
import type { ClaimReader, Clock, ContentReader, RegistryReader } from "./ports.ts";

/** An execution write's ports, and where other projects are, for cross-project prerequisites (ADR 0013). */
type NextPorts = ExecutionPorts & { readonly registry?: RegistryReader };

import { issueRow, type ReadyEntry, type ReadyWork, readyWork } from "./ready.ts";
import { archivedError } from "./writable.ts";

/** What `issue next` asks, without its scope. */
export type NextAsk = Omit<NextIssueInput, "scope">;

/**
 * The next ready issue without claiming it (ADR 0013): the first row of the project's ready work, or `ready.none`.
 * Reads only, as `issue ready` does.
 */
export async function peekNext(
	content: ContentReader,
	claims: { readonly reader: ClaimReader; readonly clock: Clock },
	project: ProjectDetail,
	ask: NextAsk,
	/** Where other projects are, for cross-project prerequisites (ADR 0013). */
	registry?: RegistryReader,
): Promise<Outcome<NextIssue>> {
	const checked = checkPeek(ask);
	if (!checked.ok) return checked;
	const work = await readyWork(content, claims, project, registry);
	if (!work.ok) return work;
	// An archived project offers no work (ADR 0013); claiming is refused before this by the write gate.
	if (project.archived_at !== null) return { ok: false, error: archivedError(project) };
	const offered = forProfile(work.value.ready, checked.value);
	const first = offered.entries[0];
	if (first === undefined) return nothingReady(project, work.value, offered.skipped);
	return success({ project: refOf(project), issue: first.row, claim: null }, work.warnings);
}

/**
 * Picks the next ready issue and claims it for the holder in one step (ADR 0013, SHIP-86, SHIP-87). The caller holds
 * the project lock, which every claim that can grant an issue takes too, so the ready work computed here can't gain a
 * claim before this one is granted: two callers get two issues, or one gets `ready.none`. The claim is the claim
 * transaction of `issue claim` (ADR 0009); an issue found held after all (a lease read differently) is skipped for
 * the next. The status never changes. With an idempotency key, a repeat returns the first call's issue and claim.
 */
export async function claimNext(
	ports: NextPorts,
	project: ProjectDetail,
	ask: Omit<NextAsk, "runner" | "workspace" | "folder">,
	/** What a started execution's file begins with (ADR 0030). */
	opening: Opening | null = null,
): Promise<Outcome<NextIssue>> {
	const asked = checkClaim(ask);
	if (!asked.ok) return asked;
	const { key, claim, start } = asked.value;
	if (key !== null) {
		// The holder is left out of the comparison, as for edits: a repeat by another holder gets the first answer.
		const taken = await takeKey<NextIssue>(ports.runtime, ports.clock, {
			key,
			operation: "issue.next",
			projectUid: project.uid,
			// The dispatch key and retry_of are part of what was asked: another key with this idempotency key is a reuse.
			input: {
				claim: true,
				lease_minutes: ask.lease_minutes,
				start: ask.start,
				dispatch_key: opening?.dispatchKey ?? undefined,
				retry_of: opening?.retryOf ?? undefined,
			},
		});
		if (taken !== null) return taken;
	}
	let outcome: Outcome<NextIssue>;
	try {
		outcome = await pickAndClaim(ports, project, claim, start, asked.value.agent, opening);
	} catch (error) {
		if (key !== null) await ports.runtime.releaseKey(key).catch(() => undefined);
		throw error;
	}
	if (key !== null) {
		// A claim made is the key's answer; nothing claimed frees the key, so a retry looks again.
		if (outcome.ok) await ports.runtime.completeKey(key, outcome, ports.clock.now());
		else await ports.runtime.releaseKey(key);
	}
	return outcome;
}

async function pickAndClaim(
	ports: NextPorts,
	project: ProjectDetail,
	asked: Asked,
	start: boolean,
	agent: string | undefined,
	opening: Opening | null,
): Promise<Outcome<NextIssue>> {
	// A start with a dispatch key an attempt already has returns that attempt, wherever it is (ADR 0030).
	if (start) {
		const dispatched = await dispatchedFirst(ports, project, opening, asked);
		if (!dispatched.ok) return dispatched;
		if (dispatched.value !== null) {
			const { target, claim, execution } = dispatched.value;
			// The attempt is the answer even when its issue can't be listed now: its summary names the issue.
			const row = await issueRow(ports.content, project, target.uid);
			return success({
				project: refOf(project),
				issue: row.ok ? row.value : null,
				claim,
				execution: { change: "unchanged", dispatched: true, execution },
			});
		}
	}
	// A keyed start killed before its file landed left the caller's claim and live row on an issue: the resend goes
	// on there, making the file with its key, instead of picking another issue (ADR 0030).
	if (start && opening?.dispatchKey != null) {
		const orphan = await orphanedStart(ports, project, asked);
		if (orphan !== null) {
			const target = await findTarget(ports.content, project, orphan, "Start");
			if (!target.ok) return target;
			const row = await issueRow(ports.content, project, orphan);
			const claimed = await claimAndRecord(ports, project, "claim", asked, target.value, {
				start,
				files: true,
				opening,
				looked: true,
			});
			if (!claimed.ok) return claimed;
			const { claim, execution } = claimed.value;
			return success(
				{
					project: refOf(project),
					issue: row.ok ? row.value : null,
					claim,
					...(execution === undefined ? {} : { execution }),
				},
				claimed.warnings,
			);
		}
	}
	const work = await readyWork(
		ports.content,
		{ reader: ports.runtime, clock: ports.clock },
		project,
		ports.registry,
	);
	if (!work.ok) return work;
	const offered = forProfile(work.value.ready, agent);
	for (const entry of offered.entries) {
		const { row } = entry;
		const claimed = await claimAndRecord(
			ports,
			project,
			"claim",
			asked,
			{ uid: row.uid, id: row.id, title: row.title, file: entry.file, name: entry.name },
			// The dispatch key was looked for above, under this lock: each claim tried doesn't look again.
			{ start, files: true, ...(start && opening !== null ? { opening, looked: true } : {}) },
		);
		if (claimed.ok) {
			const { claim, execution } = claimed.value;
			return success(
				{
					project: refOf(project),
					issue: row,
					claim,
					...(execution === undefined ? {} : { execution }),
				},
				[...work.warnings, ...claimed.warnings],
			);
		}
		if (claimed.error.code !== "conflict.claim_held") return claimed;
	}
	return nothingReady(project, work.value, offered.skipped);
}

/**
 * The ready entries a session with `agent` may take (ADR 0029, call 8): an issue delegated to another profile is
 * skipped. Without a profile, or for an issue with no delegate, nothing is skipped.
 */
function forProfile(
	ready: readonly ReadyEntry[],
	agent: string | undefined,
): { readonly entries: readonly ReadyEntry[]; readonly skipped: number } {
	if (agent === undefined) return { entries: ready, skipped: 0 };
	const entries = ready.filter((entry) => entry.delegate === null || entry.delegate === agent);
	return { entries, skipped: ready.length - entries.length };
}

/** Nothing to take: `ready.none`, a not-found (exit 3), with what was left out and why. */
function nothingReady<T>(project: ProjectDetail, work: ReadyWork, delegated = 0): Outcome<T> {
	const left = (Object.keys(work.excluded) as ReadyExclusion[])
		.filter((reason) => work.excluded[reason] > 0)
		.map((reason) => `${work.excluded[reason]} ${EXCLUSION_TEXT[reason]}`);
	if (delegated > 0) left.push(`${delegated} delegated to another agent profile`);
	const where = project.key ?? project.path;
	return failure(
		"ready.none",
		`Nothing in ${where} is ready to start${left.length === 0 ? "" : `: left out ${left.join(", ")}`}.`,
		{
			hint: "Nothing is free to take now: ask again later, or see who holds what with `shipfr issue list` (MCP: issue_list).",
			details: {
				ready: 0,
				excluded: work.excluded,
				...(delegated === 0 ? {} : { delegated }),
			},
		},
	);
}

const EXCLUSION_TEXT: Readonly<Record<ReadyExclusion, string>> = {
	invalid: "invalid",
	state: "not in a ready state",
	blocked: "blocked",
	waiting: "waiting on a prerequisite",
	sub_issues: "waiting on sub-issues",
	claimed: "claimed",
};

/** The asking session's agent profile (ADR 0029, call 8), checked as a profile name; undefined when none was given. */
function agentOf(agent: unknown): Outcome<string | undefined> {
	if (agent === undefined) return success(undefined);
	if (typeof agent !== "string" || !AGENT_NAME.test(agent)) {
		return failure(
			"invalid_input",
			`${JSON.stringify(agent)} is not an agent profile name: a lowercase letter, then up to 31 lowercase letters, digits and hyphens.`,
			{ details: { field: "agent" } },
		);
	}
	return success(agent);
}

/** Without `claim`, `issue next` only looks: a holder, a lease or a key would do nothing, so each is refused. */
function checkPeek(ask: NextAsk): Outcome<string | undefined> {
	const agent = agentOf(ask.agent);
	if (!agent.ok) return agent;
	if (ask.claim !== undefined && typeof ask.claim !== "boolean") {
		return failure("invalid_input", "claim must be true or false.", {
			details: { field: "claim" },
		});
	}
	if (ask.start !== undefined) {
		return failure(
			"invalid_input",
			"start goes with --claim (MCP: claim: true): without it, next only looks and opens nothing.",
			{ hint: "Add --claim to take the issue, or leave start out.", details: { field: "start" } },
		);
	}
	// What a start opens (ADR 0030): without a claim nothing is opened, so these would be ignored.
	for (const field of ["runner", "workspace", "folder", "dispatch_key", "retry_of"] as const) {
		if (ask[field] !== undefined) {
			return failure(
				"invalid_input",
				`${field} goes with --claim and --start (MCP: claim: true, start: true): without them, next only looks and opens nothing.`,
				{ hint: "Add --claim and --start, or leave the option out.", details: { field } },
			);
		}
	}
	for (const field of ["lease_minutes", "idempotency_key"] as const) {
		if (ask[field] !== undefined) {
			return failure(
				"invalid_input",
				`${field === "lease_minutes" ? "A lease (--for)" : "An idempotency key"} goes with --claim (MCP: claim: true): without it, next only looks and claims nothing.`,
				{
					hint: "Add --claim to take the issue, or leave the option out.",
					details: { field },
				},
			);
		}
	}
	return success(agent.value);
}

function checkClaim(ask: NextAsk): Outcome<{
	readonly claim: Asked;
	readonly key: string | null;
	readonly start: boolean;
	readonly agent: string | undefined;
}> {
	const key = parseIdempotencyKey(ask.idempotency_key);
	if (!key.ok) return key;
	const agent = agentOf(ask.agent);
	if (!agent.ok) return agent;
	if (ask.start !== undefined && typeof ask.start !== "boolean") {
		return failure("invalid_input", "start must be true or false.", {
			details: { field: "start" },
		});
	}
	const claim = parseRequest("claim", {
		...(ask.holder === undefined ? {} : { holder: ask.holder }),
		...(ask.lease_minutes === undefined ? {} : { lease_minutes: ask.lease_minutes }),
	});
	if (!claim.ok) return claim;
	return success({
		claim: claim.value,
		key: key.value,
		start: ask.start === true,
		agent: agent.value ?? ask.holder?.agent,
	});
}
