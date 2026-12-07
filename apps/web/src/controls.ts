import type {
	ControlBlockedReason,
	ControlKind,
	ControlState,
	ControlView,
	ExecutionShow,
} from "@shipfr/contracts";
import { viaLabel } from "./inbox.ts";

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

/** A control's state on one line: `Blocked: the issue is marked blocked`, else the state's words. */
export function controlStateText(control: Pick<ControlView, "state" | "blocked_reason">): string {
	const words = CONTROL_STATE_LABEL[control.state];
	if (control.state !== "blocked" || control.blocked_reason === null) return words;
	return `${words}: ${BLOCKED_REASON_LABEL[control.blocked_reason]}`;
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

/** Whether a person may withdraw it from the web: open, valid and not yet acknowledged. */
export function withdrawable(control: ControlView): boolean {
	return (
		control.valid &&
		control.ack === null &&
		(control.state === "pending" || control.state === "unsupported" || control.state === "blocked")
	);
}

/**
 * Whether the attempt can take a control of a kind from here, and if not, why, in words, and what stands in the way:
 * its runner (none, or one that doesn't list the kind), its end (a cancel of an ended attempt), an open control of the
 * kind, or a project the page doesn't write.
 */
type ControlAbility =
	| { readonly ok: true }
	| {
			readonly ok: false;
			readonly cause: "runner" | "ended" | "open" | "read_only";
			readonly why: string;
	  };

export interface AttemptControls {
	readonly cancel: ControlAbility;
	readonly retry: ControlAbility;
}

/**
 * What the attempt in view can be asked from the web (ADR 0030): a cancel needs a live attempt and a retry any
 * attempt; each needs a runner that lists its kind (without one, nothing would act on it), no open control of its kind,
 * and a project ShipFR writes.
 */
export function attemptControls(
	show: Pick<ExecutionShow, "execution" | "controls">,
	writable: boolean,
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
