import type { Outcome } from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import {
	type AddingTo,
	addItem,
	adding,
	addingKey,
	dropAdding,
	dropFirst,
	sendWaiting,
	typeItem,
} from "../src/criteria-adding.ts";
import { holdUnsaved, lostAt, unsavedNow } from "../src/unsaved.ts";

// SHIP-429: criteria typed one after another, over a service held in memory that writes each key once.

type Answer = Outcome<string | null>;
const LOST = {
	ok: false,
	error: { code: "service.unavailable", message: "No answer.", details: { sent: true } },
} as unknown as Answer;
const UNSENT = {
	ok: false,
	error: { code: "service.unavailable", message: "Not sent.", details: { sent: false } },
} as unknown as Answer;
const refusal = (code: string, message: string): Answer =>
	({ ok: false, error: { code, message } }) as never;

let made = 0;
function open() {
	made += 1;
	const to: AddingTo = {
		projectUid: "p",
		issueUid: `i-${made}`,
		name: `ATL-${made}`,
		section: "acceptance_criteria",
	};
	const key = addingKey(to.section, to.projectUid, to.issueUid);
	const written = new Map<string, string>();
	const keys: string[] = [];
	const next: ((write: () => Answer) => Answer | Promise<Answer>)[] = [];
	const send = {
		write: async (text: string, idempotency: string): Promise<Answer> => {
			keys.push(idempotency);
			const write = (): Answer => {
				if (!written.has(idempotency)) written.set(idempotency, text);
				return { ok: true, value: `AC-${written.size}`, warnings: [] };
			};
			await Promise.resolve();
			return (await next.shift()?.(write)) ?? write();
		},
		begin: () => ({ saved: () => undefined, failed: () => undefined }),
	};
	return {
		to,
		key,
		keys,
		next,
		type: (text: string) => typeItem(to, text),
		add: () => addItem(to, send),
		again: () => sendWaiting(to, send),
		discard: () => dropFirst(to, send),
		now: () => adding(key),
		written: () => [...written.values()],
		held: () => unsavedNow().find((each) => each.key === key)?.text ?? null,
	};
}

afterEach(() => {
	for (const { key } of unsavedNow()) holdUnsaved(key, null);
});

describe("criteria being added (SHIP-429)", () => {
	it("adds two different ones pressed quickly, each under its own key, in order", async () => {
		const at = open();
		at.type("First");
		const first = at.add();
		expect(at.now()).toMatchObject({ text: "", sending: true });
		at.type("Second");
		await Promise.all([first, at.add()]);
		expect(at.written()).toEqual(["First", "Second"]);
		expect(new Set(at.keys).size).toBe(2);
		expect(at.now()).toEqual({
			text: "",
			waiting: [],
			sending: false,
			problem: null,
			added: "AC-2",
		});
		expect(at.held()).toBeNull();
	});

	it("adds one for two quick presses, and says so only later that the field is empty", async () => {
		const at = open();
		at.type("First");
		await Promise.all([at.add(), at.add()]);
		await at.add();
		expect(at.written()).toEqual(["First"]);
		expect(at.now().problem).toBeNull();
		const fresh = open();
		await fresh.add();
		expect(fresh.now().problem?.message).toBe("Write something first.");
	});

	it("adds one when its answer was lost, twice too, and keeps it on the page until then", async () => {
		const at = open();
		at.type("First");
		const lost = (write: () => Answer): Answer => {
			write();
			return LOST;
		};
		at.next.push(lost, lost);
		await at.add();
		expect(at.now()).toMatchObject({ sending: false, waiting: [{ text: "First" }] });
		expect(at.now().problem?.message).toContain("may have been added");
		at.type("Second");
		expect(at.now().problem?.message).toContain("may have been added");
		expect(at.held()).toBe("First\nSecond");
		expect(lostAt("/elsewhere")).toEqual([]);
		await at.add();
		expect(at.written()).toEqual(["First", "Second"]);
		expect(new Set(at.keys).size).toBe(2);
	});

	it("keeps every one while ShipFR is away, and sends them when asked", async () => {
		const at = open();
		at.next.push(() => UNSENT);
		at.type("First");
		await at.add();
		expect(at.now()).toMatchObject({
			waiting: [{ text: "First" }],
			problem: { message: "Not sent." },
		});
		await at.again();
		expect(at.written()).toEqual(["First"]);
	});

	it("puts a refused one back in the field with why, beside what was typed since, and goes on", async () => {
		const at = open();
		at.type("~~no~~");
		at.next.push(() => refusal("invalid_input", "It would read as removed."));
		const first = at.add();
		at.type("Second");
		const second = at.add();
		at.type("Thi");
		await Promise.all([first, second]);
		expect(at.written()).toEqual(["Second"]);
		expect(at.now()).toMatchObject({
			text: "~~no~~ Thi",
			waiting: [],
			problem: { message: "It would read as removed." },
		});
	});

	it("discards only the one its words are about: those behind it go on, and the typed line stays", async () => {
		const at = open();
		const pending = (): Answer => refusal("conflict.idempotency_pending", "Not finished.");
		at.next.push(pending);
		at.type("First");
		const first = at.add();
		at.type("Second");
		const second = at.add();
		at.type("Third");
		await Promise.all([first, second, at.add()]);
		at.type("Fou");
		at.next.push(pending);
		await at.again();
		expect(at.now()).toMatchObject({
			text: "Fou",
			waiting: [{ text: "First" }, { text: "Second" }, { text: "Third" }],
			sending: false,
		});
		const behind = at
			.now()
			.waiting.slice(1)
			.map(({ key }) => key);
		const sent = at.keys.length;
		await at.discard();
		expect(at.written()).toEqual(["Second", "Third"]);
		expect(at.keys.slice(sent)).toEqual(behind);
		expect(at.now()).toMatchObject({ text: "Fou", waiting: [], problem: null, sending: false });
		expect(at.held()).toBe("Fou");
	});

	it("keeps what waits when the send itself throws, and drops it when the issue is gone", async () => {
		const at = open();
		at.type("First");
		at.next.push(() => {
			throw new Error("Broken.");
		});
		await at.add();
		expect(at.now()).toMatchObject({ sending: false, waiting: [{ text: "First" }] });
		dropAdding(at.to);
		expect(at.held()).toBeNull();
		expect(at.now().waiting).toEqual([]);
	});
});
