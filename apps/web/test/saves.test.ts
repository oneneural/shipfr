import { describe, expect, it } from "vitest";
import { unreachableText } from "../src/edits.ts";
import {
	NO_SAVES,
	SAVED_MS,
	type SaveConflict,
	type Saves,
	saveAnnouncement,
	saveLabel,
	saveShown,
	step,
} from "../src/saves.ts";

const conflict = (key: string, field: SaveConflict["field"] = null): SaveConflict => ({
	key,
	projectUid: "p1",
	issue: "ATL-1",
	message: "ATL-1 was moved since this page showed it.",
	field,
});

describe("the save store's steps", () => {
	it("counts writes until each is answered, and starting one clears the last failure", () => {
		let state = step.begin(NO_SAVES);
		state = step.begin(state);
		expect(state.pending).toBe(2);
		state = step.saved(state, 100);
		expect([state.pending, state.savedAt]).toStrictEqual([1, 100]);
		state = step.failed(state, { message: "Refused.", lost: false });
		expect([state.pending, state.savedAt, state.failure?.message]).toStrictEqual([
			0,
			null,
			"Refused.",
		]);
		state = step.begin(state);
		expect(state.failure).toBeNull();
		state = step.settled(state);
		expect(state.pending).toBe(0);
		// Never below zero, whatever ends twice.
		expect(step.settled(state).pending).toBe(0);
	});

	it("keeps one conflict per key, the newest, and drops it when resolved", () => {
		let state = step.begin(step.begin(NO_SAVES));
		state = step.conflict(state, conflict("p1:ATL-1"));
		state = step.conflict(state, { ...conflict("p1:ATL-1"), message: "Newer." });
		expect(state.conflicts.map((each) => each.message)).toStrictEqual(["Newer."]);
		expect(state.pending).toBe(0);
		expect(step.resolve(state, "p1:ATL-2")).toBe(state);
		expect(step.resolve(state, "p1:ATL-1").conflicts).toStrictEqual([]);
	});

	it("counts a lost write as saved once the file has it, and only that one", () => {
		const lost = step.failed(step.begin(NO_SAVES), { message: "ATL-1: no answer.", lost: true });
		expect(step.foundSaved(lost, "ATL-1: no answer.", 7)).toStrictEqual({
			...lost,
			failure: null,
			savedAt: 7,
		});
		expect(step.foundSaved(lost, "ATL-2: no answer.", 7)).toBe(lost);
		const refused = step.failed(step.begin(NO_SAVES), { message: "No.", lost: false });
		expect(step.foundSaved(refused, "No.", 7)).toBe(refused);
	});

	it("dismisses the failure only", () => {
		const state = step.failed(step.begin(NO_SAVES), { message: "No.", lost: true });
		expect(step.dismissFailure(state)).toStrictEqual({ ...state, failure: null });
		expect(step.dismissFailure(NO_SAVES)).toBe(NO_SAVES);
	});
});

describe("saveShown", () => {
	const saves = (over: Partial<Saves>): Saves => ({ ...NO_SAVES, ...over });

	it("is saving while a write is on its way, and waiting with the count while the page isn't connected", () => {
		expect(saveShown(saves({ pending: 1 }), "live", 0)).toStrictEqual({ kind: "saving" });
		expect(saveShown(saves({ pending: 2 }), "reconnecting", 0)).toStrictEqual({
			kind: "waiting",
			count: 2,
		});
		expect(saveShown(saves({ pending: 1 }), "connecting", 0).kind).toBe("waiting");
	});

	it("shows saved for a moment after the answer, then rests as all saved", () => {
		expect(saveShown(saves({ savedAt: 1000 }), "live", 1000 + SAVED_MS - 1)).toStrictEqual({
			kind: "saved",
		});
		expect(saveShown(saves({ savedAt: 1000 }), "live", 1000 + SAVED_MS)).toStrictEqual({
			kind: "idle",
		});
		expect(saveShown(NO_SAVES, "live", 0)).toStrictEqual({ kind: "idle" });
		// Never "All saved" over a text that isn't (SHIP-428); a write's own state still comes first.
		expect(saveShown(saves({ savedAt: 1000 }), "live", 1000 + SAVED_MS, true).kind).toBe("unsaved");
		expect(saveLabel({ kind: "unsaved" })).toBe("Unsaved text");
		expect(saveShown(saves({ pending: 1 }), "live", 0, true).kind).toBe("saving");
	});

	it("shows a failure, or a lost answer, until the next write starts", () => {
		const failed = saves({ failure: { message: "Refused.", lost: false } });
		expect(saveShown(failed, "live", 0)).toStrictEqual({ kind: "failed", message: "Refused." });
		expect(
			saveShown(saves({ failure: { message: "No answer.", lost: true } }), "live", 0).kind,
		).toBe("lost");
		expect(saveShown({ ...failed, pending: 1 }, "live", 0).kind).toBe("saving");
	});
});

describe("saveLabel and saveAnnouncement", () => {
	it("words each state shortly", () => {
		expect(saveLabel({ kind: "idle" })).toBe("All saved");
		expect(saveLabel({ kind: "saving" })).toBe("Saving…");
		expect(saveLabel({ kind: "saved" })).toBe("Saved");
		expect(saveLabel({ kind: "waiting", count: 1 })).toBe("Not connected · 1 change waiting");
		expect(saveLabel({ kind: "waiting", count: 3 })).toBe("Not connected · 3 changes waiting");
		expect(saveLabel({ kind: "failed", message: "x" })).toBe("Not saved");
		expect(saveLabel({ kind: "lost", message: "x" })).toBe("Save unconfirmed");
	});

	it("announces nothing new as saved rests, and a failure with its reason", () => {
		const after = { ...NO_SAVES, savedAt: 1 };
		expect(saveAnnouncement({ kind: "saved" }, after)).toBe("Saved");
		expect(saveAnnouncement({ kind: "idle" }, after)).toBe("Saved");
		expect(saveAnnouncement({ kind: "idle" }, NO_SAVES)).toBe("");
		expect(saveAnnouncement({ kind: "failed", message: "Refused." }, NO_SAVES)).toBe(
			"Not saved: Refused.",
		);
	});
});

describe("unreachableText", () => {
	it("words a write the service never got, and nothing else", () => {
		expect(
			unreachableText({
				code: "service.unavailable",
				message: "Nothing is listening at .",
				details: { sent: false },
			}),
		).toBe("ShipFR can't be reached, so nothing was sent.");
		expect(
			unreachableText({ code: "service.unavailable", message: "x", details: { sent: true } }),
		).toBeNull();
		expect(unreachableText({ code: "conflict.stale_revision", message: "x" })).toBeNull();
	});
});
