import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import type { ArchiveExport, ExportManifest } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { failed, machine, snapshot, success } from "./harness.ts";

// SHIP-315.2, ADR 0025: `shipfr export archive` writes a project's files as they are, with a manifest, to a zip that
// standard tools unpack; unpacked on another machine and added with `shipfr project add`, it gives the same issues,
// documents and revisions. It writes nothing in the project, never replaces a file and refuses an unavailable project.

type M = ReturnType<typeof machine>;

const UNZIP = spawnSync("unzip", ["-v"], { stdio: "ignore" }).error === undefined;

async function ok(m: M, args: readonly string[], cwd?: string): Promise<string> {
	const run = await m.run(args, cwd);
	expect(run.code, `${args.join(" ")}\n${run.stderr}`).toBe(0);
	return run.stdout;
}

/** ATL in the home: issues, a milestone, a comment, a decision, a guide with an image, and a link out of the mount (`link`). */
async function atlas(m: M, link = true): Promise<string> {
	await ok(m, ["project", "create", "ATL", "--name", "Atlas"]);
	const root = join(m.home, "ShipFR", "atlas");
	writeFileSync(join(root, "docs", "guide.md"), "# Guide\n\n![flow](flow.png)\n");
	writeFileSync(
		join(root, "docs", "flow.png"),
		Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"),
	);
	writeFileSync(join(root, "docs", "notes.txt"), "not a document");
	if (link) {
		writeFileSync(join(m.home, "secret.md"), "# Not the project's\n");
		symlinkSync(join(m.home, "secret.md"), join(root, "docs", "secret.md"));
	}
	const p = ["--project", "ATL"];
	await ok(m, ["milestone", "create", ...p, "--title", "Email sign-in"]);
	await ok(m, ["doc", "create", "decisions", ...p, "--series", "decision", "--title", "Use links"]);
	await ok(m, [
		"issue",
		"create",
		...p,
		"--title",
		"Sign in with email",
		"--ac",
		"A link signs you in",
	]);
	await ok(m, ["issue", "create", ...p, "--title", "Café ünïcode"]);
	await ok(m, ["issue", "edit", "ATL-1", ...p, "--milestone", "m-1", "--add-doc", "docs/guide.md"]);
	await ok(m, ["issue", "comment", "ATL-1", "Blocked on mail.", ...p, "--actor", "dana"]);
	return root;
}

/** Every file under `root`, by path relative to it, with its SHA-256. */
function files(root: string, under: string): Record<string, string> {
	const result: Record<string, string> = {};
	const walk = (folder: string): void => {
		for (const entry of readdirSync(folder, { withFileTypes: true })) {
			const path = join(folder, entry.name);
			if (entry.isDirectory()) walk(path);
			else if (entry.isFile())
				result[relative(root, path)] = createHash("sha256")
					.update(readFileSync(path))
					.digest("hex");
		}
	};
	walk(join(root, under));
	return result;
}

/** What a reader sees of the project: issues with their UIDs and revisions, documents, milestones and comments. */
async function view(m: M, cwd: string): Promise<unknown> {
	const json = async (args: readonly string[]): Promise<unknown> =>
		success<unknown>(await m.run([...args, "--json"], cwd)).data;
	const issues = (await json(["issue", "list"])) as { issues: { id: string }[] };
	return {
		issues,
		shows: await Promise.all(issues.issues.map((issue) => json(["issue", "show", issue.id]))),
		docs: await json(["doc", "list"]),
		milestones: await json(["milestone", "list"]),
	};
}

describe("shipfr export archive", () => {
	it.skipIf(!UNZIP)(
		"writes the project's files and a manifest; unzipped elsewhere and added, it is the same project (AC-1 to AC-3)",
		async () => {
			const m = machine();
			const root = await atlas(m, false);
			// A time ShipFR shows as the next second, :57.000, is that second in the archive too (SHIP-398).
			const issues = join(root, ".shipfr", "issues");
			const issue = readdirSync(issues).find((name) => name.startsWith("ATL-1-")) ?? "";
			const at = Date.UTC(2026, 11, 12, 17, 1, 56) / 1000 + 0.9996;
			utimesSync(join(issues, issue), at, at);
			const before = snapshot(root);
			const target = join(m.root, "atlas.zip");

			const run = await m.run([
				"export",
				"archive",
				"--project",
				"ATL",
				"--output",
				target,
				"--json",
			]);
			expect(run.code, run.stderr).toBe(0);
			expect(snapshot(root)).toStrictEqual(before);
			const result = success<ArchiveExport>(run).data;
			expect(result).toMatchObject({
				output: target,
				root: "atlas",
				project: { key: "ATL", name: "Atlas", path: root },
				skipped: [],
				bytes: readFileSync(target).length,
			});
			expect(Object.fromEntries(result.counts.map((c) => [c.role, c.files]))).toMatchObject({
				descriptor: 1,
				issue: 2,
				milestone: 1,
				comment: 1,
				document: 2,
				image: 1,
			});

			// Standard tools open it: unzip checks every entry, and unpacks it under one folder.
			expect(execFileSync("unzip", ["-tq", target], { encoding: "utf8" })).toContain(
				"No errors detected",
			);
			const m2 = machine();
			const elsewhere = m2.folder("restored");
			execFileSync("unzip", ["-q", target, "-d", elsewhere]);
			const unpacked = join(elsewhere, "atlas");
			expect(readdirSync(elsewhere)).toEqual(["atlas"]);

			// The manifest lists every file with its size and SHA-256, and every file is the original's bytes.
			const manifest = JSON.parse(
				readFileSync(join(unpacked, "shipfr-export.json"), "utf8"),
			) as ExportManifest;
			expect(manifest).toMatchObject({
				shipfr_export: 1,
				format: "archive",
				project: { uid: result.project.uid, key: "ATL", name: "Atlas" },
				root: "atlas",
				revision: result.revision,
			});
			expect(manifest.shipfr_version).toMatch(/^\d+\.\d+\.\d+/);
			const original = {
				...files(root, ".shipfr"),
				...files(root, "docs"),
				...files(root, "decisions"),
			};
			delete original["docs/notes.txt"];
			expect(Object.fromEntries(manifest.files.map((f) => [f.path, f.sha256]))).toStrictEqual(
				original,
			);
			const restored = files(unpacked, ".");
			delete restored["shipfr-export.json"];
			expect(restored).toStrictEqual(original);
			for (const file of manifest.files) {
				expect(readFileSync(join(unpacked, file.path)).length).toBe(file.size);
			}
			expect(JSON.stringify(manifest)).not.toContain(m.home);

			// Added on the other machine, it reads as the same project.
			const added = await m2.run(["project", "add", "--json"], unpacked);
			expect(added.code, added.stderr).toBe(0);
			expect(added.stdout).toContain(result.project.uid);
			// A zip keeps modification times to the second (ADR 0025), so times are compared to the second.
			const seconds = (text: string): string => text.replace(/(T\d{2}:\d{2}:\d{2})\.\d+Z/g, "$1Z");
			const theirs = seconds(
				JSON.stringify(await view(m2, unpacked)).replaceAll(unpacked, "<root>"),
			);
			const ours = seconds(JSON.stringify(await view(m, root)).replaceAll(root, "<root>"));
			expect(JSON.parse(theirs)).toStrictEqual(JSON.parse(ours));
		},
	);

	it("prints what it wrote and how to unpack it, and gives the same bytes twice", async () => {
		const m = machine();
		const root = await atlas(m);
		const run = await m.run(["export", "archive"], root);
		expect(run.code, run.stderr).toBe(0);
		expect(run.stdout).toContain(
			`Exported ATL  Atlas to ${join("~", "ShipFR", "atlas", "atlas.zip")}: 2 issues, 1 milestone`,
		);
		expect(run.stdout).toContain("docs/secret.md  a symbolic link, not followed");
		expect(run.stdout).toContain("unzip atlas.zip && cd atlas && shipfr project add");
		const first = readFileSync(join(root, "atlas.zip"));
		await ok(m, ["export", "archive", "--output", "../again.zip"], root);
		expect(readFileSync(join(m.home, "ShipFR", "again.zip"))).toEqual(first);
	});

	it("never replaces an existing file (AC-4)", async () => {
		const m = machine();
		const root = await atlas(m);
		const target = join(m.root, "atlas.zip");
		writeFileSync(target, "mine");
		const run = await m.run([
			"export",
			"archive",
			"--project",
			"ATL",
			"--output",
			target,
			"--json",
		]);
		expect(run.code).toBe(4);
		expect(failed(run).error).toMatchObject({ code: "export.exists", details: { path: target } });
		expect(readFileSync(target, "utf8")).toBe("mine");
		expect(readdirSync(m.root).filter((name) => name.includes("atlas.zip"))).toEqual(["atlas.zip"]);
		expect(existsSync(join(root, "atlas.zip"))).toBe(false);
	});

	it("refuses an unavailable project, writing nothing (AC-4)", async () => {
		const m = machine();
		const root = await atlas(m);
		const uid = success<{ uid: string }>(await m.run(["project", "show", "ATL", "--json"])).data
			.uid;
		renameSync(root, `${root}-moved`);
		const target = join(m.root, "atlas.zip");
		const run = await m.run(["export", "archive", "--project", uid, "--output", target, "--json"]);
		expect(run.code).toBe(6);
		expect(failed(run).error.code).toBe("project.unavailable");
		expect(readdirSync(m.root).some((name) => name.includes("atlas.zip"))).toBe(false);
	});

	it("refuses a target inside .shipfr, and a folder that isn't there (AC-4)", async () => {
		const m = machine();
		const root = await atlas(m);
		const inside = await m.run(
			["export", "archive", "--output", ".shipfr/atlas.zip", "--json"],
			root,
		);
		expect(inside.code).toBe(2);
		expect(failed(inside).error.code).toBe("invalid_input");
		expect(readdirSync(join(root, ".shipfr")).some((name) => name.includes("atlas.zip"))).toBe(
			false,
		);
		mkdirSync(join(m.root, "out"));
		const missing = await m.run(
			["export", "archive", "--output", join(m.root, "nowhere", "atlas.zip"), "--json"],
			root,
		);
		expect(missing.code).toBe(6);
		expect(failed(missing).error.code).toBe("io.failure");
	});
});
