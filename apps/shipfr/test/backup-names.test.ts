import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { BackupCreated, BackupRestored } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { BACKUP_NAME_CASES } from "../../../test/backup-names.ts";
import { skipped } from "../../../test/skips.ts";
import { failed, machine, success } from "./harness.ts";

// SHIP-493: a backup that reports success restores. A name a restore refuses is left out of the backup and named under
// Skipped, so one file with an unusual name never makes the whole backup useless. Each name goes through the real
// commands: a backup on one machine, a restore on another.

const WINDOWS =
	process.platform === "win32" ? "Windows can't hold a file by most of these names" : undefined;

/** A project folder `name` on a machine, with a page at each of `paths` in its mounted docs/. */
async function project(name: string, paths: readonly string[]) {
	const m = machine();
	const root = join(m.home, name);
	mkdirSync(join(root, "docs"), { recursive: true });
	expect((await m.run(["project", "add", "--init", "--key", "ATL"], root)).code).toBe(0);
	for (const path of ["docs/beside.md", ...paths]) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), `# ${JSON.stringify(path.slice(0, 60))}\n`);
	}
	expect((await m.run(["issue", "create", "--title", "One"], root)).code).toBe(0);
	const mounted = await m.run(["doc", "mount", "docs"], root);
	expect(mounted.code, mounted.stderr).toBe(0);
	return { m, root, zip: join(m.home, "b.zip") };
}

describe.skipIf(WINDOWS !== undefined)(
	skipped("a backup and the names a restore refuses", WINDOWS),
	() => {
		it.each(BACKUP_NAME_CASES)("$title: what is backed up restores", async ({ path, problem }) => {
			const { m, root, zip } = await project("atlas", [path]);
			const dry = success<BackupCreated>(
				await m.run(["backup", "create", "--dry-run", "--json"], root),
			);
			const made = success<BackupCreated>(
				await m.run(["backup", "create", "--output", zip, "--json"], root),
			);
			const skip =
				problem === "name_too_long"
					? { path, reason: problem }
					: { path, reason: "name_not_restorable", problem };
			expect(made.data.skipped).toStrictEqual(problem === null ? [] : [skip]);
			expect(dry.data.skipped).toStrictEqual(made.data.skipped);

			const there = machine();
			const into = join(there.home, "new");
			const restored = success<BackupRestored>(
				await there.run(["backup", "restore", zip, "--into", into, "--json"], there.home),
			);
			expect(restored.ok).toBe(true);
			expect(existsSync(join(into, "docs", "beside.md"))).toBe(true);
			expect(existsSync(join(into, path))).toBe(problem === null);
			if (problem === null)
				expect(readFileSync(join(into, path))).toStrictEqual(readFileSync(join(root, path)));
			expect(readdirSync(join(into, ".shipfr", "issues"))).toHaveLength(1);
		});

		it("leaves out an empty mounted folder with such a name, and the text says what is wrong, escaped", async () => {
			const { m, root, zip } = await project("atlas", ["docs/a\tb.md"]);
			for (const folder of ["git~1", "no\ufefftes"]) {
				mkdirSync(join(root, folder));
				expect((await m.run(["doc", "mount", folder], root)).code).toBe(0);
			}
			const made = await m.run(["backup", "create", "--output", zip], root);
			expect(made.code, made.stderr).toBe(0);
			expect(made.stdout).toMatch(
				/docs\/a\\u0009b\.md +its name can't be restored: it has a control/,
			);
			expect(made.stdout).toMatch(
				/git~1 +its name can't be restored: it is in a folder that can be/,
			);
			expect(made.stdout).toMatch(/no\\ufefftes +its name can't be restored: it has a byte order/);
			const there = machine();
			const into = join(there.home, "new");
			const restored = await there.run(["backup", "restore", zip, "--into", into]);
			expect(restored.code, restored.stderr).toBe(0);
		});

		it.each(["shipfr-backup", "Shipfr-Backup", "git~1", "at:las b", "at\\las"])(
			"restores a project whose own folder is named %j",
			async (name) => {
				const { m, root, zip } = await project(name, []);
				const made = await m.run(["backup", "create", "--output", zip], root);
				expect(made.code, made.stderr).toBe(0);
				const there = machine();
				const restored = await there.run([
					"backup",
					"restore",
					zip,
					"--into",
					join(there.home, "new"),
				]);
				expect(restored.code, restored.stderr).toBe(0);
			},
		);

		it.each(["p:atlas", "at\tlas"])(
			"refuses a project folder named %j before anything is written, and backs it up once renamed",
			async (name) => {
				const { m, root, zip } = await project(name, []);
				for (const args of [["--dry-run"], ["--output", zip], []]) {
					const refused = failed(await m.run(["backup", "create", ...args, "--json"], root));
					expect(refused.error).toMatchObject({
						code: "invalid_input",
						hint: expect.stringContaining("shipfr project relocate"),
						details: { path: root },
					});
				}
				expect(existsSync(zip)).toBe(false);
				expect(existsSync(join(m.data, "backups"))).toBe(false);
				const renamed = join(m.home, "atlas");
				renameSync(root, renamed);
				expect((await m.run(["project", "relocate"], renamed)).code).toBe(0);
				expect((await m.run(["backup", "create", "--output", zip], renamed)).code).toBe(0);
				const there = machine();
				const into = join(there.home, "new");
				expect((await there.run(["backup", "restore", zip, "--into", into])).code).toBe(0);
			},
		);
	},
);
