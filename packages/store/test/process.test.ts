import { spawn } from "node:child_process";
import { once } from "node:events";
import process from "node:process";
import { describe, expect, it } from "vitest";
import { spawns } from "../../../test/timeouts.ts";
import { isProcessAlive } from "../src/index.ts";

describe("isProcessAlive", () => {
	it("is true for a running process and false once it has exited", spawns, async () => {
		expect(isProcessAlive(process.pid)).toBe(true);
		const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
		const pid = child.pid ?? 0;
		await once(child, "exit");
		expect(pid).toBeGreaterThan(0);
		expect(isProcessAlive(pid)).toBe(false);
	});
});
