import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/compose.ts";
import { machine, type Run } from "./harness.ts";
import { shipfr, startService } from "./service-harness.ts";

// AC4: the service and an in-process CLI never write at the same time: both take the same project lock files.

type Machine = ReturnType<typeof machine>;

const ATLAS_UID = "019b3fa1-2ce8-7000-8000-000000000001";
const ISSUE = ".shipfr/issues/ATL-42-add-email-sign-in.md";

async function run(
	m: Machine,
	args: readonly string[],
	cwd: string,
	service?: "off",
): Promise<Run> {
	let stdout = "";
	let stderr = "";
	const code = await main({
		argv: args,
		cwd,
		env: { HOME: m.home, SHIPFR_HOME: m.data, NO_COLOR: "1" },
		platform: process.platform,
		home: m.home,
		stdout: { write: (text: string) => (stdout += text), isTTY: false },
		stderr: { write: (text: string) => (stderr += text), isTTY: false },
		...(service === undefined ? {} : { service }),
	});
	return { code, stdout, stderr };
}

const revision = (bytes: Buffer): string =>
	`sha256:${createHash("sha256").update(bytes).digest("hex")}`;

function requests(m: Machine): number {
	return JSON.parse(shipfr(["service", "status", "--json"], m.home, m).stdout).data.requests;
}

describe("the service and an in-process CLI", () => {
	it("share the project lock: an edit through the service waits for an in-process holder, then gives up", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		await startService(m);
		const before = readFileSync(join(atlas, ISSUE));
		const lock = join(m.data, "locks", `${ATLAS_UID}.lock`);
		mkdirSync(join(m.data, "locks"), { recursive: true });
		// This test process holds the lock, as an in-process edit does while it writes.
		writeFileSync(
			lock,
			`${JSON.stringify({ pid: process.pid, host: hostname(), created_at: "2026-11-30T10:00:00.000Z", token: "test" })}\n`,
		);
		const r0 = requests(m);
		const started = Date.now();
		const locked = await run(m, ["issue", "edit", "ATL-42", "--status", "review", "--json"], atlas);
		expect(Date.now() - started).toBeGreaterThanOrEqual(1900);
		expect(locked.code).toBe(6);
		expect(JSON.parse(locked.stdout).error).toMatchObject({
			code: "store.locked",
			retryable: true,
			details: { path: lock, pid: process.pid },
		});
		expect(readFileSync(join(atlas, ISSUE))).toStrictEqual(before);
		// It went through the service (the status call that read r0 counts too).
		expect(requests(m) - r0).toBe(2);

		rmSync(lock);
		const done = await run(m, ["issue", "edit", "ATL-42", "--status", "review"], atlas);
		expect(done.code).toBe(0);
		expect(readFileSync(join(atlas, ISSUE), "utf8")).toContain("status: review");
	});

	it("never both write when they race the same edit: one wins, the other is a stale revision", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		await startService(m);
		const path = join(atlas, ISSUE);
		const original = readFileSync(path);
		// One in-process edit before the count. On GitHub's Macs a process's first edit has held the project lock for over
		// 3 s, longer than the 2 s another writer waits, which is then refused with `store.locked`. That is left out here,
		// since a slow holder is no failure of the lock: this test is about two edits that both get their turn.
		const first = await run(m, ["issue", "edit", "ATL-42", "--status", "review"], atlas, "off");
		expect(first.code, first.stderr).toBe(0);
		const r0 = requests(m);
		const winners = { "in-process": 0, service: 0 };

		for (let round = 0; round < 10; round += 1) {
			writeFileSync(path, original);
			const expected = revision(original);
			const edit = (status: string) => [
				"issue",
				"edit",
				"ATL-42",
				"--status",
				status,
				"--expected-revision",
				expected,
				"--json",
			];
			const [local, remote] = await Promise.all([
				run(m, edit("in_progress"), atlas, "off"),
				run(m, edit("review"), atlas),
			]);
			const codes = [local.code, remote.code].sort();
			// A refusal's code and message, and the service's log, say why on a runner no one can look at afterwards.
			const log = join(m.data, "service", "service.log");
			const said = codes.join() === "0,4" ? "" : readFileSync(log, "utf8");
			expect(
				codes,
				`round ${round}\nin-process: ${local.stdout}\nservice: ${remote.stdout}\nlog: ${said}`,
			).toStrictEqual([0, 4]);
			const loser = local.code === 0 ? remote : local;
			expect(JSON.parse(loser.stdout).error.code).toBe("conflict.stale_revision");
			const status = local.code === 0 ? "in_progress" : "review";
			winners[local.code === 0 ? "in-process" : "service"] += 1;
			// The file is exactly the winner's edit of the original: only the status line changed.
			expect(readFileSync(path, "utf8")).toBe(
				original.toString("utf8").replace("status: todo", `status: ${status}`),
			);
		}
		// Ten edits went through the service and ten ran in-process (the status call that read r0 counts too).
		expect(requests(m) - r0).toBe(11);
		expect(winners["in-process"] + winners.service).toBe(10);
	});
});
