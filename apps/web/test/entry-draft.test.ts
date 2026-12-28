import type { CommentAdd, Outcome } from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { entryDraft, entryKey, holdEntry, sendEntry, typeEntry } from "../src/entry-draft.ts";
import { holdUnsaved, lostAt, unsavedNow } from "../src/unsaved.ts";

// SHIP-428: a comment being written, over a service held in memory: what is typed is kept until it landed, and one
// comment is written once, whatever happened to the answers.

const LOST = {
	ok: false,
	error: { code: "service.unavailable", message: "No answer.", details: { sent: true } },
} as unknown as Outcome<CommentAdd>;
const refusal = (code: string, message = "No.", hint?: string): Outcome<CommentAdd> =>
	({ ok: false, error: { code, message, ...(hint === undefined ? {} : { hint }) } }) as never;
/** What a service on a busy machine answers before it has read the call (SHIP-564). */
const UNCHECKED = {
	ok: false,
	error: {
		code: "service.refused",
		message:
			"ShipFR couldn't check who is calling, so it refused the call. Nothing was read or changed.",
		hint: "Try again: on a busy machine the check can run out of time.",
		details: { reason: "owner_unchecked" },
	},
} as const satisfies Outcome<CommentAdd>;

let made = 0;
/** One issue with a field open on it, and a service that writes each key once. */
function open(kind: "comment" | "note" = "comment") {
	made += 1;
	const issue = { kind, projectUid: "p", issueUid: `i-${made}`, name: `ATL-${made}` };
	const key = entryKey(kind, issue.projectUid, issue.issueUid);
	const written = new Map<string, string>();
	const calls: { body: string; key: string }[] = [];
	const landed: string[] = [];
	const status: string[] = [];
	/** Answers the next calls in some other way; each may write first. */
	const next: ((write: () => Outcome<CommentAdd>) => unknown)[] = [];
	const send = () =>
		sendEntry(issue, {
			write: async (body, idempotency) => {
				calls.push({ body, key: idempotency });
				const write = (): Outcome<CommentAdd> => {
					if (!written.has(idempotency)) written.set(idempotency, body);
					return { ok: true, value: { comment: { body } }, warnings: [] } as never;
				};
				return ((await next.shift()?.(write)) ?? write()) as Outcome<CommentAdd>;
			},
			landed: (value) => landed.push(value.comment.body ?? ""),
			begin: () => ({
				saved: () => status.push("saved"),
				failed: (message, lost = false) => status.push(`${lost ? "lost" : "failed"}: ${message}`),
			}),
		});
	return {
		issue,
		key,
		calls,
		landed,
		status,
		next,
		send,
		written: () => [...written.values()],
		type: (text: string) => typeEntry(issue, text),
		draft: () => entryDraft(key),
		held: () => unsavedNow().find((each) => each.key === key)?.text ?? null,
	};
}

afterEach(() => {
	for (const { key } of unsavedNow()) holdUnsaved(key, null);
});

describe("a comment being written (SHIP-428)", () => {
	it("is kept per issue while the page is open, asked about only when the page closes", () => {
		const one = open();
		const two = open();
		one.type("For one.");
		two.type("For two.");
		expect([one.draft().text, two.draft().text]).toStrictEqual(["For one.", "For two."]);
		expect([one.held(), two.held()]).toStrictEqual(["For one.", "For two."]);
		// Going anywhere in the app drops neither, so nothing asks.
		expect(lostAt("/my-work")).toStrictEqual([]);
		one.type("");
		expect(one.held()).toBeNull();
		expect(two.held()).toBe("For two.");
	});

	it.each(["comment", "note"] as const)(
		"a %s whose issue is gone is still asked about when its send is refused after that",
		async (kind) => {
			const on = open(kind);
			on.type("On nothing.");
			let refuse = (_: unknown): void => undefined;
			on.next.push(() => new Promise((resolve) => (refuse = resolve)));
			const sending = on.send();
			holdEntry(on.issue, "On nothing.", true);
			refuse(refusal("not_found.issue"));
			await sending;
			expect(on.draft()).toMatchObject({ text: "On nothing.", sending: false });
			expect(lostAt("/my-work").map(({ text }) => text)).toStrictEqual(["On nothing."]);
			on.type("On nothing at all.");
			expect(lostAt("/my-work").map(({ text }) => text)).toStrictEqual(["On nothing at all."]);
			// The issue is back: the text stays wherever the person goes.
			holdEntry(on.issue, "On nothing at all.", false);
			expect(lostAt("/my-work")).toStrictEqual([]);
		},
	);

	it("is written once, put in the thread, and leaves the field empty", async () => {
		const c = open();
		c.type("Works on my phone.");
		await c.send();
		expect(c.written()).toStrictEqual(["Works on my phone."]);
		expect(c.landed).toStrictEqual(["Works on my phone."]);
		expect(c.draft()).toMatchObject({ text: "", sending: false, problem: null, sent: 1 });
		expect(c.held()).toBeNull();
		expect(c.status).toStrictEqual(["saved"]);
	});

	it("is sent once by two quick presses, during the send or just after it landed", async () => {
		const c = open();
		c.type("Once.");
		const first = c.send();
		const second = c.send();
		await Promise.all([first, second]);
		// A press that came late finds an empty field, and doesn't complain about it.
		await c.send();
		expect(c.calls).toHaveLength(1);
		expect(c.draft().problem).toBeNull();
	});

	it("is sent again under the same key when its answer was lost, so it lands once", async () => {
		const c = open();
		c.type("Lost once.");
		c.next.push((write) => {
			write();
			return LOST;
		});
		await c.send();
		expect(c.calls).toHaveLength(2);
		expect(c.calls[0]?.key).toBe(c.calls[1]?.key);
		expect(c.written()).toStrictEqual(["Lost once."]);
		expect(c.landed).toStrictEqual(["Lost once."]);
		expect(c.draft().text).toBe("");
	});

	it("says it may be there when the second answer was lost too, and keeps the text", async () => {
		const c = open();
		c.type("Lost twice.");
		c.next.push(
			(write) => {
				write();
				return LOST;
			},
			() => LOST,
		);
		await c.send();
		expect(c.calls).toHaveLength(2);
		expect(c.draft()).toMatchObject({ text: "Lost twice.", sending: false });
		expect(c.draft().problem?.message).toContain("may have been added");
		expect(c.held()).toBe("Lost twice.");
		expect(c.status[0]).toMatch(/^lost: /);
		// The same text again goes under the key it had, so it is still one comment.
		await c.send();
		expect(new Set(c.calls.map((call) => call.key)).size).toBe(1);
		expect(c.written()).toStrictEqual(["Lost twice."]);
		expect(c.draft().text).toBe("");
		// The same words written later, on purpose, are another comment.
		c.type("Lost twice.");
		await c.send();
		expect(c.written()).toStrictEqual(["Lost twice.", "Lost twice."]);
	});

	it("goes under a new key each time it is sent on purpose: +1 twice is two comments", async () => {
		const c = open();
		c.type("+1");
		await c.send();
		c.type("+1");
		await c.send();
		expect(c.written()).toStrictEqual(["+1", "+1"]);
		expect(new Set(c.calls.map((call) => call.key)).size).toBe(2);
		// A refusal is an answer: nothing was written under that key.
		c.next.push(() => refusal("project.archived"));
		c.type("+1");
		await c.send();
		await c.send();
		expect(new Set(c.calls.map((call) => call.key)).size).toBe(4);
		expect(c.written()).toHaveLength(3);
	});

	it("keeps a lost one's key only for the text still in the field: emptied and written again, it is new", async () => {
		const c = open();
		const lose = (write: () => Outcome<CommentAdd>): Outcome<CommentAdd> => {
			write();
			return LOST;
		};
		c.next.push(lose, lose);
		c.type("+1");
		await c.send();
		// Changed and changed back, it is still the one that was lost.
		c.type("+1!");
		c.type("+1");
		await c.send();
		expect(c.written()).toStrictEqual(["+1"]);
		c.next.push(lose, lose);
		c.type("+1");
		await c.send();
		// The person saw it in the thread, emptied the field, and says it once more.
		c.type("");
		c.type("+1");
		await c.send();
		expect(c.written()).toStrictEqual(["+1", "+1", "+1"]);
	});

	it("still says a lost one may be there when the next try never left the page", async () => {
		const c = open();
		c.type("Lost, then offline.");
		c.next.push(
			() => LOST,
			() => LOST,
			() =>
				({
					ok: false,
					error: { code: "service.unavailable", message: "Unsent.", details: { sent: false } },
				}) as never,
		);
		await c.send();
		await c.send();
		expect(c.draft().problem?.message).toContain("may have been added");
		await c.send();
		expect(new Set(c.calls.map((call) => call.key)).size).toBe(1);
		expect(c.draft().text).toBe("");
	});

	it("puts in the thread what the service answered, never the text of the field", async () => {
		const c = open();
		c.type("\n\nAs typed.\n\n");
		c.next.push(() => ({ ok: true, value: { comment: { body: "As written." } } }));
		await c.send();
		expect(c.landed).toStrictEqual(["As written."]);
	});

	it("keeps the text of a refused one with why, until it is typed in again", async () => {
		const c = open();
		c.type("Refused.");
		c.next.push(() => refusal("project.archived", "The project is archived.", "Unarchive it."));
		await c.send();
		expect(c.draft()).toMatchObject({
			text: "Refused.",
			sending: false,
			problem: { message: "The project is archived.", hint: "Unarchive it." },
		});
		expect(c.status).toStrictEqual(["failed: The project is archived."]);
		c.type("Refused!");
		expect(c.draft().problem).toBeNull();
	});

	it("keeps the text when the service couldn't check who calls, says so in its words, and sends it again", async () => {
		const c = open();
		c.type("Works.");
		c.next.push(() => UNCHECKED);
		await c.send();
		expect(c.draft()).toMatchObject({
			text: "Works.",
			sending: false,
			problem: { message: UNCHECKED.error.message, hint: UNCHECKED.error.hint },
		});
		expect(c.held()).toBe("Works.");
		expect(c.status).toStrictEqual([`failed: ${UNCHECKED.error.message}`]);
		await c.send();
		expect(c.written()).toStrictEqual(["Works."]);
		expect(c.draft()).toMatchObject({ text: "", problem: null });
	});

	it("still says a lost one may be there when the next try was turned away unread, and adds it once", async () => {
		const c = open();
		c.type("Works.");
		// It landed, its answer was lost, and the try after it was refused before anything was read.
		c.next.push(
			(write) => {
				write();
				return LOST;
			},
			() => UNCHECKED,
		);
		await c.send();
		expect(c.draft().text).toBe("Works.");
		expect(c.draft().problem?.message).toContain("may have been added");
		// And so when a person's own try is refused the same way.
		c.next.push(() => UNCHECKED);
		await c.send();
		expect(c.draft().problem?.message).toContain("may have been added");
		await c.send();
		expect(new Set(c.calls.map(({ key }) => key)).size).toBe(1);
		expect(c.written()).toStrictEqual(["Works."]);
		expect(c.draft().text).toBe("");
	});

	it("keeps the text when the send itself throws", async () => {
		const c = open();
		c.type("Thrown.");
		c.next.push(() => {
			throw new Error("Broken.");
		});
		await c.send();
		expect(c.draft()).toMatchObject({ text: "Thrown.", sending: false });
		expect(c.draft().problem?.message).toContain("Broken.");
	});

	it("says a removed issue is gone, and an empty comment is empty, without sending the empty one", async () => {
		const c = open();
		c.type("Too late.");
		c.next.push(() => refusal("not_found.issue", "No issue i-1."));
		await c.send();
		expect(c.draft().text).toBe("Too late.");
		expect(c.draft().problem?.message).toBe(
			`${c.issue.name} isn't in this project any more, so nothing was sent.`,
		);
		const e = open();
		e.type(" \n ");
		await e.send();
		expect(e.calls).toHaveLength(0);
		expect(e.draft()).toMatchObject({
			text: " \n ",
			problem: { message: "Write something first." },
		});
	});

	it("keeps what was typed while it was sent", async () => {
		const added = open();
		added.type("First.");
		added.next.push((write) => {
			added.type("First.\n\nSecond.");
			return write();
		});
		await added.send();
		expect(added.written()).toStrictEqual(["First."]);
		expect(added.draft().text).toBe("Second.");
		expect(added.held()).toBe("Second.");
		// A change inside the text sent can't be told apart from it, so all of it stays.
		const changed = open();
		changed.type("One two.");
		changed.next.push((write) => {
			changed.type("One, two.");
			return write();
		});
		await changed.send();
		expect(changed.draft().text).toBe("One, two.");
	});

	it("is a note the same way, beside a comment on the same issue (SHIP-429)", async () => {
		const at = open("note");
		at.type("Checked on a phone.");
		at.next.push(
			(write) => {
				write();
				return LOST;
			},
			() => LOST,
		);
		await at.send();
		expect(at.draft().problem?.message).toContain("the note may have been added");
		expect(unsavedNow().find((each) => each.key === at.key)?.what).toBe(`Note on ${at.issue.name}`);
		expect(entryDraft(entryKey("comment", "p", at.issue.issueUid)).text).toBe("");
		await at.send();
		await at.send();
		expect(at.written()).toEqual(["Checked on a phone."]);
		expect(at.draft()).toMatchObject({ text: "", sent: 1, justSent: true });
	});
});
