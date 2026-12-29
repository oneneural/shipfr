import type {
	ClaimView,
	ControlAckView,
	ControlBlockedReason,
	ControlFileProblem,
	ControlKind,
	ControlState,
	ControlUnverifiedReason,
	ControlView,
	ExecutionShow,
	ProjectSummary,
	WorkflowCategory,
} from "@shipfr/contracts";
import { viaLabel } from "./inbox.ts";
import { isArchived } from "./state.ts";

/**
 * A person's controls of an agent's attempt from the web (ADR 0030): what the Agent work panel and the palette may ask
 * of the attempt in view, and how a control's state reads. A cancel or retry is a request to the attempt's runner,
 * which acts and acknowledges it; ShipFR never stops or starts an agent itself.
 */

/** How a control's kind reads, as a noun. */
export const CONTROL_KIND_LABEL: Readonly<Record<ControlKind, string>> = {
	cancel: "Cancel",
	retry: "Retry",
};

/** How a control's state reads (ADR 0030). */
const CONTROL_STATE_LABEL: Readonly<Record<ControlState, string>> = {
	pending: "Waiting for the runner",
	unsupported: "Its runner can't act on it",
	accepted: "Acknowledged",
	refused: "Refused",
	withdrawn: "Withdrawn",
	done: "Done",
	blocked: "Blocked",
	unverified: "Unverified",
};

/** Why a control is blocked, in words (ADR 0030's reasons). */
const BLOCKED_REASON_LABEL: Readonly<Record<ControlBlockedReason, string>> = {
	issue_closed: "the issue is done or canceled",
	issue_blocked: "the issue is marked blocked",
	claim_held: "someone else holds the issue's claim",
	live_attempt: "another attempt at the issue is running",
	stalled: "the runner acknowledged it longer ago than a lease and it isn't done",
	runner_unseen: "the runner hasn't checked in since it was made",
};

/** Why a control isn't verified, for a person who reads it on the issue's page. */
const UNVERIFIED_LABEL: Readonly<Record<ControlUnverifiedReason, string>> = {
	no_seal: "it was written by another tool or an older ShipFR",
	bad_seal: "it was made on another machine, or edited",
	no_key: "it was made on another machine",
	copied: "it is a copy of another one",
};

/** What became of a file, after its name. */
const FILE_PROBLEM: Readonly<Record<ControlFileProblem, string>> = {
	missing: "is missing here",
	altered: "has been altered",
	no_key: "can't be checked: this computer has no key for it",
};

/** What an open control given on this computer says when its file is gone or altered: it still asks. */
export function missingText(
	problem: ControlFileProblem,
	{ kind, ack }: Pick<ControlView, "kind" | "ack">,
): string {
	const ends =
		ack?.counts === true
			? `It still counts until ${kind === "retry" ? "the next attempt starts" : "the attempt ends"}.`
			: "It still asks until it is answered or you withdraw it.";
	return `The file of this ${kind ?? "control"} ${FILE_PROBLEM[problem]}, so ShipFR can't say why it was asked. ${ends}`;
}

/** What an answer given on this computer says when its file is gone or altered. */
export function missingAnswerText(problem: ControlFileProblem): string {
	return `The file of this answer ${FILE_PROBLEM[problem]}; it still counts.`;
}

/** What an unverified control is and what to do about it, in place of who asked. */
export function unverifiedText(
	why: ControlUnverifiedReason,
	kind: ControlKind | null,
	over: boolean,
): string {
	if (over) {
		return why === "no_seal"
			? "From before ShipFR sealed these, or from another tool. It is over."
			: "From a file in the project. It is over.";
	}
	const again =
		why === "copied"
			? ""
			: ` If you asked for it elsewhere or before an upgrade, ask again here with ${kind === "retry" ? "Retry" : "Cancel attempt"}.`;
	return `From a file in the project. ShipFR can't tell who asked: ${UNVERIFIED_LABEL[why]}. No agent acts on it.${again}`;
}

/** A control's state on one line: `Blocked: the issue is marked blocked`, else the state's words. */
export function controlStateText(
	control: Pick<ControlView, "state" | "blocked_reason" | "over">,
): string {
	if (control.state === "unverified" && control.over) return "Over";
	const words = CONTROL_STATE_LABEL[control.state];
	if (control.state !== "blocked" || control.blocked_reason === null) return words;
	return `${words}: ${BLOCKED_REASON_LABEL[control.blocked_reason]}`;
}

/** Why an answer doesn't count, in the service's words: it breaks the format, or its writer may not withdraw this. */
export function uncountedText(ack: Pick<ControlAckView, "diagnostics">): string {
	const ignored = ack.diagnostics.find((one) => one.code === "control.ack_ignored");
	return ignored?.message ?? "It doesn't count: it doesn't follow the format.";
}

/** Who made it and from where: `dana in the web`, `claude-1 · claude through MCP`. */
export function controlAuthorText(who: {
	readonly actor: string | null;
	readonly agent: string | null;
	readonly via: string | null;
}): string {
	const actor = who.actor ?? "Someone";
	const name = who.agent === null || who.agent === actor ? actor : `${actor} · ${who.agent}`;
	const via = viaLabel(who.via);
	return via === "" ? name : `${name} ${via}`;
}

/** Whether a control is still open: the service refuses another of its kind until it is answered or done. */
export function isOpenControl(state: ControlState): boolean {
	return (
		state === "pending" || state === "unsupported" || state === "accepted" || state === "blocked"
	);
}

/** Whether a person may withdraw it from the web, or dismiss an unverified one: open, valid and not yet acknowledged. */
export function withdrawable(control: ControlView): boolean {
	return (
		control.valid &&
		control.ack === null &&
		(control.state === "pending" ||
			control.state === "unsupported" ||
			control.state === "blocked" ||
			(control.state === "unverified" && !control.over))
	);
}

/**
 * Whether the page may write an attempt's controls, the same for the Agent work panel and the palette: a project
 * ShipFR writes (registered, readable, not archived) and an issue file that reads.
 */
export function controlsWritable(
	project: Pick<ProjectSummary, "state" | "archived_at"> | undefined,
	issueValid: boolean,
): boolean {
	return project !== undefined && project.state === "ok" && !isArchived(project) && issueValid;
}

/**
 * What a retry waits on in its issue, as ADR 0030's blocked rules judge it: its status's category, whether it is
 * marked blocked, and its live claim, which blocks a retry unless it is the retried attempt's own (its generation).
 */
export interface IssueGate {
	readonly category: WorkflowCategory | null;
	readonly blocked: boolean;
	readonly claim: Pick<ClaimView, "actor" | "generation" | "renewed_at" | "expires_at"> | null;
}

/**
 * Whether the attempt can take a control of a kind from here, and if not, why, in words, and what stands in the way:
 * its runner (none, or one that doesn't list the kind), its end (a cancel of an ended attempt), its issue (a retry
 * that would be blocked at once), an open control of the kind, or a project the page doesn't write.
 */
type ControlAbility =
	| { readonly ok: true }
	| {
			readonly ok: false;
			readonly cause: "runner" | "ended" | "issue" | "open" | "read_only";
			readonly why: string;
	  };

export interface AttemptControls {
	readonly cancel: ControlAbility;
	readonly retry: ControlAbility;
}

/**
 * What the attempt in view can be asked from the web (ADR 0030): a cancel needs a live attempt and a retry any
 * attempt; each needs a runner that lists its kind (without one, nothing would act on it), no open control of its kind,
 * and a project ShipFR writes. A retry also needs an issue it wouldn't be blocked on at once: not done or canceled, not
 * marked blocked, and held by no claim but the retried attempt's own. Without the issue's read (`issue` null), no retry.
 */
export function attemptControls(
	show: Pick<ExecutionShow, "execution" | "controls">,
	writable: boolean,
	issue: IssueGate | null,
): AttemptControls {
	const ability = (kind: ControlKind): ControlAbility => {
		if (!writable) return { ok: false, cause: "read_only", why: "The project is read only here." };
		const { execution } = show;
		if (kind === "cancel" && execution.state !== "running" && execution.state !== "waiting") {
			return { ok: false, cause: "ended", why: "It has ended, so there is nothing to cancel." };
		}
		const runner = execution.runner;
		if (runner === null) {
			return {
				ok: false,
				cause: "runner",
				why: `No runner started it, so nothing would act on a ${kind}.`,
			};
		}
		if (!runner.controls.includes(kind)) {
			return {
				ok: false,
				cause: "runner",
				why: `Its runner, ${runner.name}, can't ${kind}${runner.controls.length === 0 ? "" : `: it acts on ${runner.controls.join(" and ")} only`}.`,
			};
		}
		if (kind === "retry") {
			const waits = retryWaits(issue, execution.generation);
			if (waits !== null) return { ok: false, cause: "issue", why: waits };
		}
		const open = (show.controls ?? []).find(
			(control) => control.kind === kind && isOpenControl(control.state),
		);
		if (open !== undefined) {
			return {
				ok: false,
				cause: "open",
				why: `It already has a ${kind}, ${open.id}: ${controlStateText(open).toLowerCase()}.`,
			};
		}
		return { ok: true };
	};
	return { cancel: ability("cancel"), retry: ability("retry") };
}

/** Why a retry would be blocked at once by its issue (ADR 0030's order), in words; null when nothing stands in the way. */
function retryWaits(issue: IssueGate | null, generation: number | null): string | null {
	if (issue === null) return "The issue isn't read yet.";
	if (issue.category === "done" || issue.category === "canceled") {
		return "The issue is done or canceled, so a retry would wait: reopen it first.";
	}
	if (issue.blocked)
		return "The issue is marked blocked, so a retry would wait until it is unblocked.";
	if (issue.claim !== null && issue.claim.generation !== generation) {
		return `${issue.claim.actor} holds the issue's claim, so a retry would wait until it ends.`;
	}
	return null;
}

/** The lease a control is judged by when its attempt's claim doesn't say (ADR 0030): an hour. */
const DEFAULT_LEASE_MS = 60 * 60_000;

/**
 * When a control of the attempt may next change state with no write and so no event (ADR 0030): a pending one turns
 * `blocked` (`runner_unseen`) a lease after it was made, an accepted one (`stalled`) a lease after its acceptance. The
 * lease is the attempt's own claim's while it holds one, else an hour. A second after the soonest such time still to
 * come, as epoch milliseconds; null when none.
 */
export function nextControlChange(
	show: Pick<ExecutionShow, "execution" | "controls">,
	claim: Pick<ClaimView, "generation" | "renewed_at" | "expires_at"> | null,
	now: number,
): number | null {
	const own = claim !== null && claim.generation === show.execution.generation;
	const length = own ? Date.parse(claim.expires_at) - Date.parse(claim.renewed_at) : Number.NaN;
	const leaseMs = Number.isFinite(length) && length > 0 ? length : DEFAULT_LEASE_MS;
	let soonest: number | null = null;
	for (const control of show.controls ?? []) {
		const from =
			control.state === "pending" && control.runner !== null
				? control.created_at
				: control.state === "accepted"
					? (control.ack?.created_at ?? null)
					: null;
		const at = from === null ? Number.NaN : Date.parse(from) + leaseMs + 1_000;
		if (Number.isNaN(at) || at <= now) continue;
		if (soonest === null || at < soonest) soonest = at;
	}
	return soonest;
}
