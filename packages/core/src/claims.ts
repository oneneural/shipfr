import {
	CLAIM_LEASE_MINUTES,
	type ClaimChange,
	type ClaimHolder,
	type ClaimLostReason,
	type ClaimsReset,
	type ClaimView,
	type Diagnostic,
	type IssueClaim,
	type LiveClaim,
	type LiveClaimList,
	type Outcome,
	type ProjectDetail,
	type RecordChange,
	type RemovedClaimState,
	type Scope,
} from "@shipfr/contracts";
import { AGENT_NAME } from "./agents.ts";
import { text } from "./edit-values.ts";
import { derivedEnd, type ExecutionEnd } from "./executions.ts";
import { refOf } from "./issues.ts";
import { failure, success } from "./outcome.ts";
import type {
	ClaimDecision,
	ClaimKey,
	ClaimRead,
	ClaimReader,
	ClaimRecord,
	ClaimState,
	Clock,
	ContentReader,
	EventSink,
	ExecutionDecision,
	ExecutionMachinePlace,
	ExecutionRecord,
	RemovedRow,
	RuntimeStore,
} from "./ports.ts";

/** What a claim call asks for. */
export type ClaimOperation = "claim" | "renew" | "release" | "revoke";

/** A claim call as core gets it: the holder for claim, renew and release; the actor alone for revoke. */
export interface ClaimRequest {
	readonly scope: Scope;
	readonly ref: string;
	readonly holder?: ClaimHolder;
	readonly actor?: string;
	readonly lease_minutes?: number;
}

export interface ClaimPorts {
	readonly content: ContentReader;
	readonly runtime: RuntimeStore;
	readonly clock: Clock;
	readonly events?: EventSink;
}

/** A clock more than this far behind the latest time seen has stepped back; less is jitter between processes. */
export const CLOCK_STEP_MS = 1000;

/** 32 to 256 base64url characters: what a caller's random token looks like. */
const TOKEN = /^[A-Za-z0-9_-]{32,256}$/;

/** At most this many characters in an actor or `via`, so a conflict message stays one line. */
const NAME_MAX = 100;

/** The issue a claim call is on, as found: its UID (claims key on it) and how answers and events name it. */
export interface ClaimTarget {
	readonly uid: string;
	readonly id: string | null;
	readonly title: string | null;
	/** Relative to the project root. */
	readonly file: string;
	/** The file's name in `.shipfr/issues/`, for events. */
	readonly name: string;
}

/** What a claim call changed for the issue's executions (ADR 0014), in the claim's own transaction. */
export interface ExecutionChanges {
	/** The execution the call opened, with `start`. */
	readonly started: ExecutionRecord | null;
	/** The live execution under the caller's claim that was already there. */
	readonly live: ExecutionRecord | null;
	/** Executions that ended now: the live one a release or revoke ended, and ends found on the way. */
	readonly ended: readonly EndedExecution[];
}

export interface EndedExecution {
	readonly record: ExecutionRecord;
	readonly end: ExecutionEnd & { readonly at: string };
}

/** An execution to open if the call leaves the caller holding the claim without a live one. */
export interface NewExecution {
	readonly uid: string;
	readonly id: string;
	/** Relative to the project root. */
	readonly file: string;
	/** Where it works on this machine, when its Workspace 1 entry was read from Git (ADR 0030). */
	readonly place?: ExecutionMachinePlace | null;
}

/**
 * One claim call on a found issue (SHIP-37, SHIP-38): the rule decided in one transaction of the runtime store, so
 * two callers racing for one issue get one owner, then the change published once it is kept. It also decides the
 * issue's executions in the same transaction (ADR 0014): a release or revoke ends the live one,
 * an end the claim already had (an expiry, a reset) is recorded, a renewal counts as the holder's last call, and with
 * `start` a new execution is opened unless one is live under the caller's claim. The files are the caller's to write.
 */
export async function claimWithExecutions(
	ports: ClaimPorts,
	project: ProjectDetail,
	operation: ClaimOperation,
	asked: Asked,
	target: ClaimTarget,
	start: NewExecution | null,
): Promise<Outcome<{ readonly claim: IssueClaim; readonly executions: ExecutionChanges }>> {
	const shown = target.id ?? target.file;
	const decided = await ports.runtime.updateClaim(
		{ projectUid: project.uid, issueUid: target.uid },
		operation === "revoke" ? null : (asked.holder?.token ?? null),
		(state) =>
			withExecutions(
				decide(operation, state, ports.clock.now(), asked, shown),
				state,
				operation,
				asked,
				start === null ? null : { ...start, issueUid: target.uid },
			),
	);
	if (!decided.ok) return decided;
	const { change, claim, executions } = decided.value;
	if (change !== "none") {
		try {
			ports.events?.publish({
				kind: CHANGE_KIND[change],
				origin: "shipfr",
				project: { uid: project.uid, key: project.key, path: project.path },
				issue: { uid: target.uid, id: target.id, file: target.name, previous_file: null },
				revision: null,
				fields: null,
				...attributionOf(asked.holder, asked.actor),
			});
		} catch {
			// The claim is kept; a sink that fails changes nothing (ADR 0005).
		}
	}
	return success({
		claim: {
			project: refOf(project),
			issue: { uid: target.uid, id: target.id, title: target.title, file: target.file },
			change,
			claim,
		},
		executions,
	});
}

const NO_CHANGES: ExecutionChanges = { started: null, live: null, ended: [] };

/**
 * Adds to a claim decision what it means for the issue's executions (ADR 0014: the claim and the execution change
 * together). Only a call that succeeds changes them. Each unended execution is then: the live one under the caller's
 * claim after the call (kept, its last call now); the one a release or revoke ends; or one whose claim already ended
 * (recorded now, with that end). With `start` and no live one, the new execution takes the claim's generation.
 */
function withExecutions(
	decision: ClaimDecision<Outcome<Decided>>,
	state: ClaimState,
	operation: ClaimOperation,
	asked: Asked,
	start: (NewExecution & { readonly issueUid: string }) | null,
): ClaimDecision<Outcome<Decided>> {
	if (!decision.result.ok) return decision;
	const after = decision.put ?? state.record;
	// The time the decision went by: a clock that stepped back ended every lease.
	const time: ClaimTime = {
		now: Date.parse(decision.seen),
		stepped: decision.endLeasesAt !== null,
	};
	const ended: EndedExecution[] = [];
	const touch: string[] = [];
	let live: ExecutionRecord | null = null;
	for (const row of state.executions) {
		if (row.endedAt !== null) continue;
		const heldNow =
			after !== null &&
			after.state === "held" &&
			(operation === "claim" || operation === "renew") &&
			after.generation === row.generation;
		if (heldNow && live === null) {
			live = row;
			touch.push(row.uid);
			continue;
		}
		const endsNow =
			decision.put !== null &&
			decision.put.state !== "held" &&
			decision.put.generation === row.generation;
		const end: ExecutionEnd | null = endsNow
			? {
					outcome: operation === "revoke" ? "revoked" : "released",
					at: decision.put?.endedAt ?? decision.seen,
					by: operation === "revoke" ? asked.actor : null,
				}
			: derivedEnd(row, state.record, time, state.epoch);
		if (end !== null) ended.push({ record: row, end: { ...end, at: end.at ?? decision.seen } });
	}
	const wantsNew = start !== null && live === null && after !== null && after.state === "held";
	const started: ExecutionRecord | null = wantsNew
		? {
				uid: start.uid,
				issueUid: start.issueUid,
				id: start.id,
				file: start.file,
				generation: after.generation,
				agent: asked.holder?.agent ?? null,
				session: asked.holder?.session ?? null,
				startedAt: decision.seen,
				lastSeenAt: decision.seen,
				endedAt: null,
				outcome: null,
				worktreePath: start.place?.worktreePath ?? null,
				commonDir: start.place?.commonDir ?? null,
			}
		: null;
	const executions: ExecutionDecision = {
		start: started,
		end: ended.map(({ record, end }) => ({
			uid: record.uid,
			endedAt: end.at,
			outcome: end.outcome,
		})),
		touch,
	};
	const changes: ExecutionChanges =
		started === null && live === null && ended.length === 0 ? NO_CHANGES : { started, live, ended };
	return {
		...decision,
		executions,
		result: success({ ...decision.result.value, executions: changes }, decision.result.warnings),
	};
}

/**
 * Who a change event names (ADR 0014): the actor, and the holder's agent profile and MCP session when it sent them.
 */
export function attributionOf(
	holder: ClaimHolder | null,
	actor: string | null,
): { readonly actor?: string; readonly agent?: string; readonly session?: string } {
	const by = holder?.actor ?? actor;
	return {
		...(by === null ? {} : { actor: by }),
		...(holder?.agent === undefined ? {} : { agent: holder.agent }),
		...(holder?.session === undefined ? {} : { session: holder.session }),
	};
}

const CHANGE_KIND: Readonly<Record<Exclude<ClaimChange, "none">, RecordChange["kind"]>> = {
	claimed: "issue.claimed",
	renewed: "issue.claim_renewed",
	released: "issue.claim_released",
	revoked: "issue.claim_revoked",
};

/** The time a claim call goes by, and whether the clock stepped back (ADR 0009's clock rule). */
export interface ClaimTime {
	readonly now: number;
	/** The clock is more than `CLOCK_STEP_MS` behind the latest time seen: every running lease counts as over. */
	readonly stepped: boolean;
}

/**
 * The later of the clock and the latest time a claim call saw, so leases never get time back from a clock moving
 * backwards. A step back of up to `CLOCK_STEP_MS` is jitter between processes, and the latest time stands. A larger
 * one ends every lease (a clock set back can't lengthen one, and one set wrong far ahead and corrected can't hold
 * them for its whole error); time then goes by the clock again.
 */
export function claimTime(clock: Date, highWater: string | null): ClaimTime {
	const now = clock.getTime();
	const seen = highWater === null ? Number.NaN : Date.parse(highWater);
	if (Number.isNaN(seen) || now >= seen) return { now, stepped: false };
	if (seen - now <= CLOCK_STEP_MS) return { now: seen, stepped: false };
	return { now, stepped: true };
}

/** Whether a claim is held, from the project's current epoch, and its lease is still running at `time`. */
export function isLive(
	record: ClaimRecord | null,
	time: ClaimTime,
	epoch: number,
): record is ClaimRecord {
	return (
		record !== null &&
		record.state === "held" &&
		record.epoch === epoch &&
		!time.stepped &&
		time.now < Date.parse(record.expiresAt)
	);
}

/** Whether the token the fence state was read with holds the issue's live claim now: the `claim` gate (ADR 0012). */
export function holdsLiveClaim(state: ClaimState, clock: Date): boolean {
	return state.holds && isLive(state.record, claimTime(clock, state.highWater), state.epoch.epoch);
}

/** A live claim as anyone may see it. */
function viewOf(record: ClaimRecord): ClaimView {
	return {
		actor: record.actor,
		via: record.via,
		agent: record.agent,
		session: record.session,
		generation: record.generation,
		epoch: record.epoch,
		claimed_at: record.claimedAt,
		renewed_at: record.renewedAt,
		expires_at: record.expiresAt,
	};
}

/** The claim `issue show` gives: the live one, or null with a warning when the runtime store can't be read. */
export function shownClaim(
	read: ClaimRead,
	clock: Date,
): { readonly claim: ClaimView | null; readonly warnings: readonly Diagnostic[] } {
	if (read.kind === "unavailable") {
		return {
			claim: null,
			warnings: [
				{
					code: "claims.unavailable",
					severity: "warning",
					message: `Claims can't be read, so whether someone holds this issue is not shown: ${read.message}`,
				},
			],
		};
	}
	const time = claimTime(clock, read.highWater);
	return {
		claim: isLive(read.record, time, read.epoch) ? viewOf(read.record) : null,
		warnings: [],
	};
}

/** A project's live claims by issue UID, and a warning when the runtime store can't be read (then none). */
export interface LiveClaims {
	readonly claims: ReadonlyMap<string, ClaimView>;
	readonly warnings: readonly Diagnostic[];
}

/**
 * Every live claim of a project in one read-only pass (SHIP-273.2): one read of the runtime store, which never
 * creates or migrates it, then the lease rule of `issue show` for each. For lists and ready work.
 */
export async function liveClaims(
	reader: ClaimReader,
	clock: Clock,
	projectUid: string,
): Promise<LiveClaims> {
	const read = await reader.readClaims(projectUid);
	if (read.kind === "unavailable") {
		return {
			claims: new Map(),
			warnings: [
				{
					code: "claims.unavailable",
					severity: "warning",
					message: `Claims can't be read, so who holds each issue is not shown: ${read.message}`,
				},
			],
		};
	}
	const time = claimTime(clock.now(), read.highWater);
	const claims = new Map<string, ClaimView>();
	for (const [issueUid, record] of read.records) {
		if (isLive(record, time, read.epoch)) claims.set(issueUid, viewOf(record));
	}
	return { claims, warnings: [] };
}

/**
 * The live claims of these projects (ADR 0031, active agents across projects): one read of the runtime store for all
 * of them, which never creates or migrates it, then the lease rule of `issue show` with each project's epoch. No issue
 * file is read: a claim names its issue by UID. Projects keep the given order and only those with a live claim are
 * listed, each's claims by holder, then by the lease's end. A store that can't be read gives none and
 * `claims.unavailable`.
 */
export async function liveClaimsAcross(
	reader: ClaimReader,
	clock: Clock,
	projects: readonly ProjectDetail[],
): Promise<Outcome<LiveClaimList>> {
	const read = await reader.readAllClaims(projects.map((project) => project.uid));
	if (read.kind === "unavailable") {
		return success({ projects: [], holders: [], total: 0 }, [
			{
				code: "claims.unavailable",
				severity: "warning",
				message: `Claims can't be read, so who is active is not shown: ${read.message}`,
			},
		]);
	}
	const time = claimTime(clock.now(), read.highWater);
	const listed: { project: ReturnType<typeof refOf>; claims: LiveClaim[] }[] = [];
	const holders = new Set<string>();
	let total = 0;
	const seen = new Set<string>();
	for (const project of projects) {
		// A project registered twice (the same UID in two folders) is listed once.
		if (seen.has(project.uid)) continue;
		seen.add(project.uid);
		const found = read.projects.get(project.uid);
		if (found === undefined) continue;
		const claims: LiveClaim[] = [];
		for (const [issueUid, record] of found.records) {
			if (!isLive(record, time, found.epoch)) continue;
			claims.push({ issue_uid: issueUid, claim: viewOf(record) });
			holders.add(record.actor);
		}
		if (claims.length === 0) continue;
		claims.sort(
			(a, b) =>
				a.claim.actor.localeCompare(b.claim.actor, "en") ||
				Date.parse(a.claim.expires_at) - Date.parse(b.claim.expires_at) ||
				a.issue_uid.localeCompare(b.issue_uid, "en"),
		);
		total += claims.length;
		listed.push({ project: refOf(project), claims });
	}
	return success({
		projects: listed,
		holders: [...holders].sort((a, b) => a.localeCompare(b, "en")),
		total,
	});
}

/** A claim call's values, checked. */
export interface Asked {
	readonly holder: ClaimHolder | null;
	readonly actor: string;
	/** The lease asked for; null: the default (claim) or the claim's own length (renew). */
	readonly leaseMs: number | null;
}

interface Decided {
	readonly change: ClaimChange;
	readonly claim: ClaimView | null;
	readonly executions: ExecutionChanges;
}

/** The rule, inside the runtime store's transaction. */
function decide(
	operation: ClaimOperation,
	state: ClaimState,
	clock: Date,
	asked: Asked,
	shown: string,
): ClaimDecision<Outcome<Decided>> {
	const time = claimTime(clock, state.highWater);
	const at = new Date(time.now).toISOString();
	const base = { seen: at, endLeasesAt: time.stepped ? at : null };
	const answer = (result: Outcome<Decided>): ClaimDecision<Outcome<Decided>> => ({
		...base,
		put: null,
		grant: false,
		result,
	});
	const keep = (
		put: ClaimRecord,
		grant: boolean,
		change: ClaimChange,
	): ClaimDecision<Outcome<Decided>> => ({
		...base,
		put,
		grant,
		result: success({
			change,
			claim: put.state === "held" ? viewOf(put) : null,
			executions: NO_CHANGES,
		}),
	});

	const { record, holds } = state;
	const live = isLive(record, time, state.epoch.epoch) ? record : null;
	const mine = live !== null && holds;
	// A renewal by a holder whose claim someone else's followed hears that, not only who holds it now.
	if (live !== null && !holds && operation === "renew" && state.heldGeneration !== null) {
		return answer(lost(state, time, shown, asked.holder, { reason: "superseded" }));
	}
	if (live !== null && !holds && operation !== "revoke")
		return answer(held(live, shown, operation));

	switch (operation) {
		case "claim":
		case "renew": {
			if (mine) {
				const leaseMs = asked.leaseMs ?? live.leaseMs;
				return keep(
					{
						...live,
						leaseMs,
						renewedAt: at,
						expiresAt: new Date(time.now + leaseMs).toISOString(),
					},
					false,
					"renewed",
				);
			}
			if (operation === "renew") {
				return answer(lost(state, time, shown, asked.holder, { reason: lostReason(state) }));
			}
			const leaseMs = asked.leaseMs ?? CLAIM_LEASE_MINUTES.default * MINUTE;
			return keep(
				{
					generation: (record?.generation ?? 0) + 1,
					epoch: state.epoch.epoch,
					state: "held",
					actor: asked.actor,
					via: asked.holder?.via ?? "",
					agent: asked.holder?.agent ?? null,
					session: asked.holder?.session ?? null,
					leaseMs,
					claimedAt: at,
					renewedAt: at,
					expiresAt: new Date(time.now + leaseMs).toISOString(),
					endedAt: null,
					endedBy: null,
				},
				true,
				"claimed",
			);
		}
		case "release":
		case "revoke": {
			if (live === null) {
				return answer(success({ change: "none", claim: null, executions: NO_CHANGES }));
			}
			return keep(
				{
					...live,
					state: operation === "release" ? "released" : "revoked",
					endedAt: at,
					endedBy: asked.actor,
				},
				false,
				operation === "release" ? "released" : "revoked",
			);
		}
	}
}

const MINUTE = 60_000;

function held(live: ClaimRecord, shown: string, operation: ClaimOperation): Outcome<Decided> {
	const what = { claim: "claimed", renew: "renewed", release: "released", revoke: "revoked" }[
		operation
	];
	return failure(
		"conflict.claim_held",
		`${shown} is claimed by ${live.actor} (${live.via}) until ${live.expiresAt}, so it was not ${what}.`,
		{
			hint: `Pick other work, or wait until the lease ends; a person can take it back with \`shipfr issue revoke ${shown}\`. CLI commands by one actor share its claims, so each agent on the CLI needs its own --actor (or SHIPFR_ACTOR).`,
			details: {
				actor: live.actor,
				via: live.via,
				agent: live.agent,
				session: live.session,
				generation: live.generation,
				epoch: live.epoch,
				claimed_at: live.claimedAt,
				expires_at: live.expiresAt,
			},
		},
	);
}

/**
 * Why the caller holds no live claim, from what the store found: its own claim's end (released, revoked, from an
 * earlier epoch, or expired), an earlier generation of its own that someone else's claim followed, or none at all.
 */
function lostReason(state: ClaimState): ClaimLostReason {
	const { record, holds, heldGeneration, epoch } = state;
	if (record !== null && holds) {
		if (record.state === "released") return "released";
		if (record.state === "revoked") return "revoked";
		if (record.epoch !== epoch.epoch) return "reset";
		return "expired";
	}
	return heldGeneration !== null ? "superseded" : "never";
}

/** How the caller claims the issue again, as it would type it: the CLI command with its actor, or the MCP tool. */
function reclaim(shown: string, holder: ClaimHolder | null, actor: string | null = null): string {
	if (holder === null) {
		return actor === null
			? `\`shipfr issue claim ${shown}\` (MCP: issue_claim)`
			: `\`shipfr issue claim ${shown} --actor ${quoted(actor)}\``;
	}
	if (holder.via === "mcp" || holder.via.startsWith("mcp ")) {
		return `issue_claim with ref ${JSON.stringify(shown)}`;
	}
	return `\`shipfr issue claim ${shown} --actor ${quoted(holder.actor)}\``;
}

/** An actor as a shell word: as it is when it is plain, else in single quotes. */
function quoted(actor: string): string {
	return /^[A-Za-z0-9._@:+-]+$/.test(actor) ? actor : `'${actor.replaceAll("'", `'\\''`)}'`;
}

function lost<T>(
	state: ClaimState,
	time: ClaimTime,
	shown: string,
	holder: ClaimHolder | null,
	asked: {
		readonly reason: ClaimLostReason;
		/** For a fenced edit: what it would have changed, and its values as given. */
		readonly edit?: { readonly fields: readonly string[]; readonly submitted: unknown };
	},
): Outcome<T> {
	const { record, epoch } = state;
	const { reason, edit } = asked;
	const why: Record<ClaimLostReason, string> = {
		never: "no claim of yours is on it",
		expired: time.stepped
			? "its lease ended when the clock moved back"
			: `its lease ended at ${record?.expiresAt}`,
		released: "it was released",
		revoked: `${record?.endedBy ?? "someone"} revoked it at ${record?.endedAt}`,
		superseded:
			record === null
				? "someone else claimed it after you"
				: `${record.actor} (${record.via}) was granted it after you, as generation ${record.generation}`,
		reset:
			epoch.reason === "reset"
				? `${epoch.by ?? "someone"} reset the project's claims at ${epoch.rotatedAt}`
				: `ShipFR recovered an interrupted write in this project at ${epoch.rotatedAt}, which ends every claim from before`,
	};
	const done = edit === undefined ? "Nothing changed." : "Nothing was written.";
	const live = isLive(record, time, epoch.epoch) ? record : null;
	// A resume took the claim with its execution (ADR 0014): name it, so the old session knows its work goes on.
	const resumed =
		reason === "superseded" && live !== null
			? (state.executions.find((row) => row.endedAt === null && row.generation === live.generation)
					?.id ?? null)
			: null;
	return failure(
		"conflict.claim_lost",
		`You hold no live claim on ${shown}: ${why[reason]}. ${done}`,
		{
			hint:
				live !== null
					? `${live.actor} holds it until ${live.expiresAt}: pick other work, or once it is free claim it again with ${reclaim(shown, holder)}.`
					: `Read it again, then claim it again with ${reclaim(shown, holder)}.`,
			details: {
				reason,
				generation: record?.generation ?? null,
				your_generation: state.heldGeneration,
				epoch: epoch.epoch,
				expires_at: record?.expiresAt ?? null,
				...(live === null
					? {}
					: { actor: live.actor, via: live.via, agent: live.agent, session: live.session }),
				...(resumed === null ? {} : { execution: resumed }),
				...(edit === undefined ? {} : { fields: edit.fields, submitted: edit.submitted }),
			},
		},
	);
}

/** What a resume decided (ADR 0014, the reconnect handle), inside the claim's transaction. */
export type ResumeDecided =
	| {
			readonly kind: "resumed" | "unchanged";
			readonly claim: ClaimView;
			/** The execution's row as it was found. */
			readonly row: ExecutionRecord;
	  }
	/** This machine's runtime store has no row for it. */
	| { readonly kind: "orphaned" }
	/** It ended: recorded before, or derived now and recorded by this call. */
	| { readonly kind: "ended"; readonly end: EndedExecution }
	| { readonly kind: "wrong_agent"; readonly agent: string | null; readonly actor: string };

/**
 * The resume rule (ADR 0014, call 7), inside one transaction of the runtime store: the execution's row must have no
 * end, recorded or derived (an end derived now is recorded); the caller must have its profile, or, for one without a
 * profile, be its actor. Both are this computer's record, the row's profile and the live claim's actor, never the
 * execution file's, which a pull may have changed. The caller's own live claim is `unchanged`. Otherwise the caller is
 * granted the claim at the next generation, with the claim's lease length from now, and the row moves to that
 * generation and session, so the session that held it before is fenced out (`superseded`).
 */
export function decideResume(
	state: ClaimState,
	clock: Date,
	holder: ClaimHolder,
	uid: string,
): ClaimDecision<ResumeDecided> {
	const time = claimTime(clock, state.highWater);
	const at = new Date(time.now).toISOString();
	const base = { seen: at, endLeasesAt: time.stepped ? at : null, put: null, grant: false };
	const row = state.executions.find((candidate) => candidate.uid === uid);
	if (row === undefined) return { ...base, result: { kind: "orphaned" } };
	if (row.endedAt !== null && row.outcome !== null) {
		return {
			...base,
			result: {
				kind: "ended",
				end: { record: row, end: { outcome: row.outcome, at: row.endedAt, by: null } },
			},
		};
	}
	const derived = derivedEnd(row, state.record, time, state.epoch);
	if (derived !== null) {
		const end = { ...derived, at: derived.at ?? at };
		return {
			...base,
			executions: {
				start: null,
				end: [{ uid: row.uid, endedAt: end.at, outcome: end.outcome }],
				touch: [],
			},
			result: { kind: "ended", end: { record: row, end } },
		};
	}
	// No end derived: the claim is held at the row's generation, in this epoch, with its lease running.
	const record = state.record as ClaimRecord;
	const allowed = row.agent !== null ? holder.agent === row.agent : holder.actor === record.actor;
	if (!allowed) {
		return { ...base, result: { kind: "wrong_agent", agent: row.agent, actor: record.actor } };
	}
	if (state.holds) return { ...base, result: { kind: "unchanged", claim: viewOf(record), row } };
	const put: ClaimRecord = {
		...record,
		generation: record.generation + 1,
		state: "held",
		actor: holder.actor,
		via: holder.via,
		agent: holder.agent ?? null,
		session: holder.session ?? null,
		claimedAt: at,
		renewedAt: at,
		expiresAt: new Date(time.now + record.leaseMs).toISOString(),
		endedAt: null,
		endedBy: null,
	};
	return {
		...base,
		put,
		grant: true,
		executions: {
			start: null,
			end: [],
			touch: [],
			resume: {
				uid: row.uid,
				generation: put.generation,
				agent: put.agent,
				session: put.session,
			},
		},
		result: { kind: "resumed", claim: viewOf(put), row },
	};
}

/** What a fenced edit asks: the protected fields it sets and its values as given, for the answer. */
export interface FenceAsk {
	readonly fields: readonly string[];
	readonly submitted: unknown;
	readonly holder: ClaimHolder | null;
	/** Who asks when no holder was sent, for the command in the hint; null when unknown. */
	readonly actor: string | null;
	/** The issue as the answer names it. */
	readonly shown: string;
}

/**
 * The fence (SHIP-39, decision-28): may an edit that sets a protected field go ahead, judged from what the store
 * found under the project lock? On an issue with a live claim only its holder may; otherwise anyone may, except a
 * caller whose own claim on it ended other than by its own release (expired, revoked, reset or superseded), which
 * must claim it again. Null: go ahead.
 */
export function fenceCheck<T>(state: ClaimState, clock: Date, ask: FenceAsk): Outcome<T> | null {
	const time = claimTime(clock, state.highWater);
	const { record, holds } = state;
	const edit = { fields: ask.fields, submitted: ask.submitted };
	if (isLive(record, time, state.epoch.epoch)) {
		if (holds) return null;
		if (state.heldGeneration !== null) {
			return lost(state, time, ask.shown, ask.holder, { reason: "superseded", edit });
		}
		const what = ask.fields.join(", ");
		return failure(
			"conflict.claim_held",
			`${ask.shown} is claimed by ${record.actor} (${record.via}) until ${record.expiresAt}, so its ${what} can't be set without that claim. Nothing was written.`,
			{
				hint: `Pick other work, or ask ${record.actor} to release it; a person can take it back with \`shipfr issue revoke ${ask.shown}\`. Other fields can still be edited. CLI commands by one actor share its claims, so each agent on the CLI needs its own --actor (or SHIPFR_ACTOR). Once it is free, claim it with ${reclaim(ask.shown, ask.holder, ask.actor)}.`,
				details: {
					actor: record.actor,
					via: record.via,
					agent: record.agent,
					session: record.session,
					generation: record.generation,
					epoch: record.epoch,
					claimed_at: record.claimedAt,
					expires_at: record.expiresAt,
					fields: ask.fields,
					submitted: ask.submitted,
				},
			},
		);
	}
	const reason = lostReason(state);
	if (reason === "never" || reason === "released") return null;
	return lost(state, time, ask.shown, ask.holder, { reason, edit });
}

/** Checks a claim call's holder (or actor, for revoke) and lease, never echoing the token. */
export function parseRequest(
	operation: ClaimOperation,
	request: Omit<ClaimRequest, "scope" | "ref">,
): Outcome<Asked> {
	let holder: ClaimHolder | null = null;
	let actorGiven: string | undefined;
	if (operation === "revoke") {
		actorGiven = request.actor;
	} else {
		const given = parseHolder(request.holder);
		if (!given.ok) return given;
		holder = given.value;
		actorGiven = holder.actor;
	}
	const actor = name("actor", actorGiven);
	if (!actor.ok) return actor;

	const minutes = request.lease_minutes;
	if (minutes === undefined || operation === "release" || operation === "revoke") {
		return success({ holder, actor: actor.value, leaseMs: null });
	}
	if (
		typeof minutes !== "number" ||
		!Number.isInteger(minutes) ||
		minutes < CLAIM_LEASE_MINUTES.min ||
		minutes > CLAIM_LEASE_MINUTES.max
	) {
		return failure(
			"invalid_input",
			`${JSON.stringify(minutes)} is not a lease length: give whole minutes from ${CLAIM_LEASE_MINUTES.min} to ${CLAIM_LEASE_MINUTES.max} (24 hours).`,
			{ details: { field: "lease_minutes", value: minutes } },
		);
	}
	return success({ holder, actor: actor.value, leaseMs: minutes * MINUTE });
}

/** Checks a claim holder as given: a token of the right shape (never echoed), an actor and a `via`. */
/** An actor's name as claims take it (an edit's `actor`). */
export function parseActor(given: unknown): Outcome<string> {
	return name("actor", given);
}

export function parseHolder(given: unknown): Outcome<ClaimHolder> {
	const holder = given as Partial<ClaimHolder> | null;
	if (
		typeof holder !== "object" ||
		holder === null ||
		typeof holder.token !== "string" ||
		!TOKEN.test(holder.token)
	) {
		// Never echoes the token.
		return failure(
			"invalid_input",
			"The claim holder's token is missing or not 32 to 256 base64url characters.",
			{ details: { field: "holder.token" } },
		);
	}
	const via = name("via", holder.via);
	if (!via.ok) return via;
	const actor = name("actor", holder.actor);
	if (!actor.ok) return actor;
	if (
		holder.agent !== undefined &&
		(typeof holder.agent !== "string" || !AGENT_NAME.test(holder.agent))
	) {
		return failure("invalid_input", "The claim holder's agent is not an agent profile name.", {
			details: { field: "holder.agent", value: holder.agent ?? null },
		});
	}
	if (
		holder.session !== undefined &&
		(typeof holder.session !== "string" || !SESSION.test(holder.session))
	) {
		return failure("invalid_input", "The claim holder's session is not a lowercase UUID.", {
			details: { field: "holder.session", value: holder.session ?? null },
		});
	}
	return success({
		token: holder.token,
		actor: actor.value,
		via: via.value,
		...(holder.agent === undefined ? {} : { agent: holder.agent }),
		...(holder.session === undefined ? {} : { session: holder.session }),
	});
}

/** An MCP session's ID as ADR 0014 makes it: a UUID (v7) in lowercase canonical form. */
const SESSION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Ends every claim in a project by moving it to its next claim epoch (SHIP-40), under the project lock the caller
 * holds. Claims from before are over: their holders hear `conflict.claim_lost` (reason `reset`) and claim again.
 */
export async function resetClaims(
	ports: { readonly runtime: RuntimeStore; readonly clock: Clock; readonly events?: EventSink },
	project: ProjectDetail,
	input: { readonly actor: unknown },
): Promise<Outcome<ClaimsReset>> {
	const actor = name("actor", input.actor);
	if (!actor.ok) return actor;
	const at = ports.clock.now().toISOString();
	const rotated = await ports.runtime.rotateEpoch(project.uid, {
		reason: "reset",
		by: actor.value,
		at,
		// The way out of a store that holds a row it can't read, which stops every other claim call.
		mend: true,
	});
	const removed = rotated.removed ?? [];
	if (rotated.ended > 0 || removed.length > 0) claimsReset(ports.events, project, actor.value);
	return success({
		project: refOf(project),
		epoch: rotated.epoch,
		ended: rotated.ended,
		reset_at: at,
		...(removed.length === 0 ? {} : { removed: removed.map(removedState) }),
	});
}

function removedState(row: RemovedRow): RemovedClaimState {
	return {
		kind: row.table === "claims" ? "claim" : row.table === "executions" ? "execution" : "epoch",
		uid: row.uid,
		why: row.why,
		...(row.id === undefined ? {} : { id: row.id }),
		...(row.file === undefined ? {} : { file: row.file }),
		...(row.dispatchKey === undefined ? {} : { dispatch_key: row.dispatchKey }),
	};
}

/**
 * Tells clients a project's claims ended at once (an epoch moved on), so they drop the owners they show. `actor` is who
 * reset them; a recovery's epoch change names no one.
 */
export function claimsReset(
	events: EventSink | undefined,
	project: Pick<ProjectDetail, "uid" | "key" | "path">,
	actor?: string,
): void {
	try {
		events?.publish({
			kind: "project.claims_reset",
			origin: "shipfr",
			project: { uid: project.uid, key: project.key, path: project.path },
			issue: null,
			revision: null,
			fields: null,
			...(actor === undefined ? {} : { actor }),
		});
	} catch {
		// The epoch moved on; a sink that fails changes nothing (ADR 0005).
	}
}

function name(field: "actor" | "via", value: unknown): Outcome<string> {
	if (typeof value !== "string") {
		return failure("invalid_input", `The claim's ${field} is missing.`, { details: { field } });
	}
	const checked = text(field, value);
	if (!checked.ok) return checked;
	if (value.length > NAME_MAX) {
		return failure(
			"invalid_input",
			`The ${field} is ${value.length} characters long; use at most ${NAME_MAX}.`,
			{ details: { field } },
		);
	}
	return checked;
}

/**
 * A submit's fence (ADR 0014): the caller's live claim on the issue, in every workflow, from what the store found
 * under the project lock. Someone else's live claim is `conflict.claim_held`; the caller's lapsed, released or
 * superseded claim, or none at all, `conflict.claim_lost` with its reason. Null: the caller holds it.
 */
export function requireLiveClaim<T>(
	state: ClaimState,
	clock: Date,
	ask: { readonly shown: string; readonly holder: ClaimHolder; readonly submitted: unknown },
): Outcome<T> | null {
	const time = claimTime(clock, state.highWater);
	const { record, holds } = state;
	const edit = { fields: ["status"], submitted: ask.submitted };
	if (isLive(record, time, state.epoch.epoch)) {
		if (holds) return null;
		if (state.heldGeneration !== null) {
			return lost(state, time, ask.shown, ask.holder, { reason: "superseded", edit });
		}
		return failure(
			"conflict.claim_held",
			`${ask.shown} is claimed by ${record.actor} (${record.via}) until ${record.expiresAt}, so it can't be submitted: a submit needs your live claim. Nothing was written.`,
			{
				hint: `Pick other work; a person can take it back with \`shipfr issue revoke ${ask.shown}\`. CLI commands by one actor share its claims, so each agent on the CLI needs its own --actor (or SHIPFR_ACTOR).`,
				details: {
					actor: record.actor,
					via: record.via,
					agent: record.agent,
					session: record.session,
					generation: record.generation,
					epoch: record.epoch,
					claimed_at: record.claimedAt,
					expires_at: record.expiresAt,
					fields: edit.fields,
					submitted: ask.submitted,
				},
			},
		);
	}
	return lost(state, time, ask.shown, ask.holder, { reason: lostReason(state), edit });
}

/**
 * A submit's last step (ADR 0014, call 10), in one transaction of the runtime store: the execution ends as
 * `submitted` and, unless `keepClaim`, the caller's claim is released. The file holds the end by now, so the
 * execution's end is recorded whatever became of the claim: one whose lease ended meanwhile (a clock that stepped) is
 * simply over, and one somebody else holds is refused as a renewal is. The released claim's change is published.
 */
export async function endSubmitted(
	ports: ClaimPorts,
	project: ProjectDetail,
	asked: Asked,
	target: ClaimTarget,
	execution: { readonly uid: string; readonly at: string },
	keepClaim: boolean,
): Promise<Outcome<ClaimView | null>> {
	const shown = target.id ?? target.file;
	const decided = await ports.runtime.updateClaim(
		{ projectUid: project.uid, issueUid: target.uid },
		asked.holder?.token ?? null,
		(state): ClaimDecision<Outcome<ClaimView | null>> => {
			const time = claimTime(ports.clock.now(), state.highWater);
			const at = new Date(time.now).toISOString();
			const base = { seen: at, endLeasesAt: time.stepped ? at : null, grant: false };
			const live = isLive(state.record, time, state.epoch.epoch) ? state.record : null;
			const end = state.executions.some((row) => row.uid === execution.uid && row.endedAt === null)
				? [{ uid: execution.uid, endedAt: execution.at, outcome: "submitted" as const }]
				: [];
			const executions: ExecutionDecision = { start: null, end, touch: [] };
			if (live === null && end.length > 0) {
				return { ...base, put: null, executions, result: success(null) };
			}
			if (live === null || !state.holds) {
				const reason = live !== null ? "superseded" : lostReason(state);
				const refused =
					live !== null && state.heldGeneration === null
						? held(live, shown, "renew")
						: lost<Decided>(state, time, shown, asked.holder, { reason });
				if (refused.ok) throw new Error("a refusal succeeded");
				return { ...base, put: null, executions, result: { ok: false, error: refused.error } };
			}
			if (keepClaim) return { ...base, put: null, executions, result: success(viewOf(live)) };
			return {
				...base,
				put: { ...live, state: "released", endedAt: at, endedBy: asked.actor },
				executions,
				result: success(null),
			};
		},
	);
	if (!decided.ok || keepClaim) return decided;
	try {
		ports.events?.publish({
			kind: CHANGE_KIND.released,
			origin: "shipfr",
			project: { uid: project.uid, key: project.key, path: project.path },
			issue: { uid: target.uid, id: target.id, file: target.name, previous_file: null },
			revision: null,
			fields: null,
			...attributionOf(asked.holder, asked.actor),
		});
	} catch {
		// The release is kept; a sink that fails changes nothing (ADR 0005).
	}
	return decided;
}

/**
 * Records the end of an execution whose submit stopped after its file (ADR 0014, SHIP-570), found by the file its
 * journal entry names. An end already recorded stands, and nothing happens when no execution of the issue has that file
 * here. The claim isn't touched: the caller moved the epoch on first.
 */
export async function recordSubmittedEnd(
	ports: Pick<ClaimPorts, "runtime" | "clock">,
	key: ClaimKey,
	file: string,
	endedAt: string,
): Promise<void> {
	await ports.runtime.updateClaim(key, null, (state): ClaimDecision<null> => {
		const time = claimTime(ports.clock.now(), state.highWater);
		const at = new Date(time.now).toISOString();
		const row = state.executions.find((candidate) => candidate.file === file);
		const end =
			row === undefined || row.endedAt !== null
				? []
				: [
						{
							uid: row.uid,
							endedAt: new Date(endedAt).toISOString(),
							outcome: "submitted" as const,
						},
					];
		return {
			seen: at,
			endLeasesAt: time.stepped ? at : null,
			put: null,
			grant: false,
			executions: { start: null, end, touch: [] },
			result: null,
		};
	});
}

/** The caller's live claim in a claim read made with its token (ADR 0030's dispatched start); null when it holds none. */
export function callerClaimOf(read: ClaimRead, clock: Date): ClaimView | null {
	if (read.kind !== "read" || read.holds !== true) return null;
	return isLive(read.record, claimTime(clock, read.highWater), read.epoch)
		? viewOf(read.record as ClaimRecord)
		: null;
}

/** The live claim of a fence state as anyone may see it (a reopen's answer, ADR 0026); null when there is none. */
export function liveClaimOf(state: ClaimState, clock: Date): ClaimView | null {
	return isLive(state.record, claimTime(clock, state.highWater), state.epoch.epoch)
		? viewOf(state.record as ClaimRecord)
		: null;
}
