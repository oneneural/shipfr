import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { machine, VERSION } from "./harness.ts";
import { saidBy, turn } from "./racing.ts";
import { tilded } from "./tilde.ts";

// The built `shipfr` binary, run as a person or a script would. `pnpm check` builds before it tests.
const bin = fileURLToPath(new URL("../dist/bin.js", import.meta.url));

function shipfr(args: readonly string[], cwd: string, home: string, data: string) {
	const result = spawnSync(process.execPath, [bin, ...args], {
		cwd,
		env: childEnv({ PATH: process.env.PATH, HOME: home, SHIPFR_HOME: data, NO_COLOR: "1" }),
		encoding: "utf8",
	});
	return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** Runs the binary without waiting, so two can race. */
function shipfrAsync(
	args: readonly string[],
	cwd: string,
	home: string,
	data: string,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [bin, ...args], {
			cwd,
			env: childEnv({ PATH: process.env.PATH, HOME: home, SHIPFR_HOME: data, NO_COLOR: "1" }),
		});
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk: Buffer) => {
			stdout += chunk.toString("utf8");
		});
		child.stderr.on("data", (chunk: Buffer) => {
			stderr += chunk.toString("utf8");
		});
		child.on("error", reject);
		child.on("close", (code) => resolve({ code, stdout, stderr }));
	});
}

describe("the shipfr binary", () => {
	it("is built (run `pnpm build` first)", () => {
		expect(existsSync(bin)).toBe(true);
	});

	it("registers, lists and shows a project, exiting 0", () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect(shipfr(["project", "add"], atlas, m.home, m.data)).toMatchObject({
			code: 0,
			stderr: "",
		});
		const list = shipfr(["project", "list"], atlas, m.home, m.data);
		expect(list).toMatchObject({ code: 0, stderr: "" });
		expect(list.stdout).toContain(`ATL  Atlas  5       folder  ${tilded("dev", "atlas")}`);
	});

	it("prints only the envelope on stdout with --json, and nothing on stderr", () => {
		const m = machine();
		const ok = shipfr(["workspace", "--json"], m.home, m.home, m.data);
		expect(ok.code).toBe(0);
		expect(ok.stderr).toBe("");
		expect(JSON.parse(ok.stdout)).toMatchObject({
			schema_version: 1,
			ok: true,
			command: "workspace",
		});

		const fail = shipfr(["project", "show", "--json"], m.home, m.home, m.data);
		expect(fail.code).toBe(3);
		expect(fail.stderr).toBe("");
		expect(JSON.parse(fail.stdout)).toMatchObject({
			ok: false,
			error: { code: "scope.no_project" },
		});
	});

	it("lists and shows issues, with the exit-code group for an ambiguous ID", () => {
		const m = machine();
		const messy = m.project("messy");
		shipfr(["project", "add"], messy, m.home, m.data);
		const list = shipfr(["issue", "list", "--json"], messy, m.home, m.data);
		expect(list.code).toBe(0);
		expect(list.stderr).toBe("");
		expect(JSON.parse(list.stdout)).toMatchObject({
			ok: true,
			command: "issue.list",
			data: { total: 17 },
		});
		const ambiguous = shipfr(["issue", "show", "MSY-4"], messy, m.home, m.data);
		expect(ambiguous.code).toBe(4);
		expect(ambiguous.stdout).toBe("");
		expect(ambiguous.stderr).toContain("(identity.ambiguous_id)");
	});

	it("prints errors on stderr only, with the exit-code group", () => {
		const m = machine();
		const fail = shipfr(["project", "add"], m.project("invalid"), m.home, m.data);
		expect(fail.code).toBe(5);
		expect(fail.stdout).toBe("");
		expect(fail.stderr).toContain("(validation.failed)");
		expect(shipfr(["nope"], m.home, m.home, m.data).code).toBe(2);
	});

	it("lets one of two processes racing with the same revision win, and fails the other as stale", async () => {
		for (let round = 0; round < 10; round += 1) {
			const m = machine();
			const atlas = m.project("atlas");
			shipfr(["project", "add"], atlas, m.home, m.data);
			const file = join(atlas, ".shipfr", "issues", "ATL-43-show-trip-dates-in-the-header.md");
			const rev = `sha256:${createHash("sha256").update(readFileSync(file)).digest("hex")}`;
			const edit = (status: string) =>
				turn(() =>
					shipfrAsync(
						["issue", "edit", "ATL-43", "--status", status, "--expected-revision", rev, "--json"],
						atlas,
						m.home,
						m.data,
					),
				);
			const [a, b] = await Promise.all([edit("review"), edit("done")]);
			expect([a.code, b.code].sort(), saidBy(a, b)).toStrictEqual([0, 4]);
			const loser = a.code === 4 ? a : b;
			expect(JSON.parse(loser.stdout)).toMatchObject({
				ok: false,
				error: { code: "conflict.stale_revision" },
			});
			expect(readFileSync(file, "utf8")).toContain(
				`\nstatus: ${a.code === 0 ? "review" : "done"}\n`,
			);
		}
	});

	it("gives two processes creating issues at once different IDs, and keeps both files", async () => {
		for (let round = 0; round < 5; round += 1) {
			const m = machine();
			const atlas = m.project("atlas");
			shipfr(["project", "add"], atlas, m.home, m.data);
			const create = (title: string) =>
				turn(() =>
					shipfrAsync(["issue", "create", "--title", title, "--json"], atlas, m.home, m.data),
				);
			const runs = await Promise.all([create("Left"), create("Right"), create("Middle")]);
			expect(
				runs.map((run) => run.code),
				saidBy(...runs),
			).toStrictEqual([0, 0, 0]);
			const ids = runs.map((run) => JSON.parse(run.stdout).data.issue.id as string);
			expect([...ids].sort()).toStrictEqual(["ATL-44", "ATL-45", "ATL-46"]);
			const issues = join(atlas, ".shipfr", "issues");
			for (const [i, title] of ["left", "right", "middle"].entries()) {
				expect(existsSync(join(issues, `${ids[i]}-${title}.md`))).toBe(true);
			}
			expect(readdirSync(issues).filter((name) => name.startsWith("."))).toStrictEqual([]);
		}
	});

	it("prints its version", () => {
		const m = machine();
		expect(shipfr(["--version"], m.home, m.home, m.data)).toStrictEqual({
			code: 0,
			stdout: `${VERSION}\n`,
			stderr: "",
		});
	});
});
