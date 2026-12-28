import { describe, expect, it } from "vitest";
import { folderCheck, NODE_RANGE, nodeCheck, pathCheck } from "../src/index.ts";

// SHIP-357.5, ADR 0034: the install checks that need no file, judged the same by `shipfr doctor` and `mcp doctor`.

describe("nodeCheck", () => {
	it.each([
		["v24.15.9", "fail"],
		["v22.12.0", "fail"],
		["v25.9.0", "fail"],
		["v26.0.0", "fail"],
		["v24.16.0", "ok"],
		["24.16.1", "ok"],
		["v26.1.0", "ok"],
		["v26.13.1", "ok"],
		["v100.0.0", "ok"],
	] as const)("judges Node %s %s against %s", (node, status) => {
		const found = nodeCheck(node);
		expect(found).toMatchObject({ group: "install", name: "node", status });
		if (status === "fail") {
			expect(found).toMatchObject({
				code: "doctor.node_old",
				fix: "Install Node 24 (24.16.0 or later) or Node 26.1.0 or later.",
				details: { node: node.replace(/^v/, ""), minimum: "24.16.0", range: NODE_RANGE },
			});
		} else {
			expect(found).toMatchObject({ code: null, fix: null });
		}
	});

	it("skips a Node it can't know", () => {
		expect(nodeCheck(null)).toMatchObject({ status: "skipped", details: { reason: "unknown" } });
	});
});

describe("pathCheck", () => {
	const self = "/opt/shipfr/dist/bin.js";
	it("fails with no shipfr on PATH, warns for another one, and is ok for this one", () => {
		expect(pathCheck({ version: "1.0.0", self, onPath: null, same: false })).toMatchObject({
			status: "fail",
			code: "mcp.not_on_path",
		});
		expect(
			pathCheck({ version: "1.0.0", self, onPath: "/usr/local/bin/shipfr", same: false }),
		).toMatchObject({
			status: "warn",
			code: "mcp.path_mismatch",
			fix: "Put this ShipFR first on PATH, or run the doctor of the one on PATH.",
			details: { on_path: "/usr/local/bin/shipfr", path: self },
		});
		expect(
			pathCheck({ version: "1.0.0", self, onPath: "/usr/local/bin/shipfr", same: true }),
		).toMatchObject({ status: "ok", code: null, fix: null });
	});
	it("tells sh to export PATH, and PowerShell on Windows to put npm's prefix, where shipfr.cmd is, on $env:Path", () => {
		const none = { version: "1.0.0", self, onPath: null, same: false };
		expect(pathCheck(none).fix).toContain('`export PATH="$(npm prefix -g)/bin:$PATH"`');
		const windows = pathCheck(none, "powershell").fix ?? "";
		expect(windows).toContain('`$env:Path = "$(npm prefix -g);$env:Path"`');
		expect(windows).not.toContain("export");
	});
});

describe("folderCheck (ADR 0036: the data folder's access list on Windows)", () => {
	const path = "C:\\Users\\bob\\AppData\\Local\\shipfr";
	const folder = { path, kind: "folder", mode: "0666", owned: null } as const;

	it("is ok when the access list lets in only the user, SYSTEM and Administrators", () => {
		expect(folderCheck({ ...folder, acl: { kind: "private" } })).toMatchObject({
			status: "ok",
			details: { path, acl: "private" },
		});
	});

	it("fails an access list that lets others in, naming them, with the icacls command", () => {
		const fix = `icacls "${path}" /inheritance:r /grant:r "*S-1-5-21-1-2-3-1001:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F"`;
		expect(
			folderCheck({ ...folder, acl: { kind: "open", others: ["S-1-5-32-545"], fix } }),
		).toMatchObject({
			status: "fail",
			code: "doctor.data_folder",
			message: `The data folder ${path} lets other accounts on this machine in (S-1-5-32-545); it holds tokens and keys.`,
			fix,
			details: { path, problem: "acl", others: ["S-1-5-32-545"] },
		});
	});

	it("skips an access list it can't read, with the reason", () => {
		expect(
			folderCheck({ ...folder, acl: { kind: "unreadable", cause: "icacls failed (exit 5)" } }),
		).toMatchObject({ status: "skipped", details: { reason: "unreadable" } });
	});

	it("never tells Windows to chmod, and keeps the mode checks elsewhere", () => {
		const link = folderCheck({ ...folder, kind: "link", mode: null, acl: { kind: "private" } });
		expect(link).toMatchObject({ status: "fail", details: { problem: "link" } });
		expect(link.fix).not.toContain("chmod");
		expect(folderCheck({ path: "/data", kind: "folder", mode: "0755", owned: true })).toMatchObject(
			{ status: "fail", fix: "chmod 700 /data", details: { problem: "mode" } },
		);
		expect(folderCheck({ path: "/data", kind: "folder", mode: "0700", owned: true })).toMatchObject(
			{ status: "ok", details: { mode: "0700" } },
		);
	});
});
