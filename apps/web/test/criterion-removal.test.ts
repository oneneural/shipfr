import type { IssueShow, Outcome } from "@shipfr/contracts";
import { expect, it } from "vitest";
import { removeCriterion } from "../src/criterion-removal.ts";

// SHIP-429: a criterion is removed as the person saw it, over a file held in memory.

const LOST = {
	ok: false,
	error: { code: "service.unavailable", message: "No answer.", details: { sent: true } },
} as unknown as Outcome<unknown>;

const show = (revision: string, text = "Opens", removed = false): IssueShow =>
	({
		issue: {
			revision,
			criteria: { acceptance_criteria: { items: [{ id: "AC-1", text, removed }] } },
		},
	}) as never;

function file(shown: IssueShow) {
	let disk = shown;
	const sent: [string, string][] = [];
	const next: (() => Outcome<unknown> | null)[] = [];
	const land = (): Outcome<unknown> => {
		disk = show("r9", "Opens", true);
		return { ok: true, value: {}, warnings: [] };
	};
	return {
		sent,
		next,
		land,
		change: (to: IssueShow) => {
			disk = to;
		},
		remove: () =>
			removeCriterion(
				{
					shown: () => shown,
					read: async () => disk,
					send: async (revision, key) => {
						sent.push([revision, key]);
						const other = next.shift()?.();
						if (other != null) return other;
						if (revision !== disk.issue.revision) {
							return { ok: false, error: { code: "conflict.stale_revision", message: "Stale." } };
						}
						return land();
					},
				},
				"acceptance_criteria",
				"AC-1",
				"Opens",
			),
	};
}

it("sends the revision it saw, and again at the new one when only something else changed", async () => {
	const at = file(show("r1"));
	at.change(show("r2"));
	expect(await at.remove()).toBeNull();
	expect(at.sent.map(([revision]) => revision)).toEqual(["r1", "r2"]);
	expect(new Set(at.sent.map(([, key]) => key)).size).toBe(2);
});

it("removes nothing when that ID has other words now", async () => {
	const at = file(show("r1"));
	at.change(show("r2", "Closes"));
	expect(await at.remove()).toContain("AC-1 changed since you read it");
	expect(at.sent).toHaveLength(1);
});

it("is done when somebody else removed it meanwhile", async () => {
	const at = file(show("r1"));
	at.change(show("r2", "Opens", true));
	expect(await at.remove()).toBeNull();
});

it("sends a lost one again under the same key, and reads the file before it says anything of a second", async () => {
	const at = file(show("r1"));
	at.next.push(() => LOST);
	expect(await at.remove()).toBeNull();
	expect(at.sent[0]?.[1]).toBe(at.sent[1]?.[1]);
	const twice = file(show("r1"));
	twice.next.push(
		() => LOST,
		() => {
			twice.land();
			return LOST;
		},
	);
	expect(await twice.remove()).toBeNull();
	const never = file(show("r1"));
	never.next.push(
		() => LOST,
		() => LOST,
	);
	expect(await never.remove()).toContain("may have been removed");
});
