import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { DiagnosticsBundle, Envelope, HealthCheck, HealthReport } from "@shipfr/contracts";
import { nodeFolderGuard, protectArguments } from "@shipfr/store";
import { describe, expect, it } from "vitest";
import { skipped } from "../../../test/skips.ts";
import { machine } from "./harness.ts";
import { ranAs, shipfr } from "./service-harness.ts";

// ADR 0036, call 9: on Windows ShipFR makes a new data folder private with icacls (the user, SYSTEM and Administrators
// only, nothing inherited), even inside a folder every user may read, and `doctor` reads the access list back: one
// that lets others in fails with the icacls command that fixes it. On macOS and Linux privacy is the folder's mode,
// which doctor.test.ts covers.

const why =
	process.platform === "win32" ? undefined : "Windows access lists, set and read with icacls";
const USERS = "S-1-5-32-545";

type M = ReturnType<typeof machine>;

/** `doctor --json`'s data/folder check, with the data folder at `data`. */
async function folderCheck(m: M, data: string): Promise<HealthCheck> {
	const run = await m.runWith({ SHIPFR_HOME: data }, ["doctor", "--json"], m.home);
	// A failing report comes as the error's details.
	const envelope = JSON.parse(run.stdout) as Envelope<HealthReport>;
	const report = envelope.ok
		? envelope.data
		: (envelope.error.details as { report?: HealthReport }).report;
	if (report === undefined) throw new Error(run.stdout);
	const found = report.checks.filter((check) => check.group === "data" && check.name === "folder");
	expect(found, run.stdout).toHaveLength(1);
	return found[0] as HealthCheck;
}

describe("the data folder's access list on Windows (ADR 0036)", () => {
	it.skipIf(why !== undefined)(
		skipped("ShipFR makes a new data folder private, even in a folder every user may read", why),
		async () => {
			const m = machine();
			// The parent lets Users read and list everything in it, by inheritance: a SHIPFR_HOME outside %LOCALAPPDATA%.
			execFileSync("icacls", [m.home, "/grant", `*${USERS}:(OI)(CI)RX`]);
			const atlas = m.project("atlas");
			expect(await nodeFolderGuard.read(atlas)).toMatchObject({ kind: "open" });

			const add = await m.run(["project", "add"], atlas);
			expect(add.code, add.stderr).toBe(0);
			expect(await nodeFolderGuard.read(m.data)).toMatchObject({ kind: "private" });
			// What ShipFR writes inside inherits it: the registry, which names every project.
			expect(await nodeFolderGuard.read(m.registryPath)).toMatchObject({ kind: "private" });
			expect(await folderCheck(m, m.data)).toMatchObject({
				status: "ok",
				details: { path: m.data, acl: "private" },
			});
		},
	);

	it.skipIf(why !== undefined)(
		skipped(
			"doctor fails a data folder others may read, with the icacls command that fixes it",
			why,
		),
		async () => {
			const m = machine();
			execFileSync("icacls", [m.home, "/grant", `*${USERS}:(OI)(CI)RX`]);
			// Made by hand, not by ShipFR: it keeps what it inherits.
			const data = join(m.home, "by-hand");
			mkdirSync(data);
			const read = await nodeFolderGuard.read(data);
			expect(read).toMatchObject({ kind: "open", others: expect.arrayContaining([USERS]) });

			const found = await folderCheck(m, data);
			expect(found).toMatchObject({
				status: "fail",
				code: "doctor.data_folder",
				details: { path: data, problem: "acl", others: expect.arrayContaining([USERS]) },
			});
			expect(found.fix).toMatch(/^icacls "/);
			expect(found.fix).not.toContain("chmod");

			// The hint's command, as a person would run it, makes it private.
			if (read === null || read.kind !== "open") throw new Error("expected an open access list");
			execFileSync("icacls", protectArguments(data, read.user, read.others));
			expect(await folderCheck(m, data)).toMatchObject({ status: "ok" });
		},
	);
});

describe("shipfr diagnostics on a private data folder (SHIP-364.29)", () => {
	it("never calls its credentials not private: on Windows it claims nothing and names doctor", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		const add = await m.run(["project", "add"], atlas);
		expect(add.code, add.stderr).toBe(0);
		// A claim keeps its holder's token in holders/, one of the credential store.
		const claim = await m.run(["issue", "claim", "ATL-42", "--actor", "ada"], atlas);
		expect(claim.code, claim.stderr).toBe(0);

		const run = shipfr(["diagnostics", "--output", "d.json"], atlas, m);
		expect(run.code, ranAs(run)).toBe(0);
		const bundle = JSON.parse(readFileSync(join(atlas, "d.json"), "utf8")) as DiagnosticsBundle;
		const credentials = bundle.data_folder.files.filter(
			(file) => file.credential && file.kind !== null,
		);
		expect(credentials.map((file) => file.name)).toContain("holders/");
		expect(run.stdout).not.toContain("not private");
		if (process.platform === "win32") {
			expect(await nodeFolderGuard.read(m.data)).toMatchObject({ kind: "private" });
			expect(run.stdout).not.toContain("readable only by you");
			expect(run.stdout).toContain("`shipfr doctor` checks who can read it");
		} else {
			expect(run.stdout).toContain("; credentials readable only by you\n");
			expect(run.stdout.split("\n")[0]).toContain(" (readable only by you):");
		}
	});
});
