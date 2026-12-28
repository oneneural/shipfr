import type { Scope } from "./api.ts";
import type {
	ExecutionChange,
	ExecutionRunnerInput,
	ExecutionWorkspaceInput,
} from "./execution.ts";
import type { ProjectRef } from "./issue.ts";
import type { SecretAllowance } from "./secrets.ts";

/**
 * Who asks for a claim (SHIP-37, SHIP-38, SHIP-41). The token proves it: the caller makes it, keeps it out of sight
 * and sends it with every claim call; ShipFR keeps only its digest and never returns it. One token is one holder: an
 * MCP session has its own, and CLI commands by the same actor share one. The actor and `via` only say who it is.
 */
export interface ClaimHolder {
	/** 32 to 256 characters of `A-Z a-z 0-9 - _` (base64url), random and secret. */
	readonly token: string;
	/** Who holds the claim, as shown: a non-empty single line, as for `assignee`. */
	readonly actor: string;
	/** How the holder reaches ShipFR, as shown: `cli`, or `mcp` and the MCP client's name. */
	readonly via: string;
	/**
	 * The agent profile the MCP session started with (`mcp start --agent`, ADR 0014), as shown; left out without one
	 * and on the CLI (call 12). A label, not proof: the token is the proof.
	 */
	readonly agent?: string;
	/** The MCP session's ID, a UUIDv7 made when the process started; not a secret. Left out on the CLI. */
	readonly session?: string;
}

/** Claims an issue, or renews the caller's own live claim. */
export interface ClaimIssueInput extends SecretAllowance {
	readonly scope: Scope;
	/** A readable ID (`ATL-42`, any case) or a UID. */
	readonly ref: string;
	readonly holder: ClaimHolder;
	/** How long the lease lasts from now: 1 to 1440 minutes; 60 when left out. */
	readonly lease_minutes?: number;
	/** Also open an execution under the claim, as `execution start` does (ADR 0014). Only on a claim, not a renewal. */
	readonly start?: boolean;
	/** With `start`: the attempt's runner (ADR 0030). */
	readonly runner?: ExecutionRunnerInput;
	/** With `start`: the workspace as told, instead of the checkout read in the caller's folder (ADR 0030). */
	readonly workspace?: ExecutionWorkspaceInput;
	/** With `start`: the folder to read the checkout in, instead of the caller's (ADR 0030). */
	readonly folder?: string;
	/** With `start`: names the attempt for good; a start with a key an attempt has returns it (ADR 0030). */
	readonly dispatch_key?: string;
	/** With `start`: the attempt this one retries, by ID, an execution of the same issue (ADR 0030). */
	readonly retry_of?: string;
}

/** Renews the caller's live claim for its length (or `lease_minutes`) from now. */
export type RenewClaimInput = ClaimIssueInput;

/** Ends the caller's own claim. */
export interface ReleaseClaimInput extends SecretAllowance {
	readonly scope: Scope;
	readonly ref: string;
	readonly holder: ClaimHolder;
	/**
	 * The control the release answers (ADR 0030): a cancel or retry of the attempt it ends, by ID or UID. Its `## Ended`
	 * entry gets a `Control: <control ID>` fact.
	 */
	readonly control?: string;
}

/** Ends whoever's live claim an issue has: a person taking the issue back. Needs no token; the actor is recorded. */
export interface RevokeClaimInput {
	readonly scope: Scope;
	readonly ref: string;
	/** Who revokes it, as shown: a non-empty single line. */
	readonly actor: string;
}

/** A live claim, as anyone may see it. Never carries the token. */
export interface ClaimView {
	readonly actor: string;
	readonly via: string;
	/** The holder's agent profile (ADR 0014); null when it claimed without one. */
	readonly agent: string | null;
	/** The holder's MCP session ID; null for the CLI or a claim from before sessions. */
	readonly session: string | null;
	/** Counts the claims ever granted on this issue, from 1; a renewal keeps it. The fencing generation. */
	readonly generation: number;
	/**
	 * The project's claim epoch it was granted in, from 1. Recovering a write killed mid-way, or `project
	 * reset-claims`, moves the project to the next epoch and ends every claim from before (SHIP-40).
	 */
	readonly epoch: number;
	/** When this claim was granted, ISO 8601 in UTC. */
	readonly claimed_at: string;
	/** When it was last renewed; equal to `claimed_at` until then. */
	readonly renewed_at: string;
	/** When the lease ends unless renewed. */
	readonly expires_at: string;
}

/** What a claim call did. `none`: nothing to do (a release or revoke of an issue no one holds). */
export type ClaimChange = "claimed" | "renewed" | "released" | "revoked" | "none";

/** The result of `issue claim`, `renew`, `release` and `revoke`. */
export interface IssueClaim {
	readonly project: ProjectRef;
	readonly issue: {
		readonly uid: string;
		readonly id: string | null;
		readonly title: string | null;
		/** Relative to the project root. */
		readonly file: string;
	};
	readonly change: ClaimChange;
	/** The claim now: the caller's after a claim or renew; null after a release or revoke. */
	readonly claim: ClaimView | null;
	/**
	 * The execution a claim with `start` opened or returned, or the live one a release or revoke ended (ADR 0014);
	 * absent otherwise.
	 */
	readonly execution?: ExecutionChange;
}

/**
 * Why the caller holds no live claim (`conflict.claim_lost`): its own lease ended, was released or was revoked;
 * `superseded`, when someone was granted the issue after its claim; `reset`, when its claim is from before the
 * project's claim epoch moved on (a recovery or `project reset-claims`); or `never`, when it never held one.
 */
export type ClaimLostReason = "expired" | "released" | "revoked" | "superseded" | "reset" | "never";

/**
 * The fields a live claim protects (decision-28): the issue's execution state. On an issue someone holds, an edit
 * that sets any of them needs the holder's claim; the other fields stay open to anyone under revision checks. ADR 0012
 * adds the three blocked keys it defines to decision-28's `status`, `blocked` and `blocked_reason`.
 */
export const CLAIM_PROTECTED_FIELDS = [
	"status",
	"blocked",
	"blocked_type",
	"blocked_reason",
	"blocked_owner",
	"blocked_next_action",
] as const;

/** One of `CLAIM_PROTECTED_FIELDS`. */
export type ClaimProtectedField = (typeof CLAIM_PROTECTED_FIELDS)[number];

/**
 * Ends every claim in a project by moving it to the next claim epoch (SHIP-40): a person starting over, for example
 * after restoring the data folder. Needs no token; the actor is recorded.
 */
export interface ResetClaimsInput {
	readonly scope: Scope;
	/** Who resets them, as shown: a non-empty single line. */
	readonly actor: string;
}

/** The result of `project reset-claims`. */
export interface ClaimsReset {
	readonly project: ProjectRef;
	/** The project's claim epoch from now on. */
	readonly epoch: number;
	/** How many live claims it ended. */
	readonly ended: number;
	/** When, ISO 8601 in UTC. */
	readonly reset_at: string;
	/**
	 * What this machine's runtime store held of the project and couldn't read, taken out so claims work again; absent when
	 * there was nothing. The files, the reviews and the controls stay.
	 */
	readonly removed?: readonly RemovedClaimState[];
}

/** One claim, claim epoch or attempt taken out of the runtime store, and what is lost with it. */
export interface RemovedClaimState {
	readonly kind: "claim" | "epoch" | "execution";
	/** The claim's issue UID, or the attempt's own; null for the epoch. */
	readonly uid: string | null;
	/** What couldn't be read. */
	readonly why: string;
	/** For an attempt: its ID and its file, which stays. */
	readonly id?: string;
	readonly file?: string;
	/** For an attempt started on this machine with a dispatch key: only the file holds the key now, so keep the file. */
	readonly dispatch_key?: string;
}

/**
 * Live claims across the registered projects (ADR 0031, active agents across projects): `claim list`, and the status
 * bar's count outside a project. With `scope`, one project's; without, every registered project's.
 */
export interface ListLiveClaimsInput {
	readonly scope?: Scope;
}

/** One live claim: the issue it holds, by UID (no issue file is read), and the claim. */
export interface LiveClaim {
	readonly issue_uid: string;
	readonly claim: ClaimView;
}

/**
 * The live claims of the registered projects, from one read of the runtime store and no issue file. Each project with
 * one or more live claims, in the project list's order, its claims by holder, then by the lease's end.
 */
export interface LiveClaimList {
	readonly projects: readonly {
		readonly project: ProjectRef;
		readonly claims: readonly LiveClaim[];
	}[];
	/** The distinct holders (actors) across them, sorted: the status bar's "n agents active". */
	readonly holders: readonly string[];
	/** How many live claims in all. */
	readonly total: number;
}

/** Default and bounds of a lease. */
export const CLAIM_LEASE_MINUTES = { default: 60, min: 1, max: 1440 } as const;
