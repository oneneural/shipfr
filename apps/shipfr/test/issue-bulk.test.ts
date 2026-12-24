import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import type { IssueBulkEdit } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { diedAt } from "./crash-point.ts";
import { failed, machine, type Run, success } from "./harness.ts";
import { bin } from "./service-harness.ts";

// SHIP-337.9 (ADR 0031, "Bulk edits"): `shipfr issue bulk` as people run it. It previews, needs a terminal or --yes,
// edits each issue on its own (revision-checked, under its project's lock), reports a line per issue and a count per
// project, exits 1 when any issue failed, and a resend after a kill applies each issue once.

type M = ReturnType<typeof machine>;

const ISSUES = join(".shipfr", "issues");
const ATL_42 = "ATL-42-add-email-sign-in.md";
const ATL_43 = "ATL-43-show-trip-dates-in-the-header.md";
const WEB_UID = "019b3fa1-2ce8-7000-8000-000000000200";
const KEY = "5d0f8e2a-6c1b-4a7e-9d3c-778899aabbcc";
const crashEntry = fileURLToPath(new URL("./crash-entry.ts", import.meta.url));

function webProject(m: M): string {
	const path = m.folder(join("dev", "web"));
	mkdirSync(join(path, ISSUES), { recursive: true });
	writeFileSync(
		join(path, ".shipfr", "project.md"),
		[
			"---",
			"schema_version: 1",
			`uid: "${WEB_UID}"`,
			'key: "WEB"',
			'name: "Atlas web"',
			"---",
			"",
			"Web.",
			"",
		].join("\n"),
	);
	for (const [n, title] of [
		[7, "Sign-in page"],
		[8, "Trip header"],
	] as const) {
		writeFileSync(
			join(path, ISSUES, `WEB-${n}-${title.toLowerCase().replace(/ /g, "-")}.md`),
			[
				"---",
				"schema_version: 1",
				`uid: "019b3fa1-2ce8-7000-8000-00000000020${n}"`,
				`id: "WEB-${n}"`,
				`project_uid: "${WEB_UID}"`,
				`title: "${title}"`,
				"status: todo",
				'created_at: "2026-11-29T10:00:00Z"',
				"---",
				"",
				`Body of WEB-${n}.`,
				"",
			].join("\n"),
		);
	}
	return path;
}

async function world(): Promise<{ m: M; atlas: string; web: string }> {
	const m = machine();
	const atlas = m.project("atlas");
	const web = webProject(m);
	expect((await m.run(["project", "add"], atlas)).code).toBe(0);
	expect((await m.run(["project", "add"], web)).code).toBe(0);
	return { m, atlas, web };
}

const read = (project: string, name: string): string =>
	readFileSync(join(project, ISSUES, name), "utf8");
const results = (bulk: IssueBulkEdit) =>
	bulk.items.map((item) => [item.ref, item.result, item.error?.code ?? null]);

/** Runs the built binary (or `via`) without blocking, as crash.test.ts does. */
function run(
	m: M,
	args: readonly string[],
	cwd: string,
	crash?: string,
): Promise<Run & { signal: NodeJS.Signals | null }> {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [crash === undefined ? bin : crashEntry, ...args], {
			cwd,
			env: childEnv({
				PATH: process.env.PATH,
				HOME: m.home,
				SHIPFR_HOME: m.data,
				NO_COLOR: "1",
				SHIPFR_ACTOR: "dana",
				...(crash === undefined ? {} : { SHIPFR_TEST_CRASH: crash }),
			}),
		});
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk: Buffer) => {
			stdout += chunk.toString("utf8");
		});
		child.stderr.on("data", (chunk: Buffer) => {
			stderr += chunk.toString("utf8");
		});
		child.once("error", reject);
		// On close, not exit: the line a killed process ends with may still be in the pipe at its exit.
		child.once("close", (code, signal) => resolve({ code: code ?? -1, signal, stdout, stderr }));
	});
}

function receipts(m: M): { key: string; state: string }[] {
	const db = new DatabaseSync(join(m.data, "runtime.sqlite"), { readOnly: true });
	try {
		return (
			db.prepare("SELECT key, state FROM receipts ORDER BY key").all() as {
				key: string;
				state: string;
			}[]
		).map(({ key, state }) => ({ key, state }));
	} finally {
		db.close();
	}
}

describe("shipfr issue bulk", () => {
	it("needs --yes without a terminal, and writes nothing then or in a dry run", async () => {
		const { m, atlas } = await world();
		const before = read(atlas, ATL_42);

		const refused = await m.run(["issue", "bulk", "ATL-42", "ATL-43", "--priority", "low"], atlas);
		expect(refused.code).toBe(2);
		expect(refused.stderr).toContain("needs --yes");
		expect(refused.stderr).toContain("Nothing was written");

		const dry = await m.run(
			["issue", "bulk", "ATL-42", "ATL-43", "--priority", "low", "--dry-run"],
			atlas,
		);
		expect(dry.code, dry.stderr).toBe(0);
		expect(dry.stdout).toContain("Would change: priority low");
		expect(dry.stdout).toMatch(/ATL-42 {2}Add email sign-in {2}would change/);
		expect(dry.stdout).toContain("In all: 2 would change, 0 already so, 0 failed.");
		expect(read(atlas, ATL_42)).toBe(before);
	});

	it("edits issues of two projects, with a line per issue and a count per project", async () => {
		const { m, atlas, web } = await world();
		const done = await m.run(
			["issue", "bulk", "ATL-42", "ATL-43", "WEB-7", "--add-label", "launch", "--yes", "--json"],
			atlas,
		);
		expect(done.code, done.stdout).toBe(0);
		const bulk = success<IssueBulkEdit>(done).data;
		expect(bulk.dry_run).toBe(false);
		expect(results(bulk)).toStrictEqual([
			["ATL-42", "changed", null],
			["ATL-43", "changed", null],
			["WEB-7", "changed", null],
		]);
		expect(bulk.projects.map((p) => [p.project?.key, p.changed, p.failed])).toStrictEqual([
			["ATL", 2, 0],
			["WEB", 1, 0],
		]);
		expect(bulk.counts).toStrictEqual({ changed: 3, unchanged: 0, failed: 0, not_reached: 0 });
		expect(read(atlas, ATL_43)).toContain("launch");
		expect(readFileSync(join(web, ISSUES, "WEB-7-sign-in-page.md"), "utf8")).toContain("launch");

		// The same again: each is already so, and nothing is written.
		const again = await m.run(
			["issue", "bulk", "ATL-42", "ATL-43", "WEB-7", "--add-label", "launch", "--yes"],
			atlas,
		);
		expect(again.code, again.stderr).toBe(0);
		expect(again.stdout).toContain("In all: 0 changed, 3 already so, 0 failed.");
	});

	it("finds the issues with --where", async () => {
		const { m, atlas } = await world();
		const done = await m.run(
			["issue", "bulk", "--where", "status=todo", "--priority", "low", "--yes", "--json"],
			atlas,
		);
		expect(done.code, done.stdout).toBe(0);
		const bulk = success<IssueBulkEdit>(done).data;
		expect(bulk.items.map((item) => [item.issue?.id, item.result])).toStrictEqual([
			["ATL-42", "changed"],
			["ATL-43", "changed"],
		]);
		expect(read(atlas, ATL_42)).toContain("priority: low");

		const none = await m.run(
			["issue", "bulk", "--where", "label=nothing-has-it", "--priority", "low", "--yes"],
			atlas,
		);
		expect(none.code).toBe(0);
		expect(none.stdout).toContain("No issue matches --where");
		const bad = await m.run(
			["issue", "bulk", "--where", "colour=red", "--priority", "low", "--yes"],
			atlas,
		);
		expect(bad.code).toBe(2);
		expect(bad.stderr).toContain(`can't filter by "colour"`);
	});

	it("fails a claimed issue and an unavailable project's issues on their own, prints every line, and exits 1", async () => {
		const { m, atlas, web } = await world();
		expect((await m.run(["issue", "claim", "ATL-43", "--actor", "agent-a"], atlas)).code).toBe(0);
		renameSync(web, `${web}-moved`);
		const before = read(atlas, ATL_43);

		const done = await m.run(
			[
				"issue",
				"bulk",
				"ATL-42",
				"ATL-43",
				"WEB-7",
				"--status",
				"in_progress",
				"--yes",
				"--actor",
				"dana",
			],
			atlas,
		);
		expect(done.code, done.stderr).toBe(1);
		expect(done.stdout).toMatch(/ATL-42 {2}Add email sign-in {2}changed/);
		expect(done.stdout).toMatch(/ATL-43 .*failed: conflict\.claim_held/);
		// WEB's key can't be read while its folder is gone: the ID's key names no readable project, and the error says so.
		expect(done.stdout).toMatch(/WEB-7 .*failed: not_found\.project/);
		expect(done.stdout).toContain("In all: 1 changed, 0 already so, 2 failed.");
		expect(read(atlas, ATL_42)).toContain("status: in_progress");
		expect(read(atlas, ATL_43)).toBe(before);

		const json = await m.run(
			["issue", "bulk", "ATL-43", "--status", "in_progress", "--yes", "--json"],
			atlas,
		);
		expect(json.code).toBe(1);
		const bulk = success<IssueBulkEdit>(json).data;
		expect(results(bulk)).toStrictEqual([["ATL-43", "failed", "conflict.claim_held"]]);
	});

	it("refuses more than 500 issues with limit.exceeded (ADR 0033)", async () => {
		const { m, atlas } = await world();
		const refs = Array.from({ length: 501 }, (_, n) => `ATL-${n + 1}`);
		const refused = await m.run(
			["issue", "bulk", ...refs, "--priority", "low", "--yes", "--json"],
			atlas,
		);
		expect(refused.code).toBe(5);
		expect(failed(refused).error).toMatchObject({
			code: "limit.exceeded",
			category: "validation_failed",
			details: { limit: "bulk_items", max: 500, size: 501 },
		});
	});

	it.each(["journaled", "renamed"])(
		"killed at %s, sent again with the same key, applies each issue once",
		async (point) => {
			const { m, atlas } = await world();
			const args = [
				"issue",
				"bulk",
				"ATL-42",
				"ATL-43",
				"--priority",
				"low",
				"--yes",
				"--idempotency-key",
				KEY,
				"--json",
			];
			const killed = await run(m, args, atlas, point);
			expect(diedAt(killed, point, process.platform), killed.stderr).toBe(true);
			expect(read(atlas, ATL_43)).not.toContain("priority: low");

			const resent = await run(m, args, atlas);
			expect(resent.code, resent.stdout + resent.stderr).toBe(0);
			const bulk = success<IssueBulkEdit>(resent).data;
			expect(bulk.counts.failed).toBe(0);
			expect(bulk.counts.changed + bulk.counts.unchanged).toBe(2);
			for (const name of [ATL_42, ATL_43]) {
				const text = read(atlas, name);
				expect(text.match(/priority: low/g)).toHaveLength(1);
			}
			// One receipt per issue written by the bulk, each done.
			const written = receipts(m);
			expect(
				written.every((receipt) => receipt.key.startsWith(`${KEY}:`) && receipt.state === "done"),
			).toBe(true);
			expect(written.length).toBeLessThanOrEqual(2);

			// Once more: nothing changes.
			const again = await run(m, args, atlas);
			expect(again.code).toBe(0);
			expect(success<IssueBulkEdit>(again).data.counts).toMatchObject({
				changed: 0,
				unchanged: 2,
				failed: 0,
			});
		},
	);
});
