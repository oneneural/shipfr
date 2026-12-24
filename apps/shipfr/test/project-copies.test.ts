import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { link, open, rename, unlink } from "node:fs/promises";
import { basename, join } from "node:path";
import type {
	AddProjectResult,
	DetachCheckoutResult,
	IssueCreate,
	IssueList,
	IssueShow,
	ProjectDetail,
	ReadyList,
	RelocateProjectResult,
} from "@shipfr/contracts";
import type { FileOps } from "@shipfr/store";
import { describe, expect, it } from "vitest";
import { failed, machine, snapshot, success } from "./harness.ts";
import { tilded } from "./tilde.ts";

// SHIP-357.6 (ADR 0034, calls 6 and 7): a copy of a registered project, attached as another checkout of it or forked
// into a new project, through the CLI with the real stores.

const ATLAS_UID = "019b3fa1-2ce8-7000-8000-000000000001";
const DESCRIPTOR = join(".shipfr", "project.md");

type M = ReturnType<typeof machine>;

/** A snapshot's files, without its folders, whose times move when a file is made in them. */
function files(folder: string | Record<string, string>): Record<string, string> {
	const shot = typeof folder === "string" ? snapshot(folder) : folder;
	return Object.fromEntries(Object.entries(shot).filter(([, line]) => /[0-9a-f]{64}$/.test(line)));
}

/** Atlas registered at ~/dev/atlas, and a byte-for-byte copy of it at ~/copy/atlas. */
async function copied(prepare?: (m: M, atlas: string) => Promise<void>) {
	const m = machine();
	const atlas = m.project("atlas");
	expect((await m.run(["project", "add"], atlas)).code).toBe(0);
	await prepare?.(m, atlas);
	const copy = join(m.home, "copy", "atlas");
	cpSync(atlas, copy, { recursive: true });
	return { m, atlas, copy };
}

/** File operations that fail when a file named `name` is put in place, as a write killed at that point. */
function failingAt(name: string): FileOps {
	return {
		open,
		link,
		unlink,
		rename: async (from, to) => {
			if (basename(to) === name) throw Object.assign(new Error("killed"), { code: "EIO" });
			await rename(from, to);
		},
	};
}

describe("attach (ADR 0034, call 6)", () => {
	it("shares the registered checkout's queue from the copy, without Git, until detached", async () => {
		const { m, atlas, copy } = await copied();
		const before = snapshot(copy);

		const attached = await m.run(["project", "add", "--attach", "--json"], copy);
		expect(attached.code, attached.stderr).toBe(0);
		const result = success<AddProjectResult>(attached);
		expect(result.data).toMatchObject({
			outcome: "attached",
			checkout: copy,
			differs: { paths: [], more: 0 },
			project: { uid: ATLAS_UID, path: atlas },
		});
		expect(result.meta.checkout).toBe(copy);
		expect(m.registry()).toStrictEqual({
			schema_version: 1,
			projects: [
				{
					uid: ATLAS_UID,
					path: atlas,
					added_at: "2026-11-29T12:00:00Z",
					checkouts: [{ path: copy, added_at: "2026-11-29T12:00:00Z" }],
				},
			],
		});

		const created = success<IssueCreate>(
			await m.run(["issue", "create", "--title", "From the copy", "--json"], join(copy, "src")),
		);
		expect(created.meta.checkout).toBe(copy);
		expect(readFileSync(join(atlas, created.data.issue.file), "utf8")).toContain("From the copy");
		expect(snapshot(copy)).toStrictEqual(before);
		const listed = await m.run(["issue", "list"], copy);
		expect(listed.stdout.split("\n")[0]).toContain(`(from checkout ${tilded("copy", "atlas")})`);
		expect(listed.stdout).toContain("From the copy");

		const detached = await m.run(["project", "detach", "--json"], copy);
		expect(success<DetachCheckoutResult>(detached).data).toMatchObject({ path: copy });
		expect(m.registry()).toStrictEqual({
			schema_version: 1,
			projects: [{ uid: ATLAS_UID, path: atlas, added_at: "2026-11-29T12:00:00Z" }],
		});
		const after = await m.run(["issue", "list", "--json"], copy);
		expect(failed(after).error).toMatchObject({
			code: "conflict.project_moved",
			hint: "Run `shipfr project add` here to attach this checkout or fork it.",
		});
		expect(snapshot(copy)).toStrictEqual(before);
	});

	it("says what the copy's .shipfr/ holds differently, and relocating there needs a yes", async () => {
		const { m, atlas, copy } = await copied();
		const issue = join(".shipfr", "issues", "ATL-9-write-the-readme.md");
		writeFileSync(join(copy, issue), `${readFileSync(join(copy, issue), "utf8")}Copy only.\n`);

		const attached = await m.run(["project", "add", "--attach"], copy);
		expect(attached.code).toBe(0);
		expect(attached.stdout).toContain("Ignored  1 file in its .shipfr/ that differs");
		expect(attached.stderr).toContain(
			`1 file in this checkout's .shipfr/ differs from the registered checkout's (${atlas})`,
		);

		const registry = readFileSync(m.registryPath);
		const refused = await m.run(["project", "relocate", "--json"], copy);
		expect(failed(refused).error).toMatchObject({
			code: "conflict.checkout_differs",
			details: { differs: { paths: [issue], more: 0 } },
		});
		expect(readFileSync(m.registryPath)).toStrictEqual(registry);

		const moved = await m.run(["project", "relocate", "--accept-differences", "--json"], copy);
		expect(success<RelocateProjectResult>(moved).data).toMatchObject({
			outcome: "relocated",
			previous_path: atlas,
			previous_state: "attached_checkout",
		});
		const shown = success<ProjectDetail>(await m.run(["project", "show", "--json"], atlas));
		expect(shown.data).toMatchObject({ path: copy, checkouts: [{ path: atlas }] });
		expect(shown.meta.checkout).toBe(atlas);
	});
});

describe("fork (ADR 0034, call 7)", () => {
	/** Records of every kind the copy carries: a comment, a Git link, evidence and a milestone. */
	async function records(m: M, atlas: string): Promise<void> {
		const ran = async (args: readonly string[]) => {
			const run = await m.runWith({ SHIPFR_ACTOR: "dana" }, args, atlas);
			expect(run.code, `${args.join(" ")}: ${run.stderr}`).toBe(0);
		};
		await ran(["issue", "comment", "ATL-42", "Looks good."]);
		await ran(["issue", "link", "ATL-42", "--pr", "https://github.com/acme/atlas/pull/812"]);
		await ran(["issue", "create", "--title", "Share a trip", "--ac", "The owner shares it"]);
		await ran(["issue", "evidence", "ATL-44", "--ac", "AC-1", "--passed", "--source", "manual"]);
		await ran(["milestone", "create", "--title", "Email sign-in"]);
		await ran(["issue", "edit", "ATL-42", "--milestone", "m-1"]);
	}

	it("changes only the copy's descriptor, and every carried record is the fork's own", async () => {
		const { m, atlas, copy } = await copied(records);
		const original = snapshot(atlas);
		const carried = snapshot(copy);
		const descriptor = readFileSync(join(copy, DESCRIPTOR), "utf8");

		const forked = await m.run(
			["project", "add", "--fork", "--name", "Atlas fork", "--json"],
			copy,
		);
		expect(forked.code, forked.stderr).toBe(0);
		const value = success<AddProjectResult>(forked).data;
		expect(value).toMatchObject({
			outcome: "forked",
			forked_from: { uid: ATLAS_UID, at: "2026-11-29T12:00:00Z" },
			project: { key: "ATL", name: "Atlas fork", path: copy },
		});
		const uid = value.project.uid;
		expect(uid).not.toBe(ATLAS_UID);

		// One edit to the descriptor: uid, forked_from after it, and the name; every other byte kept.
		expect(readFileSync(join(copy, DESCRIPTOR), "utf8")).toBe(
			descriptor
				.replace(
					`uid: "${ATLAS_UID}"\n`,
					`uid: "${uid}"\nforked_from:\n  - uid: "${ATLAS_UID}"\n    at: "2026-11-29T12:00:00Z"\n`,
				)
				.replace(/^name: .*$/m, 'name: "Atlas fork"'),
		);
		const { [`./${DESCRIPTOR}`]: _old, ...rest } = files(carried);
		const { [`./${DESCRIPTOR}`]: _new, ...now } = files(copy);
		expect(_new).not.toBe(_old);
		expect(now).toStrictEqual(rest);
		expect(snapshot(atlas)).toStrictEqual(original);

		// Every carried record reads as the fork's own, by the fork's path or UID.
		const list = success<IssueList>(await m.run(["issue", "list", "--json"], copy));
		expect(list.data.project.uid).toBe(uid);
		expect(list.data.issues).toHaveLength(6);
		expect(JSON.stringify(list)).not.toContain("validation.project_mismatch");
		const shown = success<IssueShow>(
			await m.run(["issue", "show", "ATL-42", "--project", uid, "--json"], m.home),
		);
		expect(shown.data.issue.diagnostics.map((d) => d.code)).not.toContain(
			"validation.project_mismatch",
		);
		expect(shown.data.milestone).toMatchObject({ id: "m-1", resolved: true });
		for (const args of [
			["issue", "comments", "ATL-42"],
			["issue", "links", "ATL-42"],
			["issue", "evidence", "ATL-44"],
			["milestone", "list"],
		]) {
			const run = await m.run([...args, "--json"], copy);
			expect(run.code, `${args.join(" ")}: ${run.stderr}`).toBe(0);
			expect(run.stdout, args.join(" ")).not.toContain("validation.project_mismatch");
		}
		const comments = await m.run(["issue", "comments", "ATL-42"], copy);
		expect(comments.stdout).toContain("Looks good.");

		// The key is shared: --project ATL is ambiguous, and new records get the fork's UID.
		const ambiguous = await m.run(["issue", "list", "--project", "ATL", "--json"], m.home);
		expect(failed(ambiguous).error.code).toBe("scope.ambiguous");
		const created = success<IssueCreate>(
			await m.run(["issue", "create", "--title", "Fork only", "--json"], copy),
		);
		expect(readFileSync(join(copy, created.data.issue.file), "utf8")).toContain(
			`project_uid: "${uid}"`,
		);
		expect(snapshot(atlas)).toStrictEqual(original);
	});

	it("takes a mapping naming the fork's uid as its own, and one naming the original as the original's (ADR 0037, C6)", async () => {
		const { m, atlas, copy } = await copied();
		const forked = success<AddProjectResult>(
			await m.run(["project", "add", "--fork", "--json"], copy),
		).data;
		const fork = forked.project.uid;
		// A carried issue, by hand: it waits on the original's ATL-31 and on the fork's own ATL-41, both by mapping.
		const atl43 = join(copy, ".shipfr", "issues", "ATL-43-show-trip-dates-in-the-header.md");
		writeFileSync(
			atl43,
			readFileSync(atl43, "utf8").replace(
				"status: todo\n",
				[
					"status: todo",
					"blocked_by:",
					`  - project_uid: "${ATLAS_UID}"`,
					'    issue_uid: "019b3fa1-2ce8-7000-8000-000000000031"',
					`  - project_uid: "${fork}"`,
					'    issue_uid: "019b3fa1-2ce8-7000-8000-000000000041"',
					"",
				].join("\n"),
			),
		);
		// ATL-31 is done in the original only; in the fork it is still in progress.
		const atl31 = join(atlas, ".shipfr", "issues", "ATL-31-design-the-session-flow.md");
		writeFileSync(
			atl31,
			readFileSync(atl31, "utf8").replace("status: in_progress", "status: done"),
		);

		const shown = success<IssueShow>(await m.run(["issue", "show", "ATL-43", "--json"], copy)).data;
		expect(shown.issue.diagnostics).toStrictEqual([]);
		expect(shown.issue.blocked_by).toStrictEqual(["019b3fa1-2ce8-7000-8000-000000000041"]);
		expect(shown.issue.cross_project_blocked_by).toStrictEqual([
			{ project_uid: ATLAS_UID, issue_uid: "019b3fa1-2ce8-7000-8000-000000000031" },
		]);
		expect(shown.blockers.map((b) => [b.id, b.project_uid ?? fork, b.status])).toStrictEqual([
			["ATL-31", ATLAS_UID, "done"],
			["ATL-41", fork, "done"],
		]);
		const ready = success<ReadyList>(await m.run(["issue", "ready", "--json"], copy)).data;
		expect(ready.issues.map((row) => row.id)).toContain("ATL-43");
		const human = await m.run(["issue", "show", "ATL-43"], copy);
		expect(human.code, human.stderr).toBe(0);
		expect(human.stdout).toContain("ATL-31");
		expect(human.stdout).toContain("ATL-41");
	});

	it("refuses a malformed descriptor, writing nothing", async () => {
		const { m, copy } = await copied();
		const path = join(copy, DESCRIPTOR);
		writeFileSync(
			path,
			readFileSync(path, "utf8").replace(/^uid: .*$/m, (line) => `${line}\nforked_from: 7`),
		);
		const registry = readFileSync(m.registryPath);
		const before = snapshot(copy);
		const malformed = await m.run(["project", "add", "--fork", "--json"], copy);
		expect(failed(malformed).error).toMatchObject({ code: "validation.failed" });
		expect(snapshot(copy)).toStrictEqual(before);
		expect(readFileSync(m.registryPath)).toStrictEqual(registry);
	});

	it("forks a copy whose forked_from is an empty list, the list in its place", async () => {
		const { m, atlas, copy } = await copied();
		const original = snapshot(atlas);
		const path = join(copy, DESCRIPTOR);
		writeFileSync(
			path,
			readFileSync(path, "utf8").replace(/^uid: .*$/m, (line) => `${line}\nforked_from: []`),
		);
		const descriptor = readFileSync(path, "utf8");
		const forked = await m.run(["project", "add", "--fork", "--json"], copy);
		expect(forked.code, forked.stderr).toBe(0);
		const value = success<AddProjectResult>(forked).data;
		expect(value).toMatchObject({
			outcome: "forked",
			project: { forked_from: [{ uid: ATLAS_UID, at: "2026-11-29T12:00:00Z" }] },
		});
		expect(readFileSync(path, "utf8")).toBe(
			descriptor
				.replace(`uid: "${ATLAS_UID}"`, `uid: "${value.project.uid}"`)
				.replace(
					"forked_from: []\n",
					`forked_from:\n  - uid: "${ATLAS_UID}"\n    at: "2026-11-29T12:00:00Z"\n`,
				),
		);
		expect(snapshot(atlas)).toStrictEqual(original);
		const created = success<IssueCreate>(
			await m.run(["issue", "create", "--title", "In the fork", "--json"], copy),
		);
		expect(readFileSync(join(copy, created.data.issue.file), "utf8")).toContain(
			`project_uid: "${value.project.uid}"`,
		);
	});

	it("takes an empty forked_from as none: the project reads and writes as one never forked", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		const path = join(atlas, DESCRIPTOR);
		writeFileSync(
			path,
			readFileSync(path, "utf8").replace(/^uid: .*$/m, (line) => `${line}\nforked_from: []`),
		);
		expect((await m.run(["project", "add"], atlas)).code).toBe(0);
		const shown = success<ProjectDetail>(await m.run(["project", "show", "--json"], atlas));
		expect(shown.data).not.toHaveProperty("forked_from");
		const created = success<IssueCreate>(
			await m.run(["issue", "create", "--title", "Goes on", "--json"], atlas),
		);
		expect(readFileSync(join(atlas, created.data.issue.file), "utf8")).toContain("Goes on");
		expect(readFileSync(path, "utf8")).toContain("\nforked_from: []\n");
	});

	it("settles a fork killed before its descriptor was in place, and asks again", async () => {
		const { m, atlas, copy } = await copied();
		const original = snapshot(atlas);
		const before = files(snapshot(copy));
		const registry = readFileSync(m.registryPath);
		const killed = await m.run(
			["project", "add", "--fork", "--json"],
			copy,
			failingAt("project.md"),
		);
		expect(killed.code).not.toBe(0);
		expect(readFileSync(join(copy, DESCRIPTOR))).toStrictEqual(
			readFileSync(join(m.home, "dev", "atlas", DESCRIPTOR)),
		);

		const asked = await m.run(["project", "add", "--json"], copy);
		expect(failed(asked).error.code).toBe("project.copy_found");
		// Every file as it was; only the folder's time moved, with the temporary file made and removed.
		expect(files(copy)).toStrictEqual(before);
		expect(readFileSync(m.registryPath)).toStrictEqual(registry);
		const forked = await m.run(["project", "add", "--fork", "--json"], copy);
		expect(success<AddProjectResult>(forked).data.outcome).toBe("forked");
		expect(snapshot(atlas)).toStrictEqual(original);
	});
});
