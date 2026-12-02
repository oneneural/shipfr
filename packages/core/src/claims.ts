import {
	type ChangeKind,
	CLAIM_LEASE_MINUTES,
	type ClaimChange,
	type ClaimHolder,
	type ClaimLostReason,
	type ClaimView,
	type Diagnostic,
	type IssueClaim,
	type Outcome,
	type ProjectDetail,
	type Scope,
} from "@shipfr/contracts";
import { text } from "./edit-values.ts";
import { findIssue, loadIssues, parseIssueRef, refOf } from "./issues.ts";
import { failure, success } from "./outcome.ts";
import type {
	ClaimDecision,
	ClaimRead,
	ClaimRecord,
	ClaimState,
	Clock,
	ContentReader,
	EventSink,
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

interface ClaimPorts {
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

/**
 * Claims, renews, releases or revokes an issue's claim (SHIP-37, SHIP-38). The issue is found by its reference and
 * keyed by its UID; the decision is one transaction of the runtime store, so two callers racing for one issue get one
 * owner. No project lock is taken: a claim changes no file. A change is published after it is kept.
 */
export async function runClaim(
	ports: ClaimPorts,
	project: ProjectDetail,
	operation: ClaimOperation,
	request: ClaimRequest,
): Promise<Outcome<IssueClaim>> {
	const asked = parseRequest(operation, request);
	if (!asked.ok) return asked;
	const wanted = parseIssueRef(request.ref);
	if (!wanted.ok) return wanted;
	const loaded = await loadIssues(ports.content, project);
	if (!loaded.ok) return loaded;
	const found = findIssue(loaded.value, wanted.value, project, "Claim");
	if (!found.ok) return found;
	const { name, detail } = found.value;
	const shown = detail.id ?? detail.file;
	if (detail.uid === null) {
		return failure(
			"validation.failed",
			`${detail.file} has no valid uid, so it can't be claimed: claims are kept by the issue's UID.`,
			{
				hint: `Fix its frontmatter so \`shipfr issue show ${shown}\` shows a uid.`,
				details: { file: detail.file },
			},
		);
	}

	const decided = await ports.runtime.updateClaim(
		{ projectUid: project.uid, issueUid: detail.uid },
		operation === "revoke" ? null : (asked.value.holder?.token ?? null),
		(state) => decide(operation, state, ports.clock.now(), asked.value, shown),
	);
	if (!decided.ok) return decided;
	const { change, claim } = decided.value;
	if (change !== "none") {
		try {
			ports.events?.publish({
				kind: CHANGE_KIND[change],
				origin: "shipfr",
				project: { uid: project.uid, key: project.key, path: project.path },
				issue: { uid: detail.uid, id: detail.id, file: name, previous_file: null },
				revision: null,
				fields: null,
			});
		} catch {
			// The claim is kept; a sink that fails changes nothing (ADR 0005).
		}
	}
	return success({
		project: refOf(project),
		issue: { uid: detail.uid, id: detail.id, title: detail.title, file: detail.file },
		change,
		claim,
	});
}

const CHANGE_KIND: Readonly<Record<Exclude<ClaimChange, "none">, ChangeKind>> = {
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

/** Whether a claim is held and its lease is still running at `time`. */
function isLive(record: ClaimRecord | null, time: ClaimTime): record is ClaimRecord {
	return (
		record !== null &&
		record.state === "held" &&
		!time.stepped &&
		time.now < Date.parse(record.expiresAt)
	);
}

/** A live claim as anyone may see it. */
function viewOf(record: ClaimRecord): ClaimView {
	return {
		actor: record.actor,
		via: record.via,
		generation: record.generation,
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
	return { claim: isLive(read.record, time) ? viewOf(read.record) : null, warnings: [] };
}

interface Asked {
	readonly holder: ClaimHolder | null;
	readonly actor: string;
	/** The lease asked for; null: the default (claim) or the claim's own length (renew). */
	readonly leaseMs: number | null;
}

interface Decided {
	readonly change: ClaimChange;
	readonly claim: ClaimView | null;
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
		result: success({ change, claim: put.state === "held" ? viewOf(put) : null }),
	});

	const { record, holds } = state;
	const live = isLive(record, time) ? record : null;
	const mine = live !== null && holds;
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
			if (operation === "renew") return answer(lost(record, holds, time, shown));
			const leaseMs = asked.leaseMs ?? CLAIM_LEASE_MINUTES.default * MINUTE;
			return keep(
				{
					generation: (record?.generation ?? 0) + 1,
					state: "held",
					actor: asked.actor,
					via: asked.holder?.via ?? "",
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
			if (live === null) return answer(success({ change: "none", claim: null }));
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
				generation: live.generation,
				claimed_at: live.claimedAt,
				expires_at: live.expiresAt,
			},
		},
	);
}

function lost(
	record: ClaimRecord | null,
	holds: boolean,
	time: ClaimTime,
	shown: string,
): Outcome<Decided> {
	const reason: ClaimLostReason =
		record === null || !holds
			? "never"
			: record.state === "released"
				? "released"
				: record.state === "revoked"
					? "revoked"
					: "expired";
	const why: Record<ClaimLostReason, string> = {
		never: "no claim of yours is on it",
		expired: time.stepped
			? "its lease ended when the clock moved back"
			: `its lease ended at ${record?.expiresAt}`,
		released: "it was released",
		revoked: `${record?.endedBy ?? "someone"} revoked it at ${record?.endedAt}`,
	};
	return failure(
		"conflict.claim_lost",
		`You hold no live claim on ${shown}: ${why[reason]}. Nothing changed.`,
		{
			hint: `Claim it again with \`shipfr issue claim ${shown}\` (MCP: issue_claim).`,
			details: {
				reason,
				generation: record?.generation ?? null,
				expires_at: record?.expiresAt ?? null,
			},
		},
	);
}

function parseRequest(operation: ClaimOperation, request: ClaimRequest): Outcome<Asked> {
	let holder: ClaimHolder | null = null;
	let actorGiven: string | undefined;
	if (operation === "revoke") {
		actorGiven = request.actor;
	} else {
		const given = request.holder;
		if (
			typeof given !== "object" ||
			given === null ||
			typeof given.token !== "string" ||
			!TOKEN.test(given.token)
		) {
			// Never echoes the token.
			return failure(
				"invalid_input",
				"The claim holder's token is missing or not 32 to 256 base64url characters.",
				{ details: { field: "holder.token" } },
			);
		}
		const via = name("via", given.via);
		if (!via.ok) return via;
		holder = { token: given.token, actor: given.actor, via: via.value };
		actorGiven = given.actor;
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
