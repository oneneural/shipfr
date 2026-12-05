import type {
	NextIssue,
	NextIssueInput,
	Outcome,
	ProjectDetail,
	ReadyExclusion,
} from "@shipfr/contracts";
import { type Asked, parseRequest } from "./claims.ts";
import { claimAndRecord, type ExecutionPorts } from "./execution-writes.ts";
import { parseIdempotencyKey, takeKey } from "./idempotency.ts";
import { refOf } from "./issues.ts";
import { failure, success } from "./outcome.ts";
import type { ClaimReader, Clock, ContentReader } from "./ports.ts";
import { type ReadyWork, readyWork } from "./ready.ts";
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
): Promise<Outcome<NextIssue>> {
	const checked = checkPeek(ask);
	if (!checked.ok) return checked;
	const work = await readyWork(content, claims, project);
	if (!work.ok) return work;
	// An archived project offers no work (ADR 0013); claiming is refused before this by the write gate.
	if (project.archived_at !== null) return { ok: false, error: archivedError(project) };
	const first = work.value.ready[0];
	if (first === undefined) return nothingReady(project, work.value);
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
	ports: ExecutionPorts,
	project: ProjectDetail,
	ask: NextAsk,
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
			input: { claim: true, lease_minutes: ask.lease_minutes, start: ask.start },
		});
		if (taken !== null) return taken;
	}
	let outcome: Outcome<NextIssue>;
	try {
		outcome = await pickAndClaim(ports, project, claim, start);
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
	ports: ExecutionPorts,
	project: ProjectDetail,
	asked: Asked,
	start: boolean,
): Promise<Outcome<NextIssue>> {
	const work = await readyWork(
		ports.content,
		{ reader: ports.runtime, clock: ports.clock },
		project,
	);
	if (!work.ok) return work;
	for (const entry of work.value.ready) {
		const { row } = entry;
		const claimed = await claimAndRecord(
			ports,
			project,
			"claim",
			asked,
			{ uid: row.uid, id: row.id, title: row.title, file: entry.file, name: entry.name },
			{ start, files: true },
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
	return nothingReady(project, work.value);
}

/** Nothing to take: `ready.none`, a not-found (exit 3), with what was left out and why. */
function nothingReady<T>(project: ProjectDetail, work: ReadyWork): Outcome<T> {
	const left = (Object.keys(work.excluded) as ReadyExclusion[])
		.filter((reason) => work.excluded[reason] > 0)
		.map((reason) => `${work.excluded[reason]} ${EXCLUSION_TEXT[reason]}`);
	const where = project.key ?? project.path;
	return failure(
		"ready.none",
		`Nothing in ${where} is ready to start${left.length === 0 ? "" : `: left out ${left.join(", ")}`}.`,
		{
			hint: "Nothing is free to take now: ask again later, or see who holds what with `shipfr issue list` (MCP: issue_list).",
			details: { ready: 0, excluded: work.excluded },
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

/** Without `claim`, `issue next` only looks: a holder, a lease or a key would do nothing, so each is refused. */
function checkPeek(ask: NextAsk): Outcome<null> {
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
	return success(null);
}

function checkClaim(
	ask: NextAsk,
): Outcome<{ readonly claim: Asked; readonly key: string | null; readonly start: boolean }> {
	const key = parseIdempotencyKey(ask.idempotency_key);
	if (!key.ok) return key;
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
	return success({ claim: claim.value, key: key.value, start: ask.start === true });
}
