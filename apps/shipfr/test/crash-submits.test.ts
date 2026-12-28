import { spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
	ExecutionList,
	ExecutionPost,
	ExecutionStart,
	IssueShow,
	IssueSubmit,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { diedAt } from "./crash-point.ts";
import { failed, machine, type Run, success } from "./harness.ts";
import { bin, startService } from "./service-harness.ts";

// SHIP-570, ADR 0014: a real `shipfr issue submit` killed at any step after the issue moved. Sent again, it finishes the
// same attempt and is recorded once: the submitter's claim outlives the settling, and an attempt whose file already has
// its end is ended by it. The processes run `test/crash-entry.ts`; what comes after runs the built binary.

type M = ReturnType<typeof machine>;

const entry = fileURLToPath(new URL("./crash-entry.ts", import.meta.url));
const SUBMIT = ["issue", "submit", "ATL-43", "--summary", "Done.", "--revision", "abc", "--json"];

function run(
	m: M,
	cwd: string,
	args: readonly string[],
	{ actor = "dana", crash }: { actor?: string; crash?: { at: string; nth: number } } = {},
): Promise<Run & { signal: NodeJS.Signals | null }> {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [crash === undefined ? bin : entry, ...args], {
			cwd,
			env: childEnv({
				PATH: process.env.PATH,
				HOME: m.home,
				SHIPFR_HOME: m.data,
				SHIPFR_ACTOR: actor,
				NO_COLOR: "1",
				...(crash === undefined
					? {}
					: { SHIPFR_TEST_CRASH: crash.at, SHIPFR_TEST_CRASH_NTH: String(crash.nth) }),
			}),
		});
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk: Buffer) => {
			stdout += chunk.toString("utf8");
		});
		child.stderr.on("data", (chunk: Buffer) => {
			stderr += chunk.toString("utf8");
		});
		child.once("error", reject);
		child.once("close", (code, signal) => resolve({ code: code ?? -1, signal, stdout, stderr }));
	});
}

/** ATL-43 started by dana, and its submit killed at a step. */
async function killedSubmit(at: string, nth: number) {
	const m = machine();
	const atlas = m.project("atlas");
	expect((await m.run(["project", "add"], atlas)).code).toBe(0);
	success(await run(m, atlas, ["issue", "ac", "add", "ATL-43", "It shows them", "--json"]));
	success(await run(m, atlas, ["execution", "start", "ATL-43", "--json"]));
	const killed = await run(m, atlas, SUBMIT, { crash: { at, nth } });
	expect(diedAt(killed, at, process.platform), JSON.stringify(killed)).toBe(true);
	const folder = join(atlas, ".shipfr", "executions");
	return {
		m,
		atlas,
		file: (name = "ATL-43-e1.md") => readFileSync(join(folder, name), "utf8"),
		names: () => readdirSync(folder).sort(),
		list: async () =>
			success<ExecutionList>(await run(m, atlas, ["execution", "list", "--json"])).data.executions,
	};
}

/** The steps of a submit after its status is in place: the first write is the issue, the second the attempt's file. */
const STEPS = [
	["renamed", 1, false],
	["receipt", 1, false],
	["recording", 1, false],
	["journaled", 2, false],
	["temp", 2, false],
	["renamed", 2, true],
	["recording", 2, true],
	["claimed", 2, true],
] as const;

describe("a submit killed after the issue moved", () => {
	it.each(STEPS)("at %s %i, is finished by the same submit, once", async (at, nth, ended) => {
		const t = await killedSubmit(at, nth);
		expect(t.file().includes("## Submitted")).toBe(ended);

		const again = await run(t.m, t.atlas, SUBMIT);
		if (at === "claimed") {
			// All was recorded, the claim's release too: nothing is left but to hear that it is over.
			expect(failed(again).error).toMatchObject({ code: "conflict.claim_lost" });
		} else {
			expect(success<IssueSubmit>(again).data).toMatchObject({
				move: null,
				opened: false,
				issue: { status: "review" },
				execution: { id: "ATL-43-e1", state: "submitted" },
				entry: { text: "Done." },
				claim: null,
			});
		}
		expect(t.file().match(/## Submitted/g)).toHaveLength(1);
		expect(t.names()).toStrictEqual(["ATL-43-e1.md"]);
		expect(await t.list()).toMatchObject([{ id: "ATL-43-e1", state: "submitted" }]);
	});

	it("is recorded by the next start, which opens a new attempt to report on", async () => {
		const t = await killedSubmit("recording", 2);
		const started = success<ExecutionStart>(
			await run(t.m, t.atlas, ["execution", "start", "ATL-43", "--json"]),
		).data;
		expect(started).toMatchObject({ change: "started", execution: { id: "ATL-43-e2" } });
		const report = ["execution", "progress", "ATL-43", "--summary", "More.", "--json"];
		expect(success<ExecutionPost>(await run(t.m, t.atlas, report)).data.execution.id).toBe(
			"ATL-43-e2",
		);
		expect(await t.list()).toMatchObject([
			{ id: "ATL-43-e2", state: "running" },
			{ id: "ATL-43-e1", state: "submitted" },
		]);
	});

	it("is recorded by a service that starts, and the same submit through it finishes", async () => {
		const t = await killedSubmit("recording", 2);
		await startService(t.m);
		const shown = await run(t.m, t.atlas, ["issue", "show", "ATL-43", "--json"]);
		expect(success<IssueShow>(shown).data).toMatchObject({
			issue: { status: "review" },
			claim: { actor: "dana" },
			execution: null,
		});
		expect(success<IssueSubmit>(await run(t.m, t.atlas, SUBMIT)).data).toMatchObject({
			opened: false,
			execution: { id: "ATL-43-e1", state: "submitted" },
			claim: null,
		});
		expect(t.names()).toStrictEqual(["ATL-43-e1.md"]);
	});

	it.each([
		["a criterion checked", ["issue", "ac", "check", "ATL-43", "1"]],
		["evidence", ["issue", "evidence", "ATL-43", "--ac", "1", "--passed", "--source", "pnpm test"]],
		["a link", ["issue", "link", "ATL-43", "--branch", "feat/other"]],
	])("is no answer to a submit after %s: that is the next attempt", async (_, more) => {
		const t = await killedSubmit("recording", 2);
		success(await run(t.m, t.atlas, [...more, "--json"]));
		expect(success<IssueSubmit>(await run(t.m, t.atlas, SUBMIT)).data).toMatchObject({
			opened: true,
			execution: { id: "ATL-43-e2", state: "submitted" },
		});
		expect(t.file().match(/## Submitted/g)).toHaveLength(1);
	});

	it("leaves nobody else's claim alive, as every interrupted write", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect((await m.run(["project", "add"], atlas)).code).toBe(0);
		success(await run(m, atlas, ["execution", "start", "ATL-43", "--json"]));
		const sam = { actor: "sam" };
		success(await run(m, atlas, ["execution", "start", "ATL-42", "--json"], sam));
		await run(m, atlas, SUBMIT, { crash: { at: "recording", nth: 2 } });
		success(await run(m, atlas, SUBMIT));
		const report = ["execution", "progress", "ATL-42", "--summary", "More.", "--json"];
		expect(failed(await run(m, atlas, report, sam)).error).toMatchObject({
			code: "conflict.claim_lost",
			details: { reason: "reset" },
		});
	});
});
