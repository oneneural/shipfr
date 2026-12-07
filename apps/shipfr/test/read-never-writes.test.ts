import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { machine, snapshot } from "./harness.ts";
import { serviceFiles, shipfr, startLogged, startService } from "./service-harness.ts";

// SHIP-45: read commands never change a byte or an mtime, in a project or in the data folder, even when they fail.
// Issue commands run against Atlas (valid issues) and Messy (every problem v1 reports) from every folder. One
// exception (SHIP-300.3): issue show and the context pack bring the search index's rows for the issue files they read
// up to date, so they may write index.sqlite (only it, and only while a row is missing or stale).
const READS: readonly (readonly string[])[] = [
	["project", "list"],
	["project", "show"],
	["project", "show", "--project", "ATL"],
	["project", "show", "--project", "INV"],
	["project", "show", "--project", "NOPE"],
	["project", "show", "dev/invalid"],
	["project", "show", "dev/newer"],
	["project", "show", "dev/plain"],
	["workspace"],
	["issue", "list"],
	["issue", "list", "--status", "in_progress,review"],
	["issue", "list", "--status", "nope"],
	["issue", "list", "--project", "MSY"],
	// SHIP-273.3: ready work reads the issues and the live claims, and never creates runtime.sqlite.
	["issue", "ready"],
	// ADR 0031: the live claims across projects read runtime.sqlite only, never creating it.
	["claim", "list"],
	["claim", "list", "--all"],
	["claim", "list", "--all", "--json"],
	["issue", "ready", "--project", "MSY"],
	["issue", "ready", "--limit", "1", "--json"],
	// SHIP-273.4: next without --claim only looks.
	["issue", "next"],
	["next", "--json"],
	["next", "--project", "MSY"],
	["issue", "show", "ATL-42"],
	["issue", "show", "019b3fa1-2ce8-7000-8000-000000000031"],
	["issue", "show", "MSY-2", "--project", "MSY"],
	["issue", "show", "MSY-4", "--project", "MSY"],
	["issue", "show", "MSY-9", "--project", "MSY"],
	["issue", "show", "MSY-11", "--project", "MSY"],
	["issue", "show", "MSY-50", "--project", "MSY"],
	["issue", "show", "ATL-404"],
	["issue", "show", "nope"],
	["context", "ATL-42"],
	["issue", "context", "ATL-42", "--budget", "2048"],
	["context", "MSY-2", "--project", "MSY", "--format", "json"],
	["context", "ATL-404"],
	// SHIP-13.2: documents are read where they are, refused or not.
	["doc", "list"],
	["doc", "list", "--mount", "docs"],
	["doc", "list", "--mount", "nope"],
	["doc", "show", "docs/guide.md"],
	["doc", "show", "docs/Guide.md"],
	["doc", "show", "../secret.md"],
	["doc", "show", "docs/big.md"],
	["doc", "show", "docs/leak.md"],
	["doc", "show", "docs/nope.md"],
	// SHIP-13.4: links are resolved, and reverse links read from the index and the issue files, without a write.
	["issue", "show", "ATL-43"],
	["issue", "show", "ATL-43", "--json"],
	["doc", "show", "docs/guide.md", "--json"],
	// SHIP-13.3: the index is only inspected, missing, built or not ShipFR's.
	["index", "status"],
	["index", "status", "--project", "ATL"],
	["index", "status", "--project", "NOPE"],
];

/** The reads that may write index.sqlite, and nothing else (SHIP-300.3). */
const INDEXED = READS.filter(
	([command, sub]) =>
		command === "context" || (command === "issue" && (sub === "show" || sub === "context")),
);

/** The paths of `root` that differ between two snapshots: changed, added or gone. */
function changedPaths(before: Record<string, string>, after: Record<string, string>): string[] {
	return [...new Set([...Object.keys(before), ...Object.keys(after)])]
		.filter((path) => before[path] !== after[path])
		.sort();
}

/** What issue show and the context pack may change: the index, and the data folder it is in. */
const INDEX_ONLY = ["./shipfr-data", "./shipfr-data/index.sqlite"];

/** Mounts documentation in Atlas through its descriptor, as `doc mount` would, with files the reads must leave alone. */
function withDocs(atlas: string, home: string): void {
	const path = join(atlas, ".shipfr", "project.md");
	writeFileSync(
		path,
		readFileSync(path, "utf8").replace(
			'    team: "platform"\n---',
			'    team: "platform"\ndocumentation:\n  - key: docs\n    path: docs\n  - key: gone\n    path: gone\n---',
		),
	);
	mkdirSync(join(atlas, "docs"));
	writeFileSync(join(atlas, "docs", "guide.md"), "# Guide\n");
	// ATL-43 links the guide, a missing document and a path refused by its form (SHIP-13.4).
	const issue = join(atlas, ".shipfr", "issues", "ATL-43-show-trip-dates-in-the-header.md");
	writeFileSync(
		issue,
		readFileSync(issue, "utf8").replace(
			'created_at: "2026-11-29T10:06:00Z"\n',
			'created_at: "2026-11-29T10:06:00Z"\ndocuments:\n  - docs/guide.md\n  - docs/gone.md\n  - ../secret.md\n',
		),
	);
	writeFileSync(join(atlas, "docs", "big.md"), "#".repeat(1024 * 1024 + 1));
	writeFileSync(join(home, "secret.md"), "# Secret\n");
	symlinkSync(join(home, "secret.md"), join(atlas, "docs", "leak.md"));
}

describe("read commands never write", () => {
	it("leave every project and the data folder exactly as they were", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		withDocs(atlas, m.home);
		const invalid = m.project("invalid");
		const newer = m.project("newer");
		const plain = m.project("plain");
		const gone = m.project("atlas", "gone");
		const messy = m.project("messy");
		// A copy of a registered project, and a project registered at the gone path that now lives elsewhere.
		const copy = m.project("atlas", "atlas-copy");
		const moved = m.project("atlas", "moved");
		const movedDescriptor = join(moved, ".shipfr", "project.md");
		writeFileSync(
			movedDescriptor,
			readFileSync(movedDescriptor, "utf8").replace("000000000001", "000000000009"),
		);
		symlinkSync(
			join(atlas, "src", "trips.txt"),
			join(messy, ".shipfr", "issues", "MSY-50-link.md"),
		);
		await m.run(["project", "add"], atlas);
		await m.run(["project", "add"], messy);
		writeFileSync(
			m.registryPath,
			JSON.stringify({
				schema_version: 1,
				projects: [
					...(m.registry() as { projects: unknown[] }).projects,
					{
						uid: "019b3fa1-2ce8-7000-8000-000000000003",
						path: invalid,
						added_at: "2026-11-01T00:00:00Z",
					},
					{
						uid: "019b3fa1-2ce8-7000-8000-000000000004",
						path: newer,
						added_at: "2026-11-01T00:00:00Z",
					},
					{
						uid: "019b3fa1-2ce8-7000-8000-000000000009",
						path: gone,
						added_at: "2026-11-01T00:00:00Z",
					},
				],
			}),
		);
		rmSync(gone, { recursive: true });
		const before = snapshot(m.home);

		const codes: number[] = [];
		const folders = [atlas, join(atlas, "src"), messy, invalid, newer, plain, copy, moved, m.home];
		for (const cwd of folders) {
			for (const args of READS) {
				codes.push((await m.run(args, cwd)).code, (await m.run([...args, "--json"], cwd)).code);
			}
		}

		const after = snapshot(m.home);
		expect(changedPaths(before, after)).toStrictEqual(INDEX_ONLY);
		// The runs include successes and failures (bad input, not found, ambiguous), so every path is covered.
		expect(new Set(codes)).toStrictEqual(new Set([0, 2, 3, 4]));
		// Once the rows are current, they write nothing at all.
		for (const cwd of folders) for (const args of INDEXED) await m.run(args, cwd);
		expect(snapshot(m.home)).toStrictEqual(after);
	});

	it("never create the data folder, the registry or a lock", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		withDocs(atlas, m.home);
		const before = snapshot(m.home);
		for (const args of READS) {
			await m.run(args, atlas);
			await m.run([...args, "--json"], atlas);
		}
		expect(snapshot(m.home)).toStrictEqual(before);
		expect(snapshot(m.data)).toStrictEqual({});
	});

	it("index status and doc show leave a fully built index.sqlite as it was, in-process and through the service (SHIP-13.3, SHIP-13.4)", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		withDocs(atlas, m.home);
		await m.run(["project", "add"], atlas);
		await m.run(["search", "guide", "--all"], atlas);
		expect(readFileSync(join(m.data, "index.sqlite")).length).toBeGreaterThan(0);
		writeFileSync(join(atlas, "docs", "guide.md"), "# Guide, changed\n");
		const before = snapshot(m.home);
		for (const args of [
			["index", "status"],
			["index", "status", "--project", "ATL"],
			["doc", "show", "docs/guide.md"],
		]) {
			await m.run(args, atlas);
			await m.run([...args, "--json"], atlas);
		}
		expect(snapshot(m.home)).toStrictEqual(before);

		await startService(m);
		const index = join(m.data, "index.sqlite");
		const indexBefore = snapshot(index);
		const project = snapshot(atlas);
		for (const args of [
			["index", "status"],
			["index", "status", "--json"],
			["doc", "show", "docs/guide.md", "--json"],
		]) {
			expect(shipfr(args, atlas, m).code).toBe(0);
		}
		expect(snapshot(index)).toStrictEqual(indexBefore);
		expect(snapshot(atlas)).toStrictEqual(project);
	});

	it("search writes only index.sqlite: no project byte, no registry, no runtime store (SHIP-13.3)", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		withDocs(atlas, m.home);
		await m.run(["project", "add"], atlas);
		const before = snapshot(m.home);
		for (const args of [
			["search", "guide"],
			["search", "ATL-42", "--all"],
			["search", "nothing", "--json"],
		]) {
			expect((await m.run(args, atlas)).code).toBe(0);
		}
		const after = snapshot(m.home);
		const changed = Object.keys(after).filter((path) => after[path] !== before[path]);
		expect(changed.sort()).toStrictEqual(["./shipfr-data", "./shipfr-data/index.sqlite"]);
	});

	it("leave everything as it was when they go through a running service, or meet a stale one", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		withDocs(atlas, m.home);
		const messy = m.project("messy");
		await m.run(["project", "add"], atlas);
		await m.run(["project", "add"], messy);
		const service = await startService(m);
		// Its start lines reach service.log just after it answers: the snapshot comes after them.
		await startLogged(m, service);
		const reads = [...READS, ["service", "status"]];
		// Issue show and the context pack bring the index's rows up to date first (SHIP-300.3): only the index changes.
		const unindexed = snapshot(m.home);
		for (const cwd of [atlas, messy, m.home]) for (const args of INDEXED) await m.run(args, cwd);
		expect(
			changedPaths(unindexed, snapshot(m.home)).filter((path) => !path.includes("/service/")),
		).toStrictEqual(INDEX_ONLY);

		let before = snapshot(m.home);
		for (const cwd of [atlas, messy, m.home]) {
			for (const args of reads) {
				await m.run(args, cwd);
				await m.run([...args, "--json"], cwd);
			}
		}
		expect(snapshot(m.home)).toStrictEqual(before);
		const status = JSON.parse(shipfr(["service", "status", "--json"], atlas, m).stdout).data;
		expect(status.requests).toBeGreaterThan(reads.length * 6 - 10);

		// Killed: its record and lock stay behind, and reads (service status too) leave them alone.
		process.kill(service.pid, "SIGKILL");
		while (shipfr(["service", "status", "--json"], atlas, m).stdout.includes('"running": true')) {
			await new Promise((resolve) => setTimeout(resolve, 25));
		}
		const files = serviceFiles(m);
		before = snapshot(m.home);
		expect(Object.keys(before)).toContain(`./shipfr-data/service/service.json`);
		for (const args of reads) {
			await m.run(args, atlas);
			await m.run([...args, "--json"], atlas);
		}
		expect(snapshot(m.home)).toStrictEqual(before);
		expect(files.read()?.pid).toBe(service.pid);
	});
});
