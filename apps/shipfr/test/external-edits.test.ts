import { spawn, spawnSync } from "node:child_process";
import {
	appendFileSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { createServiceClient } from "@shipfr/client";
import type {
	Envelope,
	IssueDetail,
	IssueSummary,
	ServiceControl,
	ServiceEvent,
} from "@shipfr/contracts";
import type { WatchFolders } from "@shipfr/service";
import { createServiceFiles, watchProjectFolders } from "@shipfr/store";
import { afterEach, describe, expect, it } from "vitest";
import { diagnosed } from "../../../test/file-events.ts";
import { testPorts } from "../../../test/ports.ts";
import { createServing } from "../src/compose.ts";
import { createServiceControl } from "../src/service-control.ts";
import { machine, VERSION } from "./harness.ts";
import { bin, serviceFiles, shipfr, startService, until } from "./service-harness.ts";

// SHIP-11.3: while the service runs, files changed outside ShipFR (a plain write, mv, rm, git) reach every subscribed
// client as one change marked external, and the service's own writes are never reported a second time. Most tests run
// the built binary's service; the fault and slow-reconcile tests run the same service in this process, with the
// test-only seams of `AppIo.watch`.
// The file waits for file events, so it runs after the rest of the suite, one file at a time (vitest.config.ts, project
// shipfr-watch). Each wait is an arrival check (service-harness `until`, 10 s) unless it is marked a speed budget: an
// outside change reaches a client within 2 s (SHIP-11), which here also shows the watcher, not the 60 s sweep, found it.

type M = ReturnType<typeof machine>;
type ChangeEvent = Extract<ServiceEvent, { type: "change" }>;

const ATLAS_UID = "019b3fa1-2ce8-7000-8000-000000000001";
const ISSUES = [".shipfr", "issues"];

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Speed budget: the change at `index` arrived within 2 s of the write at `wroteAt`. */
function within2s(arrived: readonly number[], index: number, wroteAt: number): Promise<void> {
	return diagnosed(async () => {
		expect((arrived[index] ?? Number.POSITIVE_INFINITY) - wroteAt).toBeLessThan(2000);
	});
}

/** Subscribes to the machine's running service, waits until the stream is live, and keeps each change's arrival. */
async function follow(m: M) {
	const record = serviceFiles(m).read();
	if (record === null) throw new Error("no service running");
	const client = createServiceClient({ address: record.address, token: record.token });
	const events: ServiceEvent[] = [];
	const arrived: number[] = [];
	const controller = new AbortController();
	cleanups.push(() => controller.abort());
	void client.subscribe({
		onEvent: (event) => {
			events.push(event);
			if (event.type === "change") arrived.push(Date.now());
		},
		signal: controller.signal,
		retryMs: 50,
	});
	await until(() => events.some((e) => e.type === "ready"));
	const changes = (): ChangeEvent[] => events.filter((e): e is ChangeEvent => e.type === "change");
	return {
		changes,
		arrived,
		/** Waits for `count` changes in all, then long enough for any other to come (the watch's waits are 300 ms). */
		settle: async (count: number, quiet = 700): Promise<ChangeEvent[]> => {
			// Arrival check; the quiet wait then checks that nothing more comes.
			await diagnosed(() => until(() => changes().length >= count));
			await sleep(quiet);
			expect(changes()).toHaveLength(count);
			return changes();
		},
	};
}

function json<T>(args: readonly string[], cwd: string, m: M): T {
	const envelope = JSON.parse(shipfr([...args, "--json"], cwd, m).stdout) as Envelope<T>;
	if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
	return envelope.data;
}

const revisionOf = (m: M, cwd: string, ref: string): string | null =>
	json<{ issue: { revision: string | null } }>(["issue", "show", ref], cwd, m).issue.revision;

/** A copy of ATL-42 as issue number `n`, with its own uid. */
function issueText(atlas: string, n: number, extra = ""): string {
	return readFileSync(join(atlas, ...ISSUES, "ATL-42-add-email-sign-in.md"), "utf8")
		.replace(
			'uid: "019b3fa1-2ce8-7000-8000-000000000042"',
			`uid: "019b3fa1-2ce8-7000-8000-${String(n).padStart(12, "0")}"`,
		)
		.replace('id: "ATL-42"', `id: "ATL-${n}"`)
		.concat(extra);
}

const uidOf = (n: number): string => `019b3fa1-2ce8-7000-8000-${String(n).padStart(12, "0")}`;

/** Runs the built binary without blocking this process, which may be running the service it talks to. */
function shipfrAsync(args: readonly string[], cwd: string, m: M): Promise<{ code: number | null }> {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [bin, ...args], {
			cwd,
			env: { PATH: process.env.PATH, HOME: m.home, SHIPFR_HOME: m.data, NO_COLOR: "1" },
			stdio: "ignore",
		});
		child.once("error", reject);
		child.once("exit", (code) => resolve({ code }));
	});
}

/** Runs the service in this process with the given watch seams; the CLI and MCP find it through its record. */
async function serveHere(m: M, watch: NonNullable<Parameters<typeof createServing>[0]["watch"]>) {
	const env = { HOME: m.home, SHIPFR_HOME: m.data };
	const log: string[] = [];
	const control: ServiceControl = createServiceControl({
		files: createServiceFiles(m.data),
		version: VERSION,
		env,
		pid: process.pid,
		serving: createServing({ env, platform: process.platform, home: m.home, watch }, (line) =>
			log.push(String(line)),
		),
		log: (line) => log.push(line),
		// The service runs in this process, so `stop` must not wait for this pid to exit.
		alive: () => false,
	});
	for (const port of testPorts()) {
		const served = await control.serve({ port });
		if (served.ok) {
			cleanups.push(async () => {
				await control.stop();
			});
			return { log };
		}
		if (!served.error.message.includes("EADDRINUSE")) throw new Error(served.error.message);
	}
	throw new Error("no free test port");
}

describe("edits made outside ShipFR while the service runs", () => {
	it("gives one external event within 2 s for a new, an edited, a renamed and a deleted issue file, and an edited descriptor", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		await startService(m);
		const stream = await follow(m);
		const project = { uid: ATLAS_UID, key: "ATL", path: atlas };
		const issues = join(atlas, ...ISSUES);

		let wroteAt = Date.now();
		writeFileSync(join(issues, "ATL-50-new.md"), issueText(atlas, 50));
		let [created] = (await stream.settle(1)).slice(-1);
		await within2s(stream.arrived, 0, wroteAt);
		expect(created).toMatchObject({
			kind: "issue.created",
			origin: "external",
			project,
			issue: { uid: uidOf(50), id: "ATL-50", file: "ATL-50-new.md", previous_file: null },
			revision: revisionOf(m, atlas, "ATL-50"),
			fields: null,
		});

		wroteAt = Date.now();
		appendFileSync(join(issues, "ATL-42-add-email-sign-in.md"), "\nA line from an editor.\n");
		[created] = (await stream.settle(2)).slice(-1);
		await within2s(stream.arrived, 1, wroteAt);
		expect(created).toMatchObject({
			kind: "issue.edited",
			origin: "external",
			project,
			issue: {
				uid: "019b3fa1-2ce8-7000-8000-000000000042",
				id: "ATL-42",
				file: "ATL-42-add-email-sign-in.md",
				previous_file: null,
			},
			revision: revisionOf(m, atlas, "ATL-42"),
			fields: null,
		});

		wroteAt = Date.now();
		renameSync(join(issues, "ATL-50-new.md"), join(issues, "ATL-50-renamed.md"));
		[created] = (await stream.settle(3)).slice(-1);
		await within2s(stream.arrived, 2, wroteAt);
		expect(created).toMatchObject({
			kind: "issue.renamed",
			origin: "external",
			issue: {
				uid: uidOf(50),
				id: "ATL-50",
				file: "ATL-50-renamed.md",
				previous_file: "ATL-50-new.md",
			},
			revision: revisionOf(m, atlas, "ATL-50"),
		});

		wroteAt = Date.now();
		rmSync(join(issues, "ATL-50-renamed.md"));
		[created] = (await stream.settle(4)).slice(-1);
		await within2s(stream.arrived, 3, wroteAt);
		expect(created).toMatchObject({
			kind: "issue.deleted",
			origin: "external",
			issue: { uid: uidOf(50), id: "ATL-50", file: "ATL-50-renamed.md", previous_file: null },
			revision: null,
		});

		wroteAt = Date.now();
		const descriptor = join(atlas, ".shipfr", "project.md");
		writeFileSync(descriptor, readFileSync(descriptor, "utf8").replace("Atlas", "Atlas, renamed"));
		[created] = (await stream.settle(5)).slice(-1);
		await within2s(stream.arrived, 4, wroteAt);
		const shown = json<{ descriptor: { revision: string } }>(["project", "show"], atlas, m);
		expect(created).toMatchObject({
			kind: "project.edited",
			origin: "external",
			project,
			issue: null,
			revision: shown.descriptor.revision,
		});
	});

	// SHIP-11.6: on macOS a file that was ever hard-linked gives no watch event when it is deleted; ShipFR's create
	// leaves a file that never was, so deleting it shows like any other delete.
	it("gives issue.deleted within 2 s for a file `issue create` made through the service, after exactly one issue.created", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		await startService(m);
		const stream = await follow(m);
		const created = json<{ issue: IssueDetail }>(
			["issue", "create", "--title", "Pack the bags"],
			atlas,
			m,
		).issue;
		const [event] = await stream.settle(1, 1000);
		expect(event).toMatchObject({
			kind: "issue.created",
			origin: "shipfr",
			issue: { id: created.id, file: basename(created.file) },
			revision: created.revision,
		});
		// The file in place is the copy renamed over the linked one: the time `create` reports is the one a list reads.
		const listed = json<{ issues: IssueSummary[] }>(["issue", "list"], atlas, m).issues.find(
			(issue) => issue.id === created.id,
		);
		expect(listed).toMatchObject({ revision: created.revision, updated_at: created.updated_at });

		const wroteAt = Date.now();
		rmSync(join(atlas, created.file));
		const [deleted] = (await stream.settle(2)).slice(-1);
		await within2s(stream.arrived, 1, wroteAt);
		expect(deleted).toMatchObject({
			kind: "issue.deleted",
			origin: "external",
			issue: { id: created.id, file: basename(created.file) },
			revision: null,
		});
	});

	it("gives issue.deleted within 2 s for a file `issue create` made with no service running", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		const created = json<{ issue: IssueDetail }>(
			["issue", "create", "--title", "Pack the bags"],
			atlas,
			m,
		).issue;
		await startService(m);
		const stream = await follow(m);
		// Past the new watcher's own full comparison (300 ms), so the delete is the watcher's to report.
		await sleep(600);
		const wroteAt = Date.now();
		rmSync(join(atlas, created.file));
		const [deleted] = await stream.settle(1);
		await within2s(stream.arrived, 0, wroteAt);
		expect(deleted).toMatchObject({
			kind: "issue.deleted",
			origin: "external",
			issue: { id: created.id, file: basename(created.file) },
		});
	});

	it("gives exactly one event, not external, for each of 20 writes through the service", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		await startService(m);
		const stream = await follow(m);
		for (let i = 1; i <= 20; i += 1) {
			const ref = i % 2 === 0 ? "ATL-42" : "ATL-9";
			expect(shipfr(["issue", "edit", ref, "--assignee", `agent-${i}`], atlas, m).code).toBe(0);
		}
		await stream.settle(20, 1000);
		// One more change, made outside, is the very next event: nothing came from the watcher in between.
		appendFileSync(join(atlas, ...ISSUES, "ATL-9-write-the-readme.md"), "\nMore.\n");
		const all = await stream.settle(21);
		expect(all.slice(0, 20).every((c) => c.origin === "shipfr" && c.kind === "issue.edited")).toBe(
			true,
		);
		expect(all[20]).toMatchObject({ origin: "external", issue: { id: "ATL-9" } });
	});

	it("gives at most one event per changed file for a burst of 50, and at most two for a file written twice", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		const issues = join(atlas, ...ISSUES);
		for (let n = 100; n < 150; n += 1)
			writeFileSync(join(issues, `ATL-${n}.md`), issueText(atlas, n));
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		await startService(m);
		const stream = await follow(m);

		for (let n = 100; n < 150; n += 1) {
			writeFileSync(join(issues, `ATL-${n}.md`), issueText(atlas, n, "\nRewritten.\n"));
		}
		const burst = await stream.settle(50);
		expect(new Set(burst.map((c) => c.issue?.file)).size).toBe(50);
		expect(burst.every((c) => c.kind === "issue.edited" && c.origin === "external")).toBe(true);
		expect(burst.some((c) => c.issue?.id === "ATL-42")).toBe(false);

		writeFileSync(join(issues, "ATL-100.md"), issueText(atlas, 100, "\nOnce.\n"));
		writeFileSync(join(issues, "ATL-100.md"), issueText(atlas, 100, "\nTwice.\n"));
		await diagnosed(() => until(() => stream.changes().length > 50));
		await sleep(700);
		const twice = stream.changes().slice(50);
		expect(twice.length).toBeGreaterThanOrEqual(1);
		expect(twice.length).toBeLessThanOrEqual(2);
		expect(twice.at(-1)?.revision).toBe(revisionOf(m, atlas, "ATL-100"));
	});

	it("gives one event per file a git checkout changes, and none for the files it leaves alone", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		const issues = join(atlas, ...ISSUES);
		const git = (...args: string[]) => {
			const run = spawnSync(
				"git",
				[
					"-c",
					"user.name=t",
					"-c",
					"user.email=t@example.invalid",
					"-c",
					"commit.gpgsign=false",
					...args,
				],
				{ cwd: atlas, env: { PATH: process.env.PATH, HOME: m.home }, encoding: "utf8" },
			);
			if (run.status !== 0) throw new Error(run.stderr);
		};
		for (let n = 100; n < 150; n += 1)
			writeFileSync(join(issues, `ATL-${n}.md`), issueText(atlas, n));
		git("init", "-q", "-b", "main");
		git("add", "-A");
		git("commit", "-q", "-m", "one");
		git("checkout", "-q", "-b", "other");
		for (let n = 100; n < 150; n += 1) {
			writeFileSync(join(issues, `ATL-${n}.md`), issueText(atlas, n, "\nOn the other branch.\n"));
		}
		git("commit", "-q", "-am", "two");
		git("checkout", "-q", "main");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		await startService(m);
		const stream = await follow(m);

		git("checkout", "-q", "other");
		const burst = await stream.settle(50);
		expect(new Set(burst.map((c) => c.issue?.file)).size).toBe(50);
		expect(burst.every((c) => c.kind === "issue.edited" && c.origin === "external")).toBe(true);
		for (const change of burst.slice(0, 3)) {
			expect(change.revision).toBe(revisionOf(m, atlas, change.issue?.id ?? ""));
		}
	});

	it("watches a project added while it runs, and a relocated one at its new folder only", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		const plain = m.project("plain");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		await startService(m);
		const stream = await follow(m);

		const plainUid = json<{ project: { uid: string } }>(
			["project", "add", "--init", "--key", "PLN"],
			plain,
			m,
		).project.uid;
		mkdirSync(join(plain, ...ISSUES), { recursive: true });
		writeFileSync(join(plain, ...ISSUES, "PLN-1.md"), "---\nschema_version: 1\n---\n");
		let all = await stream.settle(2);
		expect(all[0]).toMatchObject({ kind: "project.added", origin: "shipfr" });
		expect(all[1]).toMatchObject({
			kind: "issue.created",
			origin: "external",
			project: { uid: plainUid, path: plain },
			issue: { file: "PLN-1.md" },
		});

		const moved = join(m.home, "dev", "atlas-moved");
		renameSync(atlas, moved);
		expect(shipfr(["project", "relocate"], moved, m).code).toBe(0);
		all = await stream.settle(3);
		// An unchanged move gives the relocate and nothing for its issues.
		expect(all[2]).toMatchObject({ kind: "project.relocated", project: { path: moved } });

		appendFileSync(join(moved, ...ISSUES, "ATL-9-write-the-readme.md"), "\nMoved.\n");
		all = await stream.settle(4);
		expect(all[3]).toMatchObject({
			kind: "issue.edited",
			origin: "external",
			project: { uid: ATLAS_UID, path: moved },
			issue: { id: "ATL-9" },
		});

		// A new folder at the old path is not watched.
		mkdirSync(join(atlas, ...ISSUES), { recursive: true });
		writeFileSync(
			join(atlas, ".shipfr", "project.md"),
			readFileSync(join(moved, ".shipfr", "project.md")),
		);
		writeFileSync(join(atlas, ...ISSUES, "ATL-9-write-the-readme.md"), "changed\n");
		await stream.settle(4, 1200);
	});

	it("reconciles when the watcher fails: the changes it missed, once each, and nothing for the rest", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		const issues = join(atlas, ...ISSUES);
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		// A watcher that drops every event, as an overflow would, and can be made to fail: the service learns of a change
		// only by comparing files. Its events never reach the service, so a late one (a busy fseventsd delivers the
		// setup's own a second or more late) can't make it compare early.
		const sends: ((hint: Parameters<Parameters<WatchFolders>[1]>[0]) => void)[] = [];
		const folders: WatchFolders = (root, onHint) => {
			sends.push(onHint);
			return watchProjectFolders(root, () => undefined);
		};
		const { log } = await serveHere(m, { folders });
		const stream = await follow(m);
		// Past the full look the service takes just after a watcher starts.
		await sleep(500);

		for (const round of [1, 2]) {
			appendFileSync(join(issues, "ATL-9-write-the-readme.md"), `\nMissed ${round}.\n`);
			appendFileSync(join(issues, "ATL-31-design-the-session-flow.md"), `\nMissed ${round}.\n`);
			writeFileSync(join(issues, `ATL-${60 + round}.md`), issueText(atlas, 60 + round));
			await sleep(800);
			expect(stream.changes()).toHaveLength((round - 1) * 3);
			sends.at(-1)?.({ kind: "failed", message: "overflow (test)" });
			const all = await stream.settle(round * 3);
			expect(
				all
					.slice(-3)
					.map((c) => [c.kind, c.origin, c.issue?.file])
					.sort(),
			).toStrictEqual(
				[
					["issue.created", "external", `ATL-${60 + round}.md`],
					["issue.edited", "external", "ATL-31-design-the-session-flow.md"],
					["issue.edited", "external", "ATL-9-write-the-readme.md"],
				].sort(),
			);
		}
		expect(log.filter((line) => line.includes("overflow (test); watching again"))).toHaveLength(2);
	});

	it("catches a watcher that went quiet without an error on the sweep", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		const folders: WatchFolders = (root) => {
			// Reports nothing, ever, as a watcher does on macOS after its folder moved.
			const real = watchProjectFolders(root, () => undefined);
			return real;
		};
		await serveHere(m, { folders, sweepMs: 500 });
		const stream = await follow(m);
		appendFileSync(join(atlas, ...ISSUES, "ATL-9-write-the-readme.md"), "\nQuiet.\n");
		const [found] = await stream.settle(1);
		expect(found).toMatchObject({
			kind: "issue.edited",
			origin: "external",
			issue: { id: "ATL-9" },
		});
	});

	it("makes a CLI and an MCP write that arrive during a slow reconcile wait for it, and succeed", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		const atl9 = revisionOf(m, atlas, "ATL-9");
		let slow = false;
		let held = 0;
		const { log } = await serveHere(m, {
			hold: async () => {
				if (!slow) return;
				held += 1;
				await sleep(1200);
			},
		});
		const stream = await follow(m);
		const transport = new StdioClientTransport({
			command: process.execPath,
			args: [bin, "mcp", "start"],
			cwd: atlas,
			env: { PATH: process.env.PATH ?? "", HOME: m.home, SHIPFR_HOME: m.data, NO_COLOR: "1" },
			stderr: "pipe",
		});
		const agent = new Client({ name: "shipfr-test", version: "0" });
		await agent.connect(transport);
		cleanups.push(() => agent.close().catch(() => undefined));

		slow = true;
		appendFileSync(join(atlas, ...ISSUES, "ATL-42-add-email-sign-in.md"), "\nFrom an editor.\n");
		await diagnosed(() => until(() => held === 1));
		slow = false;
		const started = Date.now();
		const [cli, mcp] = await Promise.all([
			shipfrAsync(["issue", "edit", "ATL-42", "--priority", "low"], atlas, m),
			agent.callTool({
				name: "issue_edit",
				arguments: { ref: "ATL-9", status: "in_progress", expected_revision: atl9 },
			}),
		]);
		expect(cli.code).toBe(0);
		expect((mcp.structuredContent as { ok: boolean }).ok).toBe(true);
		expect(Date.now() - started).toBeGreaterThan(300);
		const all = await stream.settle(3);
		expect(all[0]).toMatchObject({
			kind: "issue.edited",
			origin: "external",
			issue: { id: "ATL-42" },
		});
		expect(
			all
				.slice(1)
				.map((c) => [c.origin, c.issue?.id])
				.sort(),
		).toStrictEqual([
			["shipfr", "ATL-42"],
			["shipfr", "ATL-9"],
		]);
		expect(log.some((line) => line.includes("locked"))).toBe(false);
	});
});
