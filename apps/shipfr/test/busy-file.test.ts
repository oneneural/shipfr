import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createServiceClient } from "@shipfr/client";
import { createStallWatch } from "@shipfr/service";
import type { ServiceFiles } from "@shipfr/store";
import { describe, expect, it } from "vitest";
import { NO_PROCESS } from "../../../test/processes.ts";
import { whyBusy } from "../src/busy.ts";
import { machine } from "./harness.ts";
import {
	alive,
	killService,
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
	const record = serviceFiles(m).read();
	const client = createServiceClient({
		address: service.address,
		token: record?.token ?? "",
		timeoutMs: 50_000,
	});
	/** Writes the file and asks for the issues, whose answer waits until `release`. */
	const ask = (text: string) => {
		writeFileSync(join(atlas, FILE), text);
		return client.listIssues({ scope: { cwd: atlas } });
	};
	return {
		atlas,
		service,
		ask,
		waiting: ask("---\nHOLD-HERE\n---\n"),
		hold: () => rmSync(go),
		release: () => writeFileSync(go, ""),
	};
}

const log = (m: Machine): string => readFileSync(serviceFiles(m).log, "utf8");
const notePath = (m: Machine): string => join(serviceFiles(m).folder, "busy.json");
const said = (run: Ran): string => `${run.stdout}${run.stderr}`;

describe("a file that keeps the service busy", () => {
	it("is named by the log and by the commands that wait, until the service goes on", async () => {
		const m = machine();
		const { atlas, service, ask, waiting, hold, release } = await heldService(m);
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

		// With nothing read for a while the watching thread sleeps, and the next file wakes it. On a slow machine it may
		// be awake still: then this passes too.
		hold();
		await new Promise((done) => setTimeout(done, 3_000));
		const again = ask("---\nHOLD-HERE again\n---\n");
		await until(() => existsSync(notePath(m)), 20_000);
		release();
		expect((await again).ok).toBe(true);
	});

	it("is named after a burst of other files, whether the watching thread slept or not", async () => {
		const notePath = join(machine().root, "busy.json");
		const cell = new Int32Array(new SharedArrayBuffer(4));
		for (let round = 0; round < 4; round += 1) {
			const watch = createStallWatch({
				module: new URL("../dist/stall-watch.js", import.meta.url),
				notePath,
				limitMs: 1,
				log: () => {},
			});
			watch.start("session");
			try {
				// About when it falls asleep, so a file may come at any moment of that.
				await new Promise((done) => setTimeout(done, 1_150 + round * 90));
				for (let n = 0; n < 30_000; n += 1) watch.working("/atlas", `.shipfr/issues/ATL-${n}.md`);
				watch.working("/atlas", "docs/held.md");
				// This thread is held as the service's is, until the note names the file it is held on. One of the burst's may
				// stand there first: this thread too can stand still on a busy machine, for longer than the watching one waits.
				const note = (): string => (existsSync(notePath) ? readFileSync(notePath, "utf8") : "");
				for (let look = 0; look < 1_000 && !note().includes("docs/held.md"); look += 1)
					Atomics.wait(cell, 0, 0, 20);
				expect(note()).toContain("docs/held.md");
			} finally {
				await watch.close();
			}
			expect(existsSync(notePath)).toBe(false);
		}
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
		await killService(m, service);
		await waiting;
		expect(existsSync(notePath(m))).toBe(true);
		const status = shipfr(["service", "status"], m.home, m);
		expect(said(status)).not.toContain(FILE);
		// The next one starts, and clears it away.
		release();
		const next = await startService(m);
		expect(next.pid).not.toBe(NO_PROCESS);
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
