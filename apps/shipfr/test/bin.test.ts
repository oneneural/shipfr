import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { machine } from "./harness.ts";

// The built `shipfr` binary, run as a person or a script would. `pnpm check` builds before it tests.
const bin = fileURLToPath(new URL("../dist/bin.js", import.meta.url));

function shipfr(args: readonly string[], cwd: string, home: string, data: string) {
	const result = spawnSync(process.execPath, [bin, ...args], {
		cwd,
		env: { PATH: process.env.PATH, HOME: home, SHIPFR_HOME: data, NO_COLOR: "1" },
		encoding: "utf8",
	});
	return { code: result.status, stdout: result.stdout, stderr: result.stderr };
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
		expect(list.stdout).toContain("ATL  Atlas  ~/dev/atlas");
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

	it("prints errors on stderr only, with the exit-code group", () => {
		const m = machine();
		const fail = shipfr(["project", "add"], m.project("invalid"), m.home, m.data);
		expect(fail.code).toBe(5);
		expect(fail.stdout).toBe("");
		expect(fail.stderr).toContain("(validation.failed)");
		expect(shipfr(["nope"], m.home, m.home, m.data).code).toBe(2);
	});

	it("prints its version", () => {
		const m = machine();
		expect(shipfr(["--version"], m.home, m.home, m.data)).toStrictEqual({
			code: 0,
			stdout: "0.0.0\n",
			stderr: "",
		});
	});
});
