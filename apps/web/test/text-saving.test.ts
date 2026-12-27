import type { Outcome, ShipfrError } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { type Draft, draftStep, openDraft, type TextVersion } from "../src/text-draft.ts";
import { type TextFile, textSaver } from "../src/text-saving.ts";

// The one way a text is saved (SHIP-427), for a document and for a description: over a file held in memory.

const LOST = { code: "service.unavailable", message: "No answer.", details: { sent: true } };

/** A file with its text in it, a draft open on it, and every send recorded. */
function open(source = "One.") {
	let file: TextVersion | null = { source, revision: "r1" };
	let revisions = 1;
	const sends: { text: string; revision: string; key: string }[] = [];
	const status: string[] = [];
	let draft: Draft = openDraft(file);
	/** Set to answer the next sends in some other way: an error, or after a wait. */
	const next: ((write: () => Outcome<TextVersion>) => Promise<Outcome<TextVersion>>)[] = [];
	const failure = (error: Partial<ShipfrError>): Outcome<TextVersion> =>
		({ ok: false, error }) as Outcome<TextVersion>;
	const put = (text: string): TextVersion => {
		revisions += 1;
		file = { source: text, revision: `r${revisions}` };
		return file;
	};
	const keys = new Map<string, TextVersion>();
	const to: TextFile = {
		what: "ATL-1's description",
		record: "ATL-1",
		begin: () => ({
			saved: () => status.push("saved"),
			failed: (message, lost = false) => status.push(`${lost ? "lost" : "failed"}: ${message}`),
		}),
		async send(base, text, key) {
			sends.push({ text, revision: base.revision, key });
			const write = (): Outcome<TextVersion> => {
				const before = keys.get(key);
				if (before !== undefined) return { ok: true, value: before, warnings: [] };
				if (file === null) return failure({ code: "not_found.issue", message: "Gone." });
				if (file.revision !== base.revision)
					return failure({ code: "conflict.stale_revision", message: "Stale." });
				const value = put(text);
				keys.set(key, value);
				return { ok: true, value, warnings: [] };
			};
			return (await next.shift()?.(write)) ?? write();
		},
		read: async () => file ?? "gone",
		refusal: ({ code }) =>
			code === "not_found.issue" ? "gone" : code === "project.archived" ? "read_only" : null,
	};
	const step = (change: (draft: Draft) => Draft): Draft => {
		draft = change(draft);
		return draft;
	};
	const save = textSaver({ now: () => draft, step }, () => to);
	return {
		save,
		sends,
		status,
		next,
		failure,
		put,
		remove: () => {
			file = null;
		},
		type: (text: string) => step((each) => draftStep.edit(each, text)),
		draft: () => draft,
		file: () => file,
	};
}

describe("saving a text", () => {
	it("sends the text at the revision it was read at, and nothing when nothing changed", async () => {
		const t = open();
		expect(await t.save()).toBe(false);
		t.type("Two.");
		expect(await t.save()).toBe(true);
		expect(t.sends).toMatchObject([{ text: "Two.", revision: "r1" }]);
		expect(t.draft()).toMatchObject({ base: { source: "Two.", revision: "r2" } });
		expect(t.status).toStrictEqual(["saved"]);
	});

	it("sends again, with a new key, over a file that changed anywhere but in the text", async () => {
		const t = open();
		t.type("Two.");
		t.put("One.");
		t.next.push(async (write) => {
			const answer = write();
			// And once more, before the second send.
			t.put("One.");
			return answer;
		});
		expect(await t.save()).toBe(true);
		expect(t.file()?.source).toBe("Two.");
		expect(new Set(t.sends.map((sent) => sent.key)).size).toBe(t.sends.length);
	});

	it("shows theirs when the text itself changed, and writes nothing", async () => {
		const t = open();
		t.type("Two.");
		t.put("Theirs.");
		expect(await t.save()).toBe(false);
		expect(t.draft()).toMatchObject({
			text: "Two.",
			theirs: { source: "Theirs." },
			phase: { kind: "conflict" },
		});
		expect(t.file()?.source).toBe("Theirs.");
		expect(t.status).toStrictEqual([
			"failed: ATL-1's description changed since you opened it, so it wasn't saved.",
		]);
	});

	it("sends a lost answer's save once more with the same key, so it lands once", async () => {
		const t = open();
		t.type("Two.");
		t.next.push(async (write) => {
			write();
			return t.failure(LOST as Partial<ShipfrError>);
		});
		expect(await t.save()).toBe(true);
		expect(t.sends[0]?.key).toBe(t.sends[1]?.key);
		expect(t.file()).toStrictEqual({ source: "Two.", revision: "r2" });
	});

	it("says so when no answer comes, and reads whether it landed", async () => {
		const lost = async (): Promise<Outcome<TextVersion>> =>
			({ ok: false, error: LOST }) as unknown as Outcome<TextVersion>;
		const not = open();
		not.type("Two.");
		not.next.push(lost, lost);
		expect(await not.save()).toBe(false);
		expect(not.draft()).toMatchObject({ text: "Two.", phase: { kind: "failed", lost: true } });
		const did = open();
		did.type("Two.");
		did.next.push(lost, async () => {
			did.put("Two.");
			return lost();
		});
		expect(await did.save()).toBe(true);
	});

	it("keeps the text of a file that is gone, or that can't be written any more", async () => {
		const gone = open();
		gone.type("Two.");
		gone.remove();
		expect(await gone.save()).toBe(false);
		expect(gone.draft()).toMatchObject({ text: "Two.", phase: { kind: "gone" } });
		expect(gone.status).toStrictEqual(["failed: ATL-1 was removed or moved, so it wasn't saved."]);
		const archived = open();
		archived.type("Two.");
		archived.next.push(async () =>
			archived.failure({ code: "project.archived", message: "Archived." }),
		);
		expect(await archived.save()).toBe(false);
		expect(archived.draft()).toMatchObject({
			text: "Two.",
			phase: { kind: "read_only", message: "Archived." },
		});
		// Nothing more is sent from there.
		expect(await archived.save()).toBe(false);
		expect(archived.sends).toHaveLength(1);
	});

	it("saves the text a save was asked for while one was under way, once that one lands (SHIP-705)", async () => {
		const t = open();
		let answer = (): void => undefined;
		t.next.push(async (write) => {
			await new Promise<void>((resolve) => {
				answer = resolve;
			});
			return write();
		});
		t.type("Two.");
		const first = t.save();
		t.type("Three.");
		const second = t.save();
		t.type("Three. Not yet");
		answer();
		expect(await Promise.all([first, second])).toStrictEqual([true, true]);
		expect(t.sends.map(({ text, revision }) => [text, revision])).toStrictEqual([
			["Two.", "r1"],
			["Three.", "r2"],
		]);
		expect(t.file()?.source).toBe("Three.");
		// What was typed after the second press isn't saved, and stays unsaved.
		expect(t.draft()).toMatchObject({ text: "Three. Not yet", base: { source: "Three." } });
	});

	it("saves the text back to what it was when that was asked for while a save was under way", async () => {
		const t = open();
		t.type("Two.");
		const first = t.save();
		t.type("One.");
		expect(await Promise.all([first, t.save()])).toStrictEqual([true, true]);
		expect(t.file()?.source).toBe("One.");
	});

	it("sends nothing more when the save under way fails or meets a change, and keeps the text", async () => {
		const failed = open();
		failed.next.push(async () => failed.failure({ code: "internal", message: "No space left." }));
		failed.type("Two.");
		const one = failed.save();
		failed.type("Three.");
		expect(await Promise.all([one, failed.save()])).toStrictEqual([false, false]);
		expect(failed.sends).toHaveLength(1);
		expect(failed.draft()).toMatchObject({
			text: "Three.",
			phase: { kind: "failed", message: "No space left." },
		});
		// The next press sends what is there.
		expect(await failed.save()).toBe(true);
		expect(failed.file()?.source).toBe("Three.");

		const changed = open();
		changed.type("Two.");
		changed.put("Theirs.");
		const two = changed.save();
		changed.type("Three.");
		expect(await Promise.all([two, changed.save()])).toStrictEqual([false, false]);
		expect(changed.draft()).toMatchObject({ text: "Three.", phase: { kind: "conflict" } });
		expect(changed.file()?.source).toBe("Theirs.");
	});
});
