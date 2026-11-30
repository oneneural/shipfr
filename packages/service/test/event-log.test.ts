import type { Change, ServiceEvent } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { createEventLog } from "../src/index.ts";

const RUN = "0123456789abcdef";
const AT = new Date("2026-11-30T10:00:00.123Z");

const change = (n: number): Change => ({
	kind: "issue.edited",
	origin: "shipfr",
	project: { uid: "p", key: "ATL", path: "/dev/atlas" },
	issue: { uid: `u${n}`, id: `ATL-${n}`, file: `ATL-${n}.md`, previous_file: null },
	revision: `sha256:${n}`,
	fields: ["status"],
});

function log(keep = 1000) {
	return createEventLog({ keep, run: RUN, now: () => AT });
}

const cursors = (events: readonly ServiceEvent[]): string[] =>
	events.map((e) => `${e.type}:${e.cursor}`);

describe("the event log", () => {
	it("gives each change the next cursor and the time, and tells every subscriber once", () => {
		const events = log();
		const a: ServiceEvent[] = [];
		const b: ServiceEvent[] = [];
		expect(events.subscribe(undefined, (e) => a.push(e)).initial).toStrictEqual([
			{ type: "ready", cursor: `${RUN}.0` },
		]);
		events.subscribe(undefined, (e) => b.push(e));
		events.publish(change(1));
		events.publish(change(2));
		expect(a).toStrictEqual([
			{ ...change(1), type: "change", cursor: `${RUN}.1`, at: "2026-11-30T10:00:00Z" },
			{ ...change(2), type: "change", cursor: `${RUN}.2`, at: "2026-11-30T10:00:00Z" },
		]);
		expect(b).toStrictEqual(a);
		expect(events.cursor).toBe(`${RUN}.2`);
		expect(events.open).toBe(2);
	});

	it("replays the changes after a kept cursor, then ready, and nothing after the last", () => {
		const events = log();
		for (let n = 1; n <= 4; n += 1) events.publish(change(n));
		expect(cursors(events.subscribe(`${RUN}.2`, () => undefined).initial)).toStrictEqual([
			`change:${RUN}.3`,
			`change:${RUN}.4`,
			`ready:${RUN}.4`,
		]);
		expect(cursors(events.subscribe(`${RUN}.4`, () => undefined).initial)).toStrictEqual([
			`ready:${RUN}.4`,
		]);
		expect(cursors(events.subscribe(`${RUN}.0`, () => undefined).initial)).toHaveLength(5);
		expect(cursors(events.subscribe("", () => undefined).initial)).toStrictEqual([
			`ready:${RUN}.4`,
		]);
	});

	it("keeps only the latest changes, and sends resync to a cursor that missed one it dropped", () => {
		const events = log(3);
		for (let n = 1; n <= 5; n += 1) events.publish(change(n));
		// Kept: 3, 4 and 5. A cursor at 2 needs only those; one at 1 also needs 2, which is gone.
		expect(cursors(events.subscribe(`${RUN}.2`, () => undefined).initial)).toStrictEqual([
			`change:${RUN}.3`,
			`change:${RUN}.4`,
			`change:${RUN}.5`,
			`ready:${RUN}.5`,
		]);
		expect(events.subscribe(`${RUN}.1`, () => undefined).initial).toStrictEqual([
			{ type: "resync", cursor: `${RUN}.5`, reason: "too_old" },
		]);
	});

	it.each([
		["another run's", "fedcba9876543210.1", "other_run"],
		["a cursor ahead of the latest", `${RUN}.9`, "ahead"],
		["a malformed", "junk", "malformed"],
		["a cursor without its seq", `${RUN}.`, "malformed"],
	] as const)("sends resync for %s cursor", (_what, cursor, reason) => {
		const events = log();
		events.publish(change(1));
		const seen: ServiceEvent[] = [];
		const subscription = events.subscribe(cursor, (e) => seen.push(e));
		expect(subscription.initial).toStrictEqual([{ type: "resync", cursor: `${RUN}.1`, reason }]);
		events.publish(change(2));
		expect(cursors(seen)).toStrictEqual([`change:${RUN}.2`]);
	});

	it("tells subscribers it stopped, publishes nothing after, and drains when they close", async () => {
		const events = log();
		const seen: ServiceEvent[] = [];
		const a = events.subscribe(undefined, (e) => seen.push(e));
		const b = events.subscribe(undefined, () => {
			throw new Error("a broken stream");
		});
		events.publish(change(1));
		events.stop("idle");
		events.publish(change(2));
		expect(cursors(seen)).toStrictEqual([`change:${RUN}.1`, `stopped:${RUN}.1`]);
		expect(seen.at(-1)).toStrictEqual({ type: "stopped", cursor: `${RUN}.1`, reason: "idle" });
		expect(events.subscribe(undefined, () => undefined).initial).toStrictEqual([
			{ type: "stopped", cursor: `${RUN}.1`, reason: "idle" },
		]);
		let drained = false;
		const done = events.drained().then(() => {
			drained = true;
		});
		a.close();
		await Promise.resolve();
		expect(drained).toBe(false);
		b.close();
		await done;
		expect(events.open).toBe(0);
		await events.drained();
	});

	it("starts each run with a new random run id", () => {
		const one = createEventLog().cursor;
		const two = createEventLog().cursor;
		expect(one).toMatch(/^[0-9a-f]{16}\.0$/);
		expect(one).not.toBe(two);
	});
});
