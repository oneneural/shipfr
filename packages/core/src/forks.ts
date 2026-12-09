import type { ForkedFrom, ProjectDetail } from "@shipfr/contracts";
import { timestamp, uid as uidCheck, type ValueCheck } from "./values.ts";

/**
 * ADR 0034's forks: a descriptor's `forked_from`, and the one rule every reader of a record's `project_uid` follows.
 */

/**
 * A project as its records are checked against it: its UID, and the UIDs it was forked from (ADR 0034). `descriptor`
 * is there so only a project read from its descriptor passes: a registry entry or a bare UID can't drop the forks.
 */
export type ProjectOwner = Pick<ProjectDetail, "uid" | "forked_from" | "descriptor">;

/**
 * Whether a record whose `project_uid` is `recorded` belongs to `owner`: it is the project's UID, or one it was forked
 * from (a carried record, ADR 0034). Any other UID is `validation.project_mismatch`.
 */
export function ownsProjectUid(owner: ProjectOwner, recorded: string): boolean {
	return recorded === owner.uid || (owner.forked_from ?? []).some((from) => from.uid === recorded);
}

/** The UIDs a project's records may carry: its own, then each it was forked from, newest first. */
export function ownedUids(owner: ProjectOwner): readonly string[] {
	return [owner.uid, ...(owner.forked_from ?? []).map((from) => from.uid)];
}

/** How `validation.project_mismatch` names what the project's records may carry. */
export function ownedText(owner: ProjectOwner): string {
	const forks = owner.forked_from ?? [];
	return forks.length === 0
		? owner.uid
		: `${owner.uid} (or ${forks.map((from) => from.uid).join(", ")}, which it was forked from)`;
}

const EXPECTED =
	'a list of mappings, newest first, each with the uid this project was forked from and when (`at`), such as [{ uid: "…", at: "2026-12-09T10:00:00Z" }]';

/**
 * The descriptor's `forked_from` rule (ADR 0034): a list of `{ uid, at }`, each a valid UID and time. An empty list
 * is the same as none (ADR 0001).
 */
export const forkedFromCheck: ValueCheck = (value) => {
	if (!Array.isArray(value)) {
		return { code: "validation.wrong_type", expected: EXPECTED };
	}
	for (const item of value) {
		if (typeof item !== "object" || item === null || Array.isArray(item)) {
			return { code: "validation.wrong_type", expected: EXPECTED };
		}
		// Other keys in an item are kept as written, as anywhere in a file (ADR 0001); only `uid` and `at` are read.
		const { uid, at } = item as Record<string, unknown>;
		if (uidCheck(uid) !== null || timestamp(at) !== null) {
			return { code: "validation.bad_value", expected: EXPECTED };
		}
	}
	return null;
};

/** The descriptor's `forked_from` when it follows its rule; empty otherwise, or when absent. */
export function readForkedFrom(value: unknown, own: unknown): readonly ForkedFrom[] {
	if (value === undefined || forkedFromCheck(value) !== null) return [];
	const items = (value as { uid: string; at: string }[]).map(({ uid, at }) => ({ uid, at }));
	return items.some((item) => item.uid === own) ? [] : items;
}
