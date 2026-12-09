import { describe, expect, it } from "vitest";
import { NODE_MIN, nodeCheck, pathCheck } from "../src/index.ts";

// SHIP-357.5, ADR 0034: the install checks that need no file, judged the same by `shipfr doctor` and `mcp doctor`.

describe("nodeCheck", () => {
	it.each([
		["v24.15.9", "fail"],
		["v22.12.0", "fail"],
		["v24.16.0", "ok"],
		["24.16.1", "ok"],
		["v26.13.1", "ok"],
		["v100.0.0", "ok"],
	] as const)("judges Node %s %s against %s", (node, status) => {
		const found = nodeCheck(node);
		expect(found).toMatchObject({ group: "install", name: "node", status });
		if (status === "fail") {
			expect(found).toMatchObject({
				code: "doctor.node_old",
				fix: `Install Node ${NODE_MIN} or later.`,
				details: { node: node.replace(/^v/, ""), minimum: NODE_MIN },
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
});
