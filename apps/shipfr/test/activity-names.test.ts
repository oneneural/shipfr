import { userInfo } from "node:os";
import { describe, expect, it } from "vitest";
import { machine } from "./harness.ts";
import { shipfr } from "./service-harness.ts";

// SHIP-314.4: `shipfr activity` names a move's statuses by the workflow's labels, as the web feed does, and the
// project writes made from the terminal name who made them (SHIPFR_ACTOR, else the user). No service runs: each
// command writes and records in its own process.

describe("shipfr activity names statuses and who changed the project", () => {
	it("says the move from To Do to In Progress, and who added, archived and unarchived the project", () => {
		const m = machine();
		const atlas = m.project("atlas");
		const run = (args: readonly string[], env: Record<string, string> = {}) => {
			const done = shipfr(args, atlas, m, env);
			if (done.code !== 0) throw new Error(`${args.join(" ")}: ${done.stderr}`);
			return done.stdout;
		};
		run(["project", "add"]);
		run(["issue", "move", "ATL-43", "--to", "in_progress"], { SHIPFR_ACTOR: "ship-cl" });
		run(["project", "archive", "ATL"], { SHIPFR_ACTOR: "dana" });
		run(["project", "unarchive", "ATL"], { SHIPFR_ACTOR: "dana" });

		const what = run(["activity"])
			.split("\n")
			.slice(3, 7)
			.map((line) => line.replace(/^\S+ \S+\s+/, "").replace(/\s{2,}/, "  "));
		expect(what).toStrictEqual([
			"dana  unarchived the project",
			"dana  archived the project",
			"ship-cl  moved ATL-43 from To Do to In Progress  Show trip dates in the header",
			`${userInfo().username}  added the project`,
		]);
	});

	it("says who reset the project's claims, and finds the reset by their name (SHIP-403)", () => {
		const m = machine();
		const atlas = m.project("atlas");
		const run = (...args: string[]): string => {
			const done = shipfr(args, atlas, m, { SHIPFR_ACTOR: "agent-a" });
			if (done.code !== 0) throw new Error(`${args.join(" ")}: ${done.stderr}`);
			return done.stdout;
		};
		run("project", "add");
		run("issue", "claim", "ATL-42");
		run("project", "reset-claims", "--actor", "dana");
		expect(run("activity")).toMatch(/ dana +reset the project's claims\n/);
		expect(run("activity", "--actor", "dana")).toContain("reset the project's claims");
	});
});
