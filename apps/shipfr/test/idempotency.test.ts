import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { IssueCreate, IssueEdit } from "@shipfr/contracts";
import { nodeFolderGuard } from "@shipfr/store";
import { describe, expect, it } from "vitest";
import { expectPrivate } from "../../../test/private.ts";
import { failed, machine, snapshot, success } from "./harness.ts";
import { startService } from "./service-harness.ts";

// SHIP-12.2 (SHIP-36): `--idempotency-key` makes `issue create` and `issue edit` safe to run again, in-process and
// through the service alike.

const ISSUES = ".shipfr/issues";
const KEY = "0b5c2f4e-7a1d-4c3b-9e8f-112233445566";

async function registered() {
	const m = machine();
	const atlas = m.project("atlas");
	await m.run(["project", "add"], atlas);
	return { m, atlas, runtime: join(m.data, "runtime.sqlite") };
}

const names = (root: string): string[] => readdirSync(join(root, ISSUES)).sort();

describe("shipfr issue create --idempotency-key", () => {
	it("run twice writes one file, and the second run prints the first result with a warning", async () => {
		const { m, atlas, runtime } = await registered();
		const before = names(atlas);
		const args = ["issue", "create", "--title", "Pack the tent", "--idempotency-key", KEY];
		const first = success<IssueCreate>(await m.run([...args, "--json"], atlas));
		const second = success<IssueCreate>(await m.run([...args, "--json"], atlas));
		expect(names(atlas)).toStrictEqual([...before, "ATL-44-pack-the-tent.md"].sort());
		expect(second.data).toStrictEqual(first.data);
		expect(first.meta.warnings).toStrictEqual([]);
		expect(second.meta.warnings).toMatchObject([
			{ code: "idempotency.replayed", severity: "warning" },
		]);
		// Text output: the same lines on stdout, the warning on stderr.
		const text = await m.run(args, atlas);
		expect(text.code).toBe(0);
		expect(text.stdout).toContain("ATL-44");
		expect(text.stderr).toContain("warning: Already done");
		expect(names(atlas)).toHaveLength(before.length + 1);
		await expectPrivate(runtime, 0o600, nodeFolderGuard.read);
	});

	it("gives the same receipt in-process and through the service, whichever ran first", async () => {
		const { m, atlas } = await registered();
		const args = ["issue", "create", "--title", "Book the bus", "--idempotency-key", KEY, "--json"];
		// The real clock: the service keeps a receipt 7 days from its own clock, not from the harness's fixed one.
		const inProcess = success<IssueCreate>(await m.runNow(args, atlas));
		await startService(m);
		const throughService = success<IssueCreate>(await m.run(args, atlas));
		expect(throughService.data).toStrictEqual(inProcess.data);
		expect(throughService.meta.warnings[0]?.code).toBe("idempotency.replayed");

		const other = [
			"issue",
			"create",
			"--title",
			"Book a van",
			"--idempotency-key",
			"k-2",
			"--json",
		];
		const once = success<IssueCreate>(await m.run(other, atlas));
		const again = success<IssueCreate>(await m.run(other, atlas));
		expect(again.data).toStrictEqual(once.data);
		expect(names(atlas).filter((name) => name.includes("book-"))).toHaveLength(2);
	});

	it("with a key used for another change fails with conflict.idempotency_reused (exit 4) and writes nothing", async () => {
		const { m, atlas } = await registered();
		await m.run(["issue", "create", "--title", "One", "--idempotency-key", KEY], atlas);
		const before = { project: snapshot(atlas), data: snapshot(m.data) };
		const run = await m.run(
			["issue", "create", "--title", "Two", "--idempotency-key", KEY, "--json"],
			atlas,
		);
		expect(run.code).toBe(4);
		expect(failed(run).error).toMatchObject({
			code: "conflict.idempotency_reused",
			category: "conflict",
			retryable: false,
			details: { idempotency_key: KEY, operation: "issue.create" },
		});
		expect(snapshot(atlas)).toStrictEqual(before.project);
		const edit = await m.run(
			["issue", "edit", "ATL-42", "--status", "done", "--idempotency-key", KEY, "--json"],
			atlas,
		);
		expect(failed(edit).error.code).toBe("conflict.idempotency_reused");
		expect(snapshot(atlas)).toStrictEqual(before.project);
	});

	it("refuses a key outside the rule (exit 2) and writes nothing", async () => {
		const { m, atlas, runtime } = await registered();
		const before = snapshot(atlas);
		const run = await m.run(
			["issue", "create", "--title", "T", "--idempotency-key", "has space", "--json"],
			atlas,
		);
		expect(run.code).toBe(2);
		expect(failed(run).error.code).toBe("invalid_input");
		expect(snapshot(atlas)).toStrictEqual(before);
		expect(existsSync(runtime)).toBe(false);
	});

	it("opens runtime.sqlite for every write, keyed or not (the write journal), and never for a read", async () => {
		const { m, atlas, runtime } = await registered();
		expect((await m.run(["issue", "list"], atlas)).code).toBe(0);
		expect((await m.run(["issue", "show", "ATL-42"], atlas)).code).toBe(0);
		expect(existsSync(runtime)).toBe(false);
		expect((await m.run(["issue", "create", "--title", "T"], atlas)).code).toBe(0);
		expect(existsSync(runtime)).toBe(true);
		expect((await m.run(["issue", "edit", "ATL-42", "--status", "done"], atlas)).code).toBe(0);
	});
});

describe("shipfr issue edit --idempotency-key", () => {
	it("run again after someone else changed the issue prints the first result and keeps their change", async () => {
		const { m, atlas } = await registered();
		const args = ["issue", "edit", "ATL-42", "--status", "in_progress", "--idempotency-key", KEY];
		const first = success<IssueEdit>(await m.run([...args, "--json"], atlas));
		const file = join(atlas, ISSUES, names(atlas).find((name) => name.startsWith("ATL-42")) ?? "");
		// An editor changes the status meanwhile.
		writeFileSync(
			file,
			readFileSync(file, "utf8").replace("status: in_progress", "status: review"),
		);
		const after = readFileSync(file);
		const again = success<IssueEdit>(await m.run([...args, "--json"], atlas));
		expect(again.data).toStrictEqual(first.data);
		expect(again.meta.warnings[0]?.code).toBe("idempotency.replayed");
		expect(readFileSync(file)).toStrictEqual(after);
	});
});

describe("a runtime store ShipFR can't use", () => {
	it("stops every write with store.runtime_invalid (exit 6), is never recreated, and reads still work", async () => {
		const { m, atlas, runtime } = await registered();
		writeFileSync(runtime, "not a database ".repeat(400));
		const before = { project: snapshot(atlas), runtime: readFileSync(runtime) };
		for (const args of [
			["issue", "create", "--title", "T", "--idempotency-key", KEY, "--json"],
			["issue", "edit", "ATL-42", "--status", "done", "--idempotency-key", KEY, "--json"],
			["issue", "create", "--title", "T", "--json"],
			["issue", "edit", "ATL-42", "--status", "done", "--json"],
		]) {
			const run = await m.run(args, atlas);
			expect(run.code).toBe(6);
			expect(failed(run).error).toMatchObject({
				code: "store.runtime_invalid",
				category: "store_unavailable",
				retryable: false,
				details: { path: runtime, reason: "not_a_database" },
			});
		}
		expect(snapshot(atlas)).toStrictEqual(before.project);
		expect(readFileSync(runtime)).toStrictEqual(before.runtime);
		expect((await m.run(["issue", "show", "ATL-42"], atlas)).code).toBe(0);
	});
});
