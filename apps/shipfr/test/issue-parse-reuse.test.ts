import { readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, IssueEdit, IssueList, IssueListItem } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { machine } from "./harness.ts";
import { shipfr, startService } from "./service-harness.ts";

// SHIP-148.1: the running service reuses an issue file's parse only while its bytes are unchanged. Each list, edit and
// move here goes to the service, which has already read every file, and must see what an outside edit left on disk.

type M = ReturnType<typeof machine>;

const ATL_42 = join(".shipfr", "issues", "ATL-42-add-email-sign-in.md");

function json<T>(m: M, cwd: string, args: readonly string[]): Envelope<T> {
	return JSON.parse(
		shipfr([...args, "--json"], cwd, m, { SHIPFR_ACTOR: "dana" }).stdout,
	) as Envelope<T>;
}

function data<T>(envelope: Envelope<T>): T {
	if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
	return envelope.data;
}

function atl42(m: M, atlas: string): IssueListItem {
	const listed = data(json<IssueList>(m, atlas, ["issue", "list"]));
	const row = listed.issues.find(
		(issue) => issue.file === ".shipfr/issues/ATL-42-add-email-sign-in.md",
	);
	if (row === undefined) throw new Error("ATL-42 is not listed");
	return row;
}

async function running(): Promise<{ m: M; atlas: string; path: string }> {
	const m = machine();
	const atlas = m.project("atlas");
	await m.run(["project", "add"], atlas);
	await startService(m);
	return { m, atlas, path: join(atlas, ATL_42) };
}

describe("issue reads through a running service", () => {
	it("see a file rewritten outside ShipFR with the same size and times", async () => {
		const { m, atlas, path } = await running();
		const before = atl42(m, atlas);
		expect(before.title).toBe("Add email sign-in");
		const { atime, mtime } = statSync(path);
		writeFileSync(
			path,
			readFileSync(path, "utf8").replace("Add email sign-in", "Add phone sign-in"),
		);
		utimesSync(path, atime, mtime);
		const after = atl42(m, atlas);
		expect(after.title).toBe("Add phone sign-in");
		expect(after.revision).not.toBe(before.revision);
		// An edit names the revision on disk, not one a kept parse remembered.
		const edited = data(
			json<IssueEdit>(m, atlas, ["issue", "edit", "ATL-42", "--title", "Add passkey sign-in"]),
		);
		expect(edited.issue.title).toBe("Add passkey sign-in");
		expect(readFileSync(path, "utf8")).toContain('title: "Add passkey sign-in"');
	});

	it("see a file made malformed or invalid, deleted, and renamed outside ShipFR", async () => {
		const { m, atlas, path } = await running();
		const before = atl42(m, atlas);
		const text = readFileSync(path, "utf8");
		writeFileSync(path, text.replace('title: "Add email sign-in"', 'title: "Add email sign-in'));
		const broken = atl42(m, atlas);
		expect(broken.valid).toBe(false);
		expect(broken.diagnostics.length).toBeGreaterThan(0);
		writeFileSync(path, text);
		expect(atl42(m, atlas)).toMatchObject({ valid: true, title: "Add email sign-in" });
		// Parsed but breaking a rule: the file's own checks run again for the new bytes, and again once it is fixed.
		writeFileSync(path, text.replace(/^status: .*$/m, "status: someday"));
		const invalid = atl42(m, atlas);
		expect(invalid.valid).toBe(false);
		expect(invalid.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
			"validation.bad_value",
		);
		writeFileSync(path, text);
		const fixed = atl42(m, atlas);
		expect(fixed).toMatchObject({ valid: true, title: "Add email sign-in" });
		expect(fixed.diagnostics).toStrictEqual(before.diagnostics);

		rmSync(path);
		const gone = data(json<IssueList>(m, atlas, ["issue", "list"]));
		expect(gone.issues.map((issue) => issue.id)).not.toContain("ATL-42");
		writeFileSync(path, text.replace("Add email sign-in", "Add email sign-up"));
		expect(atl42(m, atlas).title).toBe("Add email sign-up");

		renameSync(path, join(atlas, ".shipfr", "issues", "ATL-42-moved.md"));
		const moved = data(json<IssueList>(m, atlas, ["issue", "list"]));
		expect(moved.issues.find((issue) => issue.id === "ATL-42")?.file).toBe(
			".shipfr/issues/ATL-42-moved.md",
		);
	});
});
