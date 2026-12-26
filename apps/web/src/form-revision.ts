import type { ShipfrError } from "@shipfr/contracts";
import { useState } from "react";

/**
 * The revision a form writes under (ADR 0020): `current`, the one the person saw, and `stale`, the one a stale
 * refusal named, until the page shows a newer one.
 */
export interface FormRevisionState {
	readonly current: string | null;
	readonly stale: string | null;
}

/** As the form opens: the revision shown now. */
export const revisionOpened = (shown: string | null): FormRevisionState => ({
	current: shown,
	stale: null,
});

/** Once the page shows `shown`: past a stale refusal, a newer revision is the one the person has now seen. */
export function revisionShown(state: FormRevisionState, shown: string | null): FormRevisionState {
	if (state.stale === null || shown === null || shown === state.stale) return state;
	return { current: shown, stale: null };
}

/**
 * After a write the service refused, with the page showing `shown`: a stale revision moves the form to the newer
 * one the page shows, or waits for it; any other refusal keeps the revision.
 */
export function revisionRefused(
	state: FormRevisionState,
	shown: string | null,
	error: ShipfrError,
): FormRevisionState {
	if (error.code !== "conflict.stale_revision" || state.current === null) return state;
	if (shown !== null && shown !== state.current) return { current: shown, stale: null };
	return { current: state.current, stale: state.current };
}

/** What a choice or an open form is about: a plan's or a request's revision, an attempt, the criteria as read. */
export interface HeldSubject {
	/** The subject as it was when the choice was made; null while nothing is held. */
	readonly held: string | null;
	/** Whether the page shows another subject now than the one held: what was chosen was about something else. */
	readonly moved: boolean;
	/** Holds the subject shown now: a choice is made, or a form opens. */
	readonly hold: () => void;
	/** Lets it go: sent, cancelled or dropped. */
	readonly release: () => void;
}

/**
 * Keeps what a person chose about (SHIP-566): the subject is taken when the choice is made or the form opens, and that
 * one is sent. The page follows its files live, so when `shown` moves on meanwhile the caller drops the choice and says
 * so, rather than sending it about something the person hasn't read. `before` is what a draft kept from earlier on the
 * page was about.
 */
export function useHeldSubject(shown: string | null, before: string | null = null): HeldSubject {
	const [held, setHeld] = useState<string | null>(before);
	return {
		held,
		moved: held !== null && held !== shown,
		hold: () => setHeld(shown),
		release: () => setHeld(null),
	};
}

/** The revision a form writes under, and how it moves on. */
export interface FormRevision {
	/** The revision the person saw: the one shown when the form opened, or the newer one shown after a refusal. */
	readonly current: string | null;
	/** Takes the revision shown now, as the form opens. */
	readonly open: () => void;
	/** After a write the service refused: a stale revision lets the form take the next one the page shows. */
	readonly refused: (error: ShipfrError) => void;
}

/**
 * The revision a form sends (ADR 0020): the one read when it opened, so a change on disk since is refused, never
 * written unseen. Once refused as stale, the page reads the record again and shows the change, and the form takes
 * that revision, keeping what was typed, so the next try can land rather than being refused again and again.
 */
export function useFormRevision(shown: string | null): FormRevision {
	const [state, setState] = useState(() => revisionOpened(shown));
	const now = revisionShown(state, shown);
	if (now !== state) setState(now);
	return {
		current: now.current,
		open: () => setState(revisionOpened(shown)),
		refused: (error) => setState((was) => revisionRefused(was, shown, error)),
	};
}
