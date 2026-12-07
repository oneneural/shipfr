import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
	BindingResult,
	IssueEdit,
	IssueList,
	IssueShow,
	ReleaseCreate,
	ReleaseEdit,
	ReleaseList,
	ReleaseShow,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { failed, machine, success } from "./harness.ts";

// ADR 0031 (calls 5 and 6): releases from the command line. A ship freezes what shipped, when and from which commit
// in one write of the release file; open issues refuse it; a reopened issue stays shipped; a roll back touches no issue.

const ISSUES = ".shipfr/issues";
const RELEASE_FILE = ".shipfr/releases/release-1-0-12-0.md";

async function atlas() {
	const m = machine();
	const project = m.project("atlas");
	expect((await m.run(["project", "add"], project)).code).toBe(0);
	// In-process runs get PATH only when asked: Git is found through it.
	const env = { PATH: process.env.PATH ?? "", SHIPFR_ACTOR: "dana" };
	const json = async <T>(...args: string[]): Promise<T> =>
		success<T>(await m.runWith(env, [...args, "--json"], project)).data;
	const text = async (...args: string[]): Promise<string> => {
		const run = await m.runWith(env, args, project);
		expect(run.code).toBe(0);
		return run.stdout;
	};
	const issues = (): Record<string, string> =>
		Object.fromEntries(
			readdirSync(join(project, ISSUES)).map((name) => [
				name,
				readFileSync(join(project, ISSUES, name), "utf8"),
			]),
		);
	const release = (): string => readFileSync(join(project, RELEASE_FILE), "utf8");
	return { m, project, env, json, text, issues, release };
}

/** 0.12.0 with ATL-41 done, ATL-43 canceled and ATL-42 open; 0.13.0 planned. */
async function planned() {
	const t = await atlas();
	await t.json<ReleaseCreate>("release", "create", "0.12.0", "--due", "2026-12-20");
	await t.json<ReleaseCreate>("release", "create", "0.13.0");
	for (const ref of ["ATL-41", "ATL-42", "ATL-43"]) {
		const edit = await t.json<IssueEdit>("issue", "edit", ref, "--release", "0.12.0");
		expect(edit.changes.map((c) => c.field)).toStrictEqual(["release_uid"]);
	}
	await t.json<IssueEdit>("issue", "edit", "ATL-43", "--status", "canceled");
	const uid = async (ref: string): Promise<string> =>
		(await t.json<IssueShow>("issue", "show", ref)).issue.uid as string;
	return { ...t, uid };
}

/** A code repository outside the project with one commit, bound to the project as `code`. */
async function bound(t: Awaited<ReturnType<typeof atlas>>): Promise<string> {
	const code = join(t.m.root, "code");
	mkdirSync(code);
	const git = (...args: string[]): string => {
		const run = spawnSync(
			"git",
			[
				"-c",
				"user.name=t",
				"-c",
				"user.email=t@example.invalid",
				"-c",
				"commit.gpgsign=false",
				...args,
			],
			{
				cwd: code,
				env: { PATH: process.env.PATH, HOME: t.m.home, GIT_CONFIG_NOSYSTEM: "1" },
				encoding: "utf8",
			},
		);
		if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
		return run.stdout.trim();
	};
	git("init", "-q", "-b", "main");
	writeFileSync(join(code, "README.md"), "x");
	git("add", "-A");
	git("commit", "-q", "-m", "start");
	git("remote", "add", "origin", "git@github.com:acme/atlas.git");
	const bind = success<BindingResult>(
		await t.m.runWith(
			t.env,
			["project", "bind", "--project", "ATL", "--key", "code", "--json"],
			code,
		),
	);
	expect(bind.data.change).toBe("bound");
	return git("rev-parse", "HEAD");
}

describe("shipfr release create, list and show", () => {
	it("creates planned releases named from the version, and makes the folder only then", async () => {
		const { m, project, json, text } = await atlas();
		expect(readdirSync(join(project, ".shipfr"))).not.toContain("releases");
		expect(await text("release", "list")).toContain("No releases yet");
		const { release } = await json<ReleaseCreate>(
			"release",
			"create",
			"0.12.0",
			"--due",
			"2026-12-20",
		);
		expect(release).toMatchObject({
			id: "release-1",
			version: "0.12.0",
			status: "planned",
			valid: true,
		});
		expect(readdirSync(join(project, ".shipfr", "releases"))).toStrictEqual([
			"release-1-0-12-0.md",
		]);
		expect(readFileSync(join(project, RELEASE_FILE), "utf8")).toMatch(
			/^---\nschema_version: 1\nuid: "[0-9a-f-]+"\nid: "release-1"\nproject_uid: "[0-9a-f-]+"\nversion: "0.12.0"\nstatus: planned\ncreated_at: "[^"]+"\ndue: "2026-12-20"\n---\n$/,
		);
		const taken = failed(await m.run(["release", "create", "0.12.0", "--json"], project));
		expect(taken.error.code).toBe("release.version_taken");
	});
});

describe("shipfr release ship (AC-1, AC-2, AC-5)", () => {
	it("refuses open issues, naming each, then leaves them out and ships without a source when nothing is bound", async () => {
		const { m, project, json, text, issues, release, uid } = await planned();
		const before = issues();
		const planned0 = release();
		const refused = failed(await m.run(["release", "ship", "0.12.0", "--json"], project));
		expect(refused.error.code).toBe("release.open_issues");
		expect(
			((refused.error.details?.issues ?? []) as { id: string }[]).map((i) => i.id),
		).toStrictEqual(["ATL-42"]);
		expect(release()).toBe(planned0);
		expect(issues()).toStrictEqual(before);

		const shipped = await json<ReleaseEdit>("release", "ship", "0.12.0", "--leave-out");
		expect(shipped.ship).toMatchObject({
			shipped: [{ id: "ATL-41" }],
			canceled: [{ id: "ATL-43" }],
			open: [{ id: "ATL-42", result: "changed", moved_to: null }],
			source_from: "none",
		});
		const file = release();
		expect(file).toContain("\nstatus: released\n");
		expect(file).toMatch(/\nreleased_at: "\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ"\n/);
		expect(file).toContain(`\nshipped:\n  - ${await uid("ATL-41")}\n---\n`);
		expect(file).not.toContain("source");
		// Only ATL-42 changed, by its own edit (left out); the ship wrote no issue file.
		const after = issues();
		for (const name of Object.keys(before)) {
			if (name.startsWith("ATL-42-")) {
				expect(after[name]).toContain("\nrelease_uid: null\n");
			} else expect(after[name]).toBe(before[name]);
		}
		const human = await text("release", "show", "0.12.0");
		expect(human).toContain("Status    released");
		expect(human).toMatch(/Shipped \(1\)\n {2}ATL-41/);
		const again = failed(await m.run(["release", "ship", "0.12.0", "--json"], project));
		expect(again.error).toMatchObject({
			code: "release.wrong_status",
			details: { status: "released" },
		});
	});

	it("records the bound checkout's HEAD as the source, or the commit given", async () => {
		const t = await planned();
		const head = await bound(t);
		await t.json<IssueEdit>("issue", "edit", "ATL-42", "--status", "canceled");
		const shipped = await t.json<ReleaseEdit>("release", "ship", "0.12.0");
		expect(shipped.ship?.source_from).toBe("checkout");
		expect(shipped.release.source).toStrictEqual({ repository: "code", commit: head });
		expect(t.release()).toContain(`\nsource:\n  repository: code\n  commit: ${head}\n`);
		const given = "9f2c4e1d0a7b3c5e8f6a1b2c3d4e5f6a7b8c9d0e";
		const later = await t.json<ReleaseEdit>("release", "ship", "0.13.0", "--commit", given);
		expect(later.release.source).toStrictEqual({ repository: "code", commit: given });
		const list = await t.json<ReleaseList>("release", "list");
		expect(list.releases.map((r) => [r.version, r.status, r.shipped_count])).toStrictEqual([
			["0.12.0", "released", 1],
			["0.13.0", "released", 0],
		]);
	});

	it("moves the open issues to another planned release first", async () => {
		const { json, release } = await planned();
		const shipped = await json<ReleaseEdit>(
			"release",
			"ship",
			"0.12.0",
			"--move-open-to",
			"0.13.0",
		);
		expect(shipped.ship?.open).toMatchObject([{ id: "ATL-42", moved_to: "release-2" }]);
		expect(release()).toContain("\nstatus: released\n");
		const later = await json<IssueList>("issue", "list", "--release", "0.13.0");
		expect(later.issues.map((i) => i.id)).toStrictEqual(["ATL-42"]);
		expect(later.release_filter).toMatchObject({ id: "release-2" });
	});
});

describe("a shipped issue reopened and filed again (AC-3, AC-4)", () => {
	it("keeps the release, shows both facts, and a later release leaves the earlier one unchanged", async () => {
		const { m, project, json, text, release } = await planned();
		await json<ReleaseEdit>("release", "ship", "0.12.0", "--leave-out");
		const shipped = release();
		const reopened = await json<IssueEdit>(
			"issue",
			"edit",
			"ATL-41",
			"--status",
			"todo",
			"--reason",
			"The trip page breaks on Safari",
		);
		expect(reopened.reopen?.consequences).toContain("It shipped in 0.12.0; the release keeps it");
		expect(release()).toBe(shipped);
		const shown = await json<IssueShow>("issue", "show", "ATL-41");
		expect(shown.release).toMatchObject({ version: "0.12.0", status: "released" });
		expect(shown.shipped_in?.map((r) => [r.version, r.status])).toStrictEqual([
			["0.12.0", "released"],
		]);
		expect(await text("issue", "show", "ATL-41")).toMatch(/Shipped in +0\.12\.0, reopened\n/);

		const refused = failed(
			await m.run(["issue", "edit", "ATL-41", "--release", "0.12.0", "--json"], project),
		);
		expect(refused.error.code).toBe("release.wrong_status");
		const filed = await json<IssueEdit>("issue", "edit", "ATL-41", "--release", "0.13.0");
		expect(filed.changes.map((c) => c.field)).toStrictEqual(["release_uid"]);
		expect(release()).toBe(shipped);
		const after = await json<IssueShow>("issue", "show", "ATL-41");
		expect(after.release?.version).toBe("0.13.0");
		expect(after.shipped_in?.map((r) => r.version)).toStrictEqual(["0.12.0"]);
		const earlier = await json<ReleaseShow>("release", "show", "0.12.0");
		expect(earlier.shipped.map((s) => s.issue?.id)).toStrictEqual(["ATL-41"]);
		expect(earlier.issues.map((i) => i.id)).toStrictEqual(["ATL-43"]);
	});
});

describe("shipfr release rollback (AC-6)", () => {
	it("records its reason and touches no issue", async () => {
		const { m, project, json, issues, release } = await planned();
		await json<ReleaseEdit>("release", "ship", "0.12.0", "--leave-out");
		const before = issues();
		const usage = await m.run(["release", "rollback", "0.12.0", "--json"], project);
		expect(usage.code).toBe(2);
		const rolled = await json<ReleaseEdit>(
			"release",
			"rollback",
			"0.12.0",
			"--reason",
			"Sign-in broke on Safari",
		);
		expect(rolled.changes.map((c) => c.field)).toStrictEqual([
			"status",
			"rolled_back_at",
			"rollback_reason",
		]);
		expect(release()).toMatch(
			/\nstatus: rolled_back\n[\s\S]*\nrolled_back_at: "[^"]+"\nrollback_reason: "Sign-in broke on Safari"\n---\n$/,
		);
		expect(issues()).toStrictEqual(before);
		const shown = await json<IssueShow>("issue", "show", "ATL-41");
		expect(shown.shipped_in?.map((r) => r.status)).toStrictEqual(["rolled_back"]);
	});
});
