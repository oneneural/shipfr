import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createServiceClient } from "@shipfr/client";
import type { ServiceFiles } from "@shipfr/store";
import { describe, expect, it } from "vitest";
import { whyBusy } from "../src/busy.ts";
import { machine } from "./harness.ts";
import {
	alive,
	type Machine,
	type Ran,
	ranAs,
	serviceFiles,
	shipfr,
	startService,
	until,
} from "./service-harness.ts";

// SHIP-707: the service runs every project on one thread. When a file of one keeps it busy, the log and the commands
// that wait say which file of which project, and what to do.

const PRELOAD = new URL("./hold-preload.ts", import.meta.url).href;
const FILE = ".shipfr/issues/ATL-90-held.md";

/** A service held by an issue file of Atlas, asked for by a client that goes on waiting. */
async function heldService(m: Machine & ReturnType<typeof machine>) {
	const atlas = m.project("atlas");
	const added = shipfr(["project", "add", "."], atlas, m);
	expect(added.code, ranAs(added)).toBe(0);
	const go = join(m.root, "go");
	const service = await startService(m, {
		NODE_OPTIONS: `--import ${PRELOAD}`,
		SHIPFR_TEST_HOLD: go,
	});
	writeFileSync(join(atlas, FILE), "---\nHOLD-HERE\n---\n");
	const record = serviceFiles(m).read();
	const client = createServiceClient({
		address: service.address,
		token: record?.token ?? "",
		timeoutMs: 50_000,
	});
	const waiting = client.listIssues({ scope: { cwd: atlas } });
	return { atlas, service, waiting, release: () => writeFileSync(go, "") };
}

const log = (m: Machine): string => readFileSync(serviceFiles(m).log, "utf8");
const notePath = (m: Machine): string => join(serviceFiles(m).folder, "busy.json");
const said = (run: Ran): string => `${run.stdout}${run.stderr}`;

describe("a file that keeps the service busy", () => {
	it("is named by the log and by the commands that wait, until the service goes on", async () => {
		const m = machine();
		const { atlas, service, waiting, release } = await heldService(m);
		await until(() => existsSync(notePath(m)), 20_000);
		expect(log(m)).toContain(`busy: on ${FILE} of the project in ${atlas} for`);

		const status = shipfr(["service", "status"], m.home, m);
		expect(status.code, ranAs(status)).not.toBe(0);
		expect(said(status)).toContain(`working on ${FILE} of the project in`);
		// It runs, so nobody is told to delete its lock; its process is named instead.
		expect(said(status)).not.toContain("service.lock");
		expect(said(status)).toContain(`pid ${service.pid}`);
		const stop = shipfr(["service", "stop"], m.home, m);
		expect(said(stop)).toContain(`working on ${FILE} of the project in`);
		expect(alive(service.pid)).toBe(true);

		release();
		expect((await waiting).ok).toBe(true);
		await until(() => log(m).includes(`busy: done with ${FILE}`), 20_000);
		expect(existsSync(notePath(m))).toBe(false);
		const after = shipfr(["service", "status"], m.home, m);
		expect(after.code, ranAs(after)).toBe(0);
		expect(said(after)).not.toContain(FILE);
	});

	it("doesn't keep the service from stopping when its note can't be written", async () => {
		const m = machine();
		// A folder where the note would first be written: refused on every system, as a full disk would.
		mkdirSync(`${notePath(m)}.tmp`, { recursive: true });
		const { service, waiting, release } = await heldService(m);
		await until(() => log(m).includes(`busy: on ${FILE}`), 20_000);
		expect(existsSync(notePath(m))).toBe(false);
		release();
		await waiting;
		const stopped = shipfr(["service", "stop"], m.home, m);
		expect(stopped.code, ranAs(stopped)).toBe(0);
		expect(alive(service.pid)).toBe(false);
	});

	it("is believed no more once its service was killed", async () => {
		const m = machine();
		const { service, waiting, release } = await heldService(m);
		await until(() => existsSync(notePath(m)), 20_000);
		process.kill(service.pid, "SIGKILL");
		await waiting;
		await until(() => !alive(service.pid));
		expect(existsSync(notePath(m))).toBe(true);
		const status = shipfr(["service", "status"], m.home, m);
		expect(said(status)).not.toContain(FILE);
		// The next one starts, and clears it away.
		release();
		const next = await startService(m);
		expect(next.pid).not.toBe(service.pid);
		expect(existsSync(notePath(m))).toBe(false);
	});

	it("is said on one line whatever its name holds", async () => {
		const files = {
			readBusy: async () => ({
				schema_version: 1,
				session: "s",
				project: "/home/dana/at\u001b[2Jlas",
				file: "docs/a\nb\u202e.md",
				since: "2026-12-27T10:00:00.000Z",
			}),
			read: async () => ({ lock: { pid: 12 } }),
		} as unknown as ServiceFiles;
		const why = await whyBusy(files);
		expect(why?.message).toBe(
			"It has been working on docs/a\\u000ab\\u202e.md of the project in /home/dana/at\\u001b[2Jlas since 2026-12-27T10:00:00.000Z.",
		);
		expect(why?.hint).toContain("(pid 12)");
	});
});
