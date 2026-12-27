import type {
	CreateIssueInput,
	IssueCreate,
	IssueDetail,
	Outcome,
	ShipfrError,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { endText, type NewIssueInput, newCreation } from "../src/creating.ts";

// One draft makes one issue (SHIP-430.2): the row and the form send it through this.

type Sent = Outcome<IssueCreate>;
const LOST = refusal("service.unavailable", { sent: true });
const UNSENT = refusal("service.unavailable", { sent: false });

function refusal(code: ShipfrError["code"], details: Record<string, unknown> = {}): Sent {
	return { ok: false, error: { code, message: code, details } };
}

const draft = (title: string): NewIssueInput => ({ scope: { cwd: "/", project: "p" }, title });

/** A service that keeps core's promise for a key, and loses or refuses what the test says. */
function service() {
	const made: string[] = [];
	const held = new Map<string, { readonly said: string; readonly issue: IssueDetail }>();
	const sent: CreateIssueInput[] = [];
	/** What each next send meets: its answer lost before or after it landed, or an answer of its own. */
	const next: ("lost-before" | "lost-after" | Sent)[] = [];
	const write = async (input: CreateIssueInput): Promise<Sent> => {
		sent.push(input);
		const meets = next.shift();
		if (meets === "lost-before") return LOST;
		if (typeof meets === "object") return meets;
		const { idempotency_key: key = "", ...rest } = input;
		const said = JSON.stringify(rest);
		const before = held.get(key);
		if (before !== undefined && before.said !== said) return refusal("conflict.idempotency_reused");
		const issue =
			before?.issue ?? ({ id: `ATL-${made.length + 1}`, title: input.title } as IssueDetail);
		if (before === undefined) {
			made.push(input.title);
			held.set(key, { said, issue });
		}
		if (meets === "lost-after") return LOST;
		return { ok: true, value: { issue } as IssueCreate, warnings: [] };
	};
	const saves: string[] = [];
	const creation = newCreation(write, () => ({
		saved: () => saves.push("saved"),
		failed: (message, lost) => saves.push(`${lost ? "lost" : "failed"}: ${message}`),
	}));
	return { made, sent, next, saves, ...creation };
}

const keys = (sent: readonly CreateIssueInput[]): number =>
	new Set(sent.map((each) => each.idempotency_key)).size;

describe("sending a new issue", () => {
	it("creates it, and the next draft is another issue under another key", async () => {
		const s = service();
		expect(await s.send(draft("One"))).toMatchObject({ kind: "created", issue: { id: "ATL-1" } });
		expect(await s.send(draft("One"))).toMatchObject({ kind: "created", issue: { id: "ATL-2" } });
		expect(keys(s.sent)).toBe(2);
		expect(s.saves).toStrictEqual(["saved", "saved"]);
	});

	it("does nothing for a second press while the first is on its way", async () => {
		const s = service();
		const both = await Promise.all([s.send(draft("One")), s.send(draft("One"))]);
		expect(both.map((end) => end?.kind ?? null)).toStrictEqual(["created", null]);
		expect(s.made).toStrictEqual(["One"]);
	});

	it("asks once more at once when the answer is lost, under the same key", async () => {
		const s = service();
		s.next.push("lost-after");
		expect(await s.send(draft("One"))).toMatchObject({ kind: "created", issue: { id: "ATL-1" } });
		expect(keys(s.sent)).toBe(1);
		expect(s.made).toStrictEqual(["One"]);
	});

	it.each(["lost-before", "lost-after"] as const)(
		"makes one issue of the same draft sent again after both answers were %s",
		async (meets) => {
			const s = service();
			s.next.push(meets, meets);
			expect(await s.send(draft("One"))).toStrictEqual({ kind: "unsure", stopped: false });
			expect(await s.send(draft("One"))).toMatchObject({ kind: "created" });
			expect(s.made).toStrictEqual(["One"]);
			expect(s.saves[0]).toMatch(/^lost: /);
		},
	);

	it("creates a changed draft under the same key when the lost one didn't land", async () => {
		const s = service();
		s.next.push("lost-before", "lost-before");
		await s.send(draft("One"));
		expect(await s.send(draft("Two"))).toMatchObject({ kind: "created", issue: { title: "Two" } });
		expect(s.made).toStrictEqual(["Two"]);
		expect(keys(s.sent)).toBe(1);
	});

	it("says which issue the lost one made, and makes the changed one only when asked to", async () => {
		const s = service();
		s.next.push("lost-after", "lost-after");
		await s.send(draft("One"));
		const end = await s.send(draft("Two"));
		expect(end).toMatchObject({ kind: "earlier", issue: { id: "ATL-1", title: "One" } });
		expect(s.made).toStrictEqual(["One"]);
		// Pressed again without choosing: the same answer, and still one issue.
		expect(await s.send(draft("Two"))).toMatchObject({ kind: "earlier", issue: { id: "ATL-1" } });
		s.startOver();
		expect(await s.send(draft("Two"))).toMatchObject({ kind: "created", issue: { id: "ATL-2" } });
		expect(s.made).toStrictEqual(["One", "Two"]);
	});

	it("finds which of several lost versions landed", async () => {
		const s = service();
		s.next.push(
			"lost-before",
			"lost-before",
			"lost-after",
			"lost-after",
			"lost-before",
			"lost-before",
		);
		await s.send(draft("One"));
		await s.send(draft("Two"));
		await s.send(draft("Three"));
		expect(await s.send(draft("Four"))).toMatchObject({ kind: "earlier", issue: { title: "Two" } });
		expect(s.made).toStrictEqual(["Two"]);
	});

	it("keeps the key through a refusal after a lost answer, which can come before the key is looked at", async () => {
		const s = service();
		s.next.push("lost-after", "lost-after");
		await s.send(draft("One"));
		s.next.push(refusal("invalid_input"));
		expect(await s.send(draft("Bad"))).toMatchObject({ kind: "refused" });
		expect(await s.send(draft("One"))).toMatchObject({ kind: "created", issue: { id: "ATL-1" } });
		expect(s.made).toStrictEqual(["One"]);
	});

	it.each([
		["never sent", UNSENT],
		["turned away unread", refusal("service.refused")],
		["held up by a lock", refusal("store.locked")],
	])("stays unsure when the next try was %s", async (_, answer) => {
		const s = service();
		s.next.push("lost-after", "lost-after", answer);
		await s.send(draft("One"));
		expect(await s.send(draft("One"))).toStrictEqual({ kind: "unsure", stopped: false });
		expect(await s.send(draft("One"))).toMatchObject({ kind: "created", issue: { id: "ATL-1" } });
	});

	it("isn't stuck on a key whose write stopped half way: the person can start over", async () => {
		const s = service();
		const pending = refusal("conflict.idempotency_pending");
		s.next.push(pending, pending);
		expect(await s.send(draft("One"))).toStrictEqual({ kind: "unsure", stopped: true });
		expect(await s.send(draft("One"))).toStrictEqual({ kind: "unsure", stopped: true });
		s.startOver();
		expect(await s.send(draft("One"))).toMatchObject({ kind: "created" });
		expect(keys(s.sent)).toBe(2);
	});

	it("says what was refused, with nothing sent before", async () => {
		const s = service();
		s.next.push(UNSENT, refusal("project.archived"));
		const unsent = await s.send(draft("One"));
		expect(unsent).toMatchObject({ kind: "refused", error: { code: "service.unavailable" } });
		expect(endText(unsent as Parameters<typeof endText>[0])).toBe(
			"ShipFR can't be reached, so nothing was sent.",
		);
		expect(await s.send(draft("One"))).toMatchObject({ kind: "refused" });
		expect(s.made).toStrictEqual([]);
	});
});
