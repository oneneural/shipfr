import type { Outcome, ShipfrError } from "@shipfr/contracts";
import { parseSource } from "@shipfr/markdown";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { CYCLE, localToday, parseCycleRef } from "../src/cycles.ts";
import { createShipfr, PortFailure } from "../src/index.ts";
import { nextRecordId, viewRecord } from "../src/planning-records.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
	NEW_UID,
	uid,
} from "./memory-ports.ts";

// ADR 0031, "Cycles": cycle files in `.shipfr/cycles/`, `cycle_uid` on issues, the phase and days from the local
// date, overlaps refused on write and warned of by hand, and moving a cycle's unfinished issues on.

const ROOT = "/dev/atlas";
const scope = { cwd: ROOT };
const decoder = new TextDecoder();
// The memory clock reads 2026-11-29T12:34:56Z. Each test runs in UTC, so today is 2026-11-29 wherever it runs (a
// machine at UTC+12 or later would be on the 30th); the local-date tests set their own zone.
const TODAY = "2026-11-29";
const MACHINE_ZONE = process.env.TZ;
beforeEach(() => {
	process.env.TZ = "UTC";
});
afterAll(() => {
	if (MACHINE_ZONE === undefined) delete process.env.TZ;
	else process.env.TZ = MACHINE_ZONE;
});
const C1_UID = "019b3fa1-2ce8-7000-8000-0000000000c1";
const C2_UID = "019b3fa1-2ce8-7000-8000-0000000000c2";
const C3_UID = "019b3fa1-2ce8-7000-8000-0000000000c3";
const KEY = "0b5c2f4e-7a1d-4c3b-9e8f-112233445566";

/** A cycle file as a person writes it. */
function cycleText(
	id: string,
	cycleUid: string,
	starts: string,
	ends: string,
	changes: Record<string, string | null> = {},
	body = "",
): string {
	const keys: Record<string, string | null> = {
		schema_version: "1",
		uid: `"${cycleUid}"`,
		id: `"${id}"`,
		project_uid: `"${ATLAS_UID}"`,
		starts: `"${starts}"`,
		ends: `"${ends}"`,
		...changes,
	};
	const lines = Object.entries(keys)
		.filter(([, value]) => value !== null)
		.map(([key, value]) => `${key}: ${value}`);
	return `---\n${lines.join("\n")}\n---\n${body}`;
}

function atlas(
	issues: Record<string, string> = {},
	cycles: Record<string, string> = {},
	now?: string,
) {
	const content = new MemoryContent().descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas"));
	for (const [name, text] of Object.entries(issues)) content.issue(ROOT, name, text);
	for (const [name, text] of Object.entries(cycles)) content.cycle(ROOT, name, text);
	const memory = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	const ports =
		now === undefined ? memory : Object.assign(memory, { clock: { now: () => new Date(now) } });
	const api = createShipfr(ports);
	const issue = (name: string): string => decoder.decode(content.issueBytes(ROOT, name));
	return { api, content, ports, issue };
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function warned<T>(outcome: Outcome<T>): string[] {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.warnings.map((w) => w.code);
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected an error, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

/** Issue `ATL-<n>` in a status, in a cycle when one is given. */
function filed(
	n: number,
	status: string,
	cycle?: string,
	extra: Record<string, string> = {},
): string {
	return issueText(n, {
		status,
		...(cycle === undefined ? {} : { cycle_uid: `"${cycle}"` }),
		...extra,
	});
}

/**
 * cycle-1 past (ends yesterday), cycle-2 current (starts today, five issues: done, todo, in progress, canceled, todo),
 * cycle-3 upcoming (starts the day after cycle-2 ends), and one issue in none.
 */
function planned() {
	return atlas(
		{
			"ATL-1-one.md": filed(1, "done", C2_UID),
			"ATL-2-two.md": filed(2, "todo", C2_UID),
			"ATL-3-three.md": filed(3, "in_progress", C2_UID),
			"ATL-4-four.md": filed(4, "canceled", C2_UID),
			"ATL-5-five.md": filed(5, "todo", C2_UID),
			"ATL-6-six.md": filed(6, "todo"),
		},
		{
			"cycle-1.md": cycleText("cycle-1", C1_UID, "2026-11-15", "2026-11-28"),
			"cycle-2-launch.md": cycleText("cycle-2", C2_UID, "2026-11-29", "2026-12-12", {
				title: '"Launch"',
			}),
			"cycle-3.md": cycleText("cycle-3", C3_UID, "2026-12-13", "2026-12-26"),
		},
	);
}

describe("cycle references and IDs", () => {
	it("reads an ID in any case, with leading zeros, or a UID; cycle-0 is no cycle", () => {
		expect(value(parseCycleRef("CYCLE-03"))).toMatchObject({ kind: "id", id: "cycle-3" });
		expect(value(parseCycleRef(C1_UID.toUpperCase()))).toMatchObject({ kind: "uid", uid: C1_UID });
		expect(error(parseCycleRef("cycle-0")).code).toBe("invalid_input");
		expect(error(parseCycleRef("epic-1")).code).toBe("invalid_input");
	});

	it("numbers a new cycle one past the highest ID or file name", () => {
		const read = (name: string, text: string) =>
			viewRecord(CYCLE, name, {
				kind: "read",
				source: parseSource(new TextEncoder().encode(text)),
				modifiedAt: null,
			});
		expect(nextRecordId(CYCLE, [])).toBe("cycle-1");
		expect(
			nextRecordId(CYCLE, [read("cycle-4.md", cycleText("cycle-2", C1_UID, TODAY, TODAY))]),
		).toBe("cycle-5");
	});
});

describe("the local date", () => {
	const zone = process.env.TZ;
	afterEach(() => {
		if (zone === undefined) delete process.env.TZ;
		else process.env.TZ = zone;
	});

	it("takes today in the machine's time zone, not UTC", () => {
		const clock = { now: () => new Date("2026-11-28T12:00:00Z") };
		process.env.TZ = "Pacific/Auckland";
		expect(localToday(clock)).toBe("2026-11-29");
		process.env.TZ = "America/Los_Angeles";
		expect(localToday(clock)).toBe("2026-11-28");
	});
});

describe("cycle list and show", () => {
	it("lists nothing, and makes no folder, in a project without cycles", async () => {
		const { api, content } = atlas({ "ATL-1-one.md": filed(1, "todo") });
		expect(value(await api.listCycles({ scope }))).toMatchObject({
			cycles: [],
			total: 0,
			today: TODAY,
		});
		expect(content.cycles.size).toBe(0);
	});

	it("gives each cycle its phase by the local date, inclusive at both ends, with days, days left and progress", async () => {
		const { api } = planned();
		const listed = value(await api.listCycles({ scope }));
		expect(
			listed.cycles.map(({ id, name, phase, days, days_left, starts_in, progress }) => ({
				id,
				name,
				phase,
				days,
				days_left,
				starts_in,
				progress: [progress.done, progress.open, progress.total],
			})),
		).toStrictEqual([
			{
				id: "cycle-1",
				name: "Cycle 1",
				phase: "past",
				days: 14,
				days_left: null,
				starts_in: null,
				progress: [0, 0, 0],
			},
			{
				id: "cycle-2",
				name: "Launch",
				phase: "current",
				days: 14,
				days_left: 14,
				starts_in: null,
				progress: [1, 3, 4],
			},
			{
				id: "cycle-3",
				name: "Cycle 3",
				phase: "upcoming",
				days: 14,
				days_left: null,
				starts_in: 14,
				progress: [0, 0, 0],
			},
		]);
		expect(listed.cycles[0]).not.toHaveProperty("body");
		expect(listed.cycles[0]?.title).toBeNull();
	});

	it("has one day left on a cycle's last day, and moves it to past the day after", async () => {
		const cycles = { "cycle-1.md": cycleText("cycle-1", C1_UID, "2026-11-20", "2026-11-29") };
		const last = value(await atlas({}, cycles).api.listCycles({ scope }));
		expect(last.cycles[0]).toMatchObject({ phase: "current", days_left: 1 });
		const after = value(await atlas({}, cycles, "2026-11-30T12:00:00Z").api.listCycles({ scope }));
		expect(after.cycles[0]).toMatchObject({ phase: "past", days_left: null });
	});

	it("shows one cycle, the current one or the next, with its issues by state", async () => {
		const { api } = planned();
		const shown = value(await api.showCycle({ scope, ref: "CYCLE-2" }));
		expect(shown.cycle).toMatchObject({ id: "cycle-2", phase: "current", body: "" });
		expect(shown.issues.map((i) => i.id)).toStrictEqual([
			"ATL-2",
			"ATL-5",
			"ATL-3",
			"ATL-1",
			"ATL-4",
		]);
		expect(value(await api.showCycle({ scope, ref: "current" })).cycle.id).toBe("cycle-2");
		expect(value(await api.showCycle({ scope, ref: "Next" })).cycle.id).toBe("cycle-3");
		expect(error(await api.showCycle({ scope, ref: "cycle-9" })).code).toBe("not_found.cycle");
		const none = atlas(
			{},
			{ "cycle-1.md": cycleText("cycle-1", C1_UID, "2026-11-01", "2026-11-14") },
		);
		const missing = error(await none.api.showCycle({ scope, ref: "current" }));
		expect(missing.code).toBe("not_found.cycle");
		expect(missing.details).toMatchObject({ today: TODAY });
	});

	it("warns of a hand-made overlap on both files, and current names no one cycle", async () => {
		const { api } = atlas(
			{},
			{
				"cycle-1.md": cycleText("cycle-1", C1_UID, "2026-11-20", "2026-11-30"),
				"cycle-2.md": cycleText("cycle-2", C2_UID, "2026-11-29", "2026-12-12"),
			},
		);
		const listed = value(await api.listCycles({ scope }));
		expect(
			listed.cycles.map((c) => [c.id, c.valid, c.diagnostics.map((d) => d.code)]),
		).toStrictEqual([
			["cycle-1", true, ["cycle.overlap"]],
			["cycle-2", true, ["cycle.overlap"]],
		]);
		const both = error(await api.showCycle({ scope, ref: "current" }));
		expect(both.code).toBe("cycle.overlap");
		expect(both.details?.cycles).toHaveLength(2);
	});

	it("makes a cycle whose ends is before its starts invalid, and never writes it", async () => {
		const { api, content } = atlas(
			{},
			{ "cycle-1.md": cycleText("cycle-1", C1_UID, "2026-12-10", "2026-12-01") },
		);
		const listed = value(await api.listCycles({ scope }));
		expect(listed.cycles[0]).toMatchObject({
			state: "invalid",
			phase: null,
			starts: "2026-12-10",
			ends: "2026-12-01",
		});
		expect(listed.cycles[0]?.diagnostics.map((d) => [d.code, d.key])).toStrictEqual([
			["validation.bad_value", "ends"],
		]);
		expect(error(await api.editCycle({ scope, ref: "cycle-1", title: "Again" })).code).toBe(
			"validation.failed",
		);
		expect(content.cycleWrites).toStrictEqual([]);
	});
});

describe("cycle create", () => {
	it("needs both dates for the first cycle, and writes ADR 0031's keys", async () => {
		const { api, content } = atlas();
		const first = error(await api.createCycle({ scope, starts: "2026-12-01" }));
		expect(first.code).toBe("invalid_input");
		expect(first.details).toMatchObject({ fields: ["ends"] });
		expect(
			error(await api.createCycle({ scope, starts: "2026-12-10", ends: "2026-12-01" })).code,
		).toBe("invalid_input");
		expect(
			error(await api.createCycle({ scope, starts: "2026-02-30", ends: "2026-03-10" })).code,
		).toBe("invalid_input");
		expect(content.cycleWrites).toStrictEqual([]);
		const created = value(
			await api.createCycle({ scope, starts: "2026-11-23", ends: "2026-12-06", title: "Launch" }),
		);
		expect(created.cycle).toMatchObject({
			uid: NEW_UID,
			id: "cycle-1",
			title: "Launch",
			name: "Launch",
			phase: "current",
			days: 14,
			days_left: 8,
			file: ".shipfr/cycles/cycle-1-launch.md",
			valid: true,
		});
		expect(content.cycleText(ROOT, "cycle-1-launch.md")).toBe(
			[
				"---",
				"schema_version: 1",
				`uid: "${NEW_UID}"`,
				'id: "cycle-1"',
				`project_uid: "${ATLAS_UID}"`,
				'title: "Launch"',
				'starts: "2026-11-23"',
				'ends: "2026-12-06"',
				'created_at: "2026-11-29T12:34:56Z"',
				"---",
				"",
			].join("\n"),
		);
	});

	it("follows the latest cycle when dates are left out, and names an untitled one by its ID", async () => {
		const { api, content } = planned();
		const next = value(await api.createCycle({ scope }));
		expect(next.cycle).toMatchObject({
			id: "cycle-4",
			title: null,
			name: "Cycle 4",
			starts: "2026-12-27",
			ends: "2027-01-09",
			phase: "upcoming",
		});
		expect(content.cycleText(ROOT, "cycle-4.md")).not.toContain("title");
		const short = value(await api.createCycle({ scope, ends: "2027-01-12" }));
		expect(short.cycle).toMatchObject({ starts: "2027-01-10", ends: "2027-01-12" });
	});

	it("refuses dates that overlap another cycle's, naming it, and writes nothing", async () => {
		const { api, content } = planned();
		const refused = error(
			await api.createCycle({ scope, starts: "2026-12-26", ends: "2027-01-08" }),
		);
		expect(refused.code).toBe("cycle.overlap");
		expect(refused.details).toMatchObject({
			starts: "2026-12-26",
			ends: "2027-01-08",
			cycle: { uid: C3_UID, id: "cycle-3", starts: "2026-12-13", ends: "2026-12-26" },
		});
		expect(content.cycleWrites).toStrictEqual([]);
	});

	it("repeats a keyed call, and settles a create that landed before its process stopped", async () => {
		const { api, ports, content } = planned();
		ports.runtime.endFailure = new PortFailure({ code: "store.locked", message: "stopped here" });
		expect(
			error(await api.createCycle({ scope, title: "Polish", idempotency_key: KEY })).code,
		).toBe("store.locked");
		ports.runtime.endFailure = undefined;
		expect([...ports.runtime.writes.values()]).toMatchObject([
			{ operation: "cycle.create", file: "cycle-4-polish.md", state: "open" },
		]);
		const again = value(await api.createCycle({ scope, title: "Polish", idempotency_key: KEY }));
		expect(again.cycle).toMatchObject({ id: "cycle-4", file: ".shipfr/cycles/cycle-4-polish.md" });
		expect([...ports.runtime.writes.values()]).toStrictEqual([]);
		expect(content.settled).toMatchObject([{ file: "cycle-4-polish.md", direction: "forward" }]);
		const third = value(await api.createCycle({ scope, title: "Polish", idempotency_key: KEY }));
		expect(third).toStrictEqual(again);
		expect(content.cycleWrites).toHaveLength(1);
	});
});

describe("cycle edit", () => {
	it("changes the dates, checked for order and overlap, and only the values that differ", async () => {
		const { api, content } = planned();
		const before = content.cycleText(ROOT, "cycle-3.md");
		const moved = value(await api.editCycle({ scope, ref: "cycle-3", ends: "2026-12-31" }));
		expect(moved).toMatchObject({
			change: "replaced",
			changes: [{ field: "ends", previous: "2026-12-26", value: "2026-12-31" }],
			cycle: { ends: "2026-12-31", days: 19 },
		});
		expect(content.cycleText(ROOT, "cycle-3.md")).toBe(
			before.replace('ends: "2026-12-26"', 'ends: "2026-12-31"'),
		);
		const clash = error(await api.editCycle({ scope, ref: "cycle-3", starts: "2026-12-12" }));
		expect(clash.code).toBe("cycle.overlap");
		expect(clash.details).toMatchObject({ cycle: { id: "cycle-2" } });
		expect(error(await api.editCycle({ scope, ref: "cycle-3", ends: "2026-12-01" })).code).toBe(
			"invalid_input",
		);
		expect(content.cycleWrites).toHaveLength(1);
	});

	it("sets and clears the title, says when nothing changed, and checks the revision", async () => {
		const { api, content } = planned();
		value(await api.editCycle({ scope, ref: "cycle-1", title: "Warm-up" }));
		expect(content.cycleText(ROOT, "cycle-1.md")).toContain('title: "Warm-up"');
		const cleared = value(await api.editCycle({ scope, ref: "cycle-1", title: null }));
		expect(cleared.cycle).toMatchObject({ title: null, name: "Cycle 1" });
		expect(content.cycleText(ROOT, "cycle-1.md")).toContain("title: null");
		const same = value(await api.editCycle({ scope, ref: "cycle-1", starts: "2026-11-15" }));
		expect(same).toMatchObject({ change: "unchanged", changes: [] });
		const stale = error(
			await api.editCycle({
				scope,
				ref: "cycle-1",
				title: "X",
				expected_revision: "sha256:000000000000",
			}),
		);
		expect(stale.code).toBe("conflict.stale_revision");
		expect(error(await api.editCycle({ scope, ref: "cycle-1" })).code).toBe("invalid_input");
	});

	it("settles an edit that landed before its process stopped, journals it and says the cycles changed", async () => {
		const { api, ports, content } = planned();
		ports.runtime.endFailure = new PortFailure({ code: "store.locked", message: "stopped here" });
		expect(
			error(await api.editCycle({ scope, ref: "cycle-3", title: "Polish", idempotency_key: KEY }))
				.code,
		).toBe("store.locked");
		ports.runtime.endFailure = undefined;
		expect([...ports.runtime.writes.values()]).toMatchObject([
			{ operation: "cycle.edit", file: "cycle-3.md", state: "open" },
		]);
		const again = value(
			await api.editCycle({ scope, ref: "cycle-3", title: "Polish", idempotency_key: KEY }),
		);
		expect(again).toMatchObject({ change: "replaced", cycle: { title: "Polish" } });
		expect([...ports.runtime.writes.values()]).toStrictEqual([]);
		expect(content.cycleWrites).toHaveLength(1);
		expect(ports.runtime.calls).toContain("begin cycle.edit cycle-3.md");
		expect(ports.events.changes.at(-1)).toMatchObject({
			kind: "project.edited",
			fields: ["cycles"],
		});
	});
});

describe("issues and their cycle", () => {
	it("issue edit --cycle current puts an issue in today's cycle, shows the link, and null takes it out", async () => {
		const { api, issue } = planned();
		const put = value(await api.editIssue({ scope, ref: "ATL-6", cycle: "current" }));
		expect(put.changes).toStrictEqual([{ field: "cycle_uid", previous: null, value: C2_UID }]);
		expect(issue("ATL-6-six.md")).toContain(`cycle_uid: "${C2_UID}"`);
		const shown = value(await api.showIssue({ scope, ref: "ATL-6" }));
		expect(shown.issue.cycle_uid).toBe(C2_UID);
		expect(shown.cycle).toStrictEqual({
			uid: C2_UID,
			resolved: true,
			id: "cycle-2",
			name: "Launch",
			starts: "2026-11-29",
			ends: "2026-12-12",
			phase: "current",
		});
		value(await api.editIssue({ scope, ref: "ATL-6", cycle: "next" }));
		expect(value(await api.showIssue({ scope, ref: "ATL-6" })).issue.cycle_uid).toBe(C3_UID);
		const out = value(await api.editIssue({ scope, ref: "ATL-6", cycle: null }));
		expect(out.changes).toStrictEqual([{ field: "cycle_uid", previous: C3_UID, value: null }]);
		const after = value(await api.showIssue({ scope, ref: "ATL-6" }));
		expect(after.issue).not.toHaveProperty("cycle_uid");
		expect(after).not.toHaveProperty("cycle");
	});

	it("refuses a cycle that doesn't exist, or current when there is none, writing nothing", async () => {
		const { api, issue } = atlas({ "ATL-1-one.md": filed(1, "todo") });
		const before = issue("ATL-1-one.md");
		expect(error(await api.editIssue({ scope, ref: "ATL-1", cycle: "cycle-9" })).code).toBe(
			"not_found.cycle",
		);
		expect(error(await api.editIssue({ scope, ref: "ATL-1", cycle: "current" })).code).toBe(
			"not_found.cycle",
		);
		expect(error(await api.editIssue({ scope, ref: "ATL-1", cycle: "m-1" })).code).toBe(
			"invalid_input",
		);
		expect(issue("ATL-1-one.md")).toBe(before);
	});

	it("issue create --cycle writes cycle_uid after epic_uid; a sub-issue doesn't take its parent's", async () => {
		const { api, issue } = planned();
		const created = value(await api.createIssue({ scope, title: "Ship it", cycle: "cycle-3" }));
		expect(created.issue).toMatchObject({ id: "ATL-7", cycle_uid: C3_UID });
		expect(issue("ATL-7-ship-it.md")).toContain(`cycle_uid: "${C3_UID}"`);
		const child = value(await api.createIssue({ scope, title: "Part", parent: "ATL-2" }));
		expect(child.issue).not.toHaveProperty("cycle_uid");
	});

	it("issue list --cycle keeps only its issues, current and none work, and the filter is named", async () => {
		const { api } = planned();
		const one = value(await api.listIssues({ scope, cycle: "current" }));
		expect(one.cycle_filter).toStrictEqual({ uid: C2_UID, id: "cycle-2" });
		expect(one.issues.map((i) => [i.id, i.cycle_uid])).toStrictEqual([
			["ATL-1", C2_UID],
			["ATL-2", C2_UID],
			["ATL-3", C2_UID],
			["ATL-4", C2_UID],
			["ATL-5", C2_UID],
		]);
		const none = value(await api.listIssues({ scope, cycle: "None" }));
		expect(none.cycle_filter).toBe("none");
		expect(none.issues.map((i) => i.id)).toStrictEqual(["ATL-6"]);
		expect(none.issues[0]).not.toHaveProperty("cycle_uid");
		expect(error(await api.listIssues({ scope, cycle: "cycle-9" })).code).toBe("not_found.cycle");
	});

	it("issue list --cycle still filters by a cycle with problems, giving them as warnings; writes refuse it", async () => {
		const { api } = atlas(
			{ "ATL-1-one.md": filed(1, "todo", C2_UID), "ATL-2-two.md": filed(2, "todo") },
			{
				"cycle-2.md": cycleText("cycle-2", C2_UID, "2026-11-29", "2026-12-12", {
					title: '""',
					created_at: "5",
				}),
			},
		);
		for (const asked of ["cycle-2", "current", C2_UID]) {
			const listed = await api.listIssues({ scope, cycle: asked });
			expect(value(listed).cycle_filter).toStrictEqual({ uid: C2_UID, id: "cycle-2" });
			expect(value(listed).issues.map((i) => i.id)).toStrictEqual(["ATL-1"]);
			if (!listed.ok) throw new Error("unreachable");
			expect(listed.warnings.length).toBeGreaterThan(0);
			for (const warning of listed.warnings) {
				expect(warning.severity).toBe("warning");
				expect(warning.message).toMatch(/^cycle-2 \(\.shipfr\/cycles\/cycle-2\.md\): /);
			}
		}
		// Putting an issue in it is still refused.
		expect(error(await api.editIssue({ scope, ref: "ATL-2", cycle: "cycle-2" })).code).toBe(
			"validation.failed",
		);
		expect(error(await api.createIssue({ scope, title: "New", cycle: "current" })).code).toBe(
			"validation.failed",
		);
	});

	it("reads a project without cycles exactly as before", async () => {
		const { api } = atlas({ "ATL-1-one.md": filed(1, "todo") });
		const listed = value(await api.listIssues({ scope }));
		expect(listed).not.toHaveProperty("cycle_filter");
		expect(listed.issues[0]).not.toHaveProperty("cycle_uid");
		const shown = await api.showIssue({ scope, ref: "ATL-1" });
		expect(warned(shown)).toStrictEqual([]);
		expect(value(shown)).not.toHaveProperty("cycle");
		expect(value(shown).issue).not.toHaveProperty("cycle_uid");
	});

	it("warns of a cycle_uid that names no cycle, and reads one that isn't a UID as invalid", async () => {
		const { api } = atlas({
			"ATL-1-one.md": filed(1, "todo", uid(99)),
			"ATL-2-two.md": issueText(2, { cycle_uid: '"cycle-1"' }),
		});
		const shown = value(await api.showIssue({ scope, ref: "ATL-1" }));
		expect(shown.issue.diagnostics.map((d) => d.code)).toStrictEqual(["link.cycle_unresolved"]);
		expect(shown.cycle).toMatchObject({ uid: uid(99), resolved: false, id: null, phase: null });
		const bad = value(await api.showIssue({ scope, ref: "ATL-2" }));
		expect(bad.issue.state).toBe("invalid");
		expect(bad.issue.diagnostics.map((d) => [d.code, d.key])).toContainEqual([
			"validation.bad_value",
			"cycle_uid",
		]);
	});

	it("reads issues when .shipfr/cycles can't be read, with a warning; a filter naming a cycle needs it", async () => {
		const { api, content } = planned();
		content.listCycleFiles = async () => ({ kind: "unreadable", message: "not a folder" });
		const listed = await api.listIssues({ scope });
		expect(warned(listed)).toStrictEqual(["cycles.unreadable"]);
		expect(value(listed).issues).toHaveLength(6);
		expect(
			value(await api.listIssues({ scope, cycle: "none" })).issues.map((i) => i.id),
		).toStrictEqual(["ATL-6"]);
		expect(error(await api.listIssues({ scope, cycle: "cycle-2" })).code).toBe("io.failure");
		const shown = await api.showIssue({ scope, ref: "ATL-2" });
		expect(warned(shown)).toContain("cycles.unreadable");
		expect(value(shown).cycle).toMatchObject({ uid: C2_UID, resolved: false });
	});
});

describe("move unfinished", () => {
	it("moves each unfinished issue to the next cycle, reporting per issue, and leaves done and canceled ones", async () => {
		const { api, issue, ports } = planned();
		const moved = value(await api.moveUnfinished({ scope, ref: "cycle-2", idempotency_key: KEY }));
		expect(moved.from).toMatchObject({ id: "cycle-2" });
		expect(moved.to).toMatchObject({ id: "cycle-3", phase: "upcoming" });
		expect(moved.dry_run).toBe(false);
		expect(moved.issues.map((i) => [i.issue.id, i.result, i.error])).toStrictEqual([
			["ATL-2", "changed", null],
			["ATL-3", "changed", null],
			["ATL-5", "changed", null],
		]);
		expect(moved.counts).toStrictEqual({ changed: 3, unchanged: 0, failed: 0 });
		for (const name of ["ATL-2-two.md", "ATL-3-three.md", "ATL-5-five.md"]) {
			expect(issue(name)).toContain(`cycle_uid: "${C3_UID}"`);
		}
		expect(issue("ATL-1-one.md")).toContain(`cycle_uid: "${C2_UID}"`);
		expect(issue("ATL-4-four.md")).toContain(`cycle_uid: "${C2_UID}"`);
		// Each issue is its own journaled, keyed issue edit.
		expect(ports.runtime.calls.filter((call) => call.startsWith("begin issue.edit"))).toHaveLength(
			3,
		);
		// The same key again (an answer lost) moves nothing more, and says what the first run did, issue by issue.
		const again = await api.moveUnfinished({ scope, ref: "cycle-2", idempotency_key: KEY });
		expect(warned(again)).toStrictEqual(["idempotency.replayed"]);
		expect(value(again)).toStrictEqual(moved);
		expect(ports.runtime.calls.filter((call) => call.startsWith("begin issue.edit"))).toHaveLength(
			3,
		);
		// Another request with the key is a reuse.
		expect(
			error(
				await api.moveUnfinished({ scope, ref: "cycle-2", to: "cycle-1", idempotency_key: KEY }),
			).code,
		).toBe("conflict.idempotency_reused");
	});

	it("previews a dry run without writing, and keeps going past an issue that can't move", async () => {
		const { api, issue } = atlas(
			{
				"ATL-1-one.md": filed(1, "todo", C2_UID),
				"ATL-2-two.md": filed(2, "todo", C2_UID, { priority: "huge" }),
				"ATL-3-three.md": filed(3, "in_progress", C2_UID),
			},
			{
				"cycle-2.md": cycleText("cycle-2", C2_UID, "2026-11-29", "2026-12-12"),
				"cycle-3.md": cycleText("cycle-3", C3_UID, "2026-12-13", "2026-12-26"),
			},
		);
		const before = issue("ATL-1-one.md");
		const dry = value(await api.moveUnfinished({ scope, ref: "current", dry_run: true }));
		expect(dry.dry_run).toBe(true);
		expect(issue("ATL-1-one.md")).toBe(before);
		const moved = value(await api.moveUnfinished({ scope, ref: "current", to: "cycle-3" }));
		expect(moved.issues.map((i) => [i.issue.id, i.result, i.error?.code ?? null])).toStrictEqual([
			["ATL-1", "changed", null],
			["ATL-2", "failed", "validation.failed"],
			["ATL-3", "changed", null],
		]);
		expect(moved.counts).toStrictEqual({ changed: 2, unchanged: 0, failed: 1 });
		expect(issue("ATL-3-three.md")).toContain(`cycle_uid: "${C3_UID}"`);
	});

	it("fails an issue changed after it was read, alone, and moves the others", async () => {
		const { api, content, issue } = planned();
		// ATL-3 changes on disk right after move unfinished reads it: its edit meets a new revision.
		const read = content.readIssueFile.bind(content);
		let changed = false;
		content.readIssueFile = async (root: string, name: string) => {
			const source = await read(root, name);
			if (name === "ATL-3-three.md" && !changed) {
				changed = true;
				content.issue(ROOT, name, filed(3, "in_progress", C2_UID, { priority: "high" }));
			}
			return source;
		};
		const moved = value(await api.moveUnfinished({ scope, ref: "cycle-2" }));
		expect(moved.issues.map((i) => [i.issue.id, i.result, i.error?.code ?? null])).toStrictEqual([
			["ATL-2", "changed", null],
			["ATL-3", "failed", "conflict.stale_revision"],
			["ATL-5", "changed", null],
		]);
		expect(moved.counts).toStrictEqual({ changed: 2, unchanged: 0, failed: 1 });
		expect(issue("ATL-3-three.md")).toContain(`cycle_uid: "${C2_UID}"`);
	});

	it("refuses an invalid cycle to move to once, and warns when moving into a past one", async () => {
		const { api, issue } = atlas(
			{ "ATL-1-one.md": filed(1, "todo", C2_UID), "ATL-2-two.md": filed(2, "todo", C2_UID) },
			{
				"cycle-1.md": cycleText("cycle-1", C1_UID, "2026-11-15", "2026-11-28"),
				"cycle-2.md": cycleText("cycle-2", C2_UID, "2026-11-29", "2026-12-12"),
				"cycle-3.md": cycleText("cycle-3", C3_UID, "2026-12-13", "2026-12-26", {
					project_uid: `"${uid(77)}"`,
				}),
			},
		);
		const refused = error(await api.moveUnfinished({ scope, ref: "cycle-2", to: "cycle-3" }));
		expect(refused.code).toBe("validation.failed");
		expect(refused.details).toMatchObject({ file: ".shipfr/cycles/cycle-3.md" });
		expect(issue("ATL-1-one.md")).toContain(`cycle_uid: "${C2_UID}"`);
		// The default, next, is the same invalid cycle-3: refused the same way.
		expect(error(await api.moveUnfinished({ scope, ref: "cycle-2" })).code).toBe(
			"validation.failed",
		);
		const past = await api.moveUnfinished({ scope, ref: "cycle-2", to: "cycle-1" });
		expect(warned(past)).toStrictEqual(["cycle.past"]);
		expect(value(past).counts).toStrictEqual({ changed: 2, unchanged: 0, failed: 0 });
	});

	it("keys each issue's move apart for two long keys that share their start", async () => {
		const long = "k".repeat(100);
		const { api, ports } = planned();
		const first = value(
			await api.moveUnfinished({ scope, ref: "cycle-2", idempotency_key: `${long}-a` }),
		);
		expect(first.counts.changed).toBe(3);
		const keys = ports.runtime.calls.filter((call) => call.startsWith("begin issue.edit"));
		expect(keys).toHaveLength(3);
		// Back again, under a second key that starts as the first one: each move is its own, not a replay.
		const back = value(
			await api.moveUnfinished({
				scope,
				ref: "cycle-3",
				to: "cycle-2",
				idempotency_key: `${long}-b`,
			}),
		);
		expect(back.counts).toStrictEqual({ changed: 3, unchanged: 0, failed: 0 });
	});

	it("needs a cycle to move to, and not the same one", async () => {
		const { api } = atlas(
			{ "ATL-1-one.md": filed(1, "todo", C2_UID) },
			{ "cycle-2.md": cycleText("cycle-2", C2_UID, "2026-11-29", "2026-12-12") },
		);
		expect(error(await api.moveUnfinished({ scope, ref: "cycle-2" })).code).toBe("not_found.cycle");
		expect(error(await api.moveUnfinished({ scope, ref: "cycle-2", to: "current" })).code).toBe(
			"invalid_input",
		);
	});
});
