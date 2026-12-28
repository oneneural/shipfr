import { spawn, spawnSync } from "node:child_process";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import {
	appendFileSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { createServiceClient } from "@shipfr/client";
import {
	API_ROUTES,
	type Envelope,
	type IssueDetail,
	type IssueSummary,
	type ServiceControl,
	type ServiceEvent,
} from "@shipfr/contracts";
import type { WatchFolders } from "@shipfr/service";
import { createServiceFiles, createServiceSettings, watchProjectFolders } from "@shipfr/store";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { diagnosed, witness } from "../../../test/file-events.ts";
import { createLogFunnel, createServing } from "../src/compose.ts";
import { createServiceControl } from "../src/service-control.ts";
import { machine, VERSION } from "./harness.ts";
import {
	bin,
	liveChange,
	serveOnTestPort,
	serviceFiles,
	shipfr,
	startService,
	until,
} from "./service-harness.ts";

// SHIP-11.3: while the service runs, files changed outside ShipFR (a plain write, mv, rm, git) reach every subscribed
// client as one change marked external, and the service's own writes are never reported a second time. Most tests run
// the built binary's service; the fault and slow-reconcile tests run the same service in this process, with the
// test-only seams of `AppIo.watch`.
// The file waits for file events, so it runs after the rest of the suite, one file at a time (vitest.config.ts, project
// shipfr-watch). Each wait is an arrival check (service-harness `until`, 10 s) unless it is marked a speed budget: an
// outside change reaches a client within 2 s (SHIP-11), or within 5 s when the system was late with it: the service
// logged that a stat check found it (its event was dropped; SHIP-13.11), or the test's own watcher heard it late and the
// client had it within 2 s of that (service-harness `liveChange`). Either shows the watching, not the 60 s sweep,
// found it.
// SHIP-13.11: the tests at the end drop the watcher's events on purpose, as a busy macOS fseventsd does, and show the
// service's stat checks find the changes within their bounds; their budgets are stat checks, not file events.

type M = ReturnType<typeof machine>;
type ChangeEvent = Extract<ServiceEvent, { type: "change" }>;

const ATLAS_UID = "019b3fa1-2ce8-7000-8000-000000000001";
const ISSUES = [".shipfr", "issues"];

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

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
	// When the system announced each change, as a watcher of the test's own heard it.
	const system = witness(m.home);
	cleanups.push(() => system.close());
	await until(() => events.some((e) => e.type === "ready"));
	const changes = (): ChangeEvent[] => events.filter((e): e is ChangeEvent => e.type === "change");
	return {
		changes,
		arrived,
		/**
		 * Speed budget: the change at `index`, to the file `name`, arrived within 2 s of the write at `wroteAt`, or within
		 * 5 s when the system was late with it (`liveChange`).
		 */
		live: (index: number, wroteAt: number, name: string): Promise<void> =>
			diagnosed(async () =>
				liveChange(
					m,
					wroteAt,
					arrived[index] ?? Number.POSITIVE_INFINITY,
					system.announced(name, wroteAt),
				),
			),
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

/** Runs git in `cwd` with the machine's HOME and no signing, and fails on an error. */
function gitIn(m: M, cwd: string): (...args: string[]) => void {
	return (...args) => {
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
			{ cwd, env: childEnv({ PATH: process.env.PATH, HOME: m.home }), encoding: "utf8" },
		);
		if (run.status !== 0) throw new Error(run.stderr);
	};
}

/**
 * The store's real watcher with every file event dropped, as a busy macOS fseventsd drops them: only a failure and
 * the stat checks reach the service.
 */
const deaf: WatchFolders = (root, onHint) =>
	watchProjectFolders(root, (hint) => {
		if (hint.kind === "failed") onHint(hint);
	});

const uidOf = (n: number): string => `019b3fa1-2ce8-7000-8000-${String(n).padStart(12, "0")}`;

/** Runs the built binary without blocking this process, which may be running the service it talks to. */
function shipfrAsync(args: readonly string[], cwd: string, m: M): Promise<{ code: number | null }> {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [bin, ...args], {
			cwd,
			env: childEnv({ PATH: process.env.PATH, HOME: m.home, SHIPFR_HOME: m.data, NO_COLOR: "1" }),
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
	const logs = createLogFunnel((text) => log.push(text.trimEnd()));
	const control: ServiceControl = createServiceControl({
		files: createServiceFiles(m.data),
		settings: createServiceSettings(m.data),
		version: VERSION,
		env,
		pid: process.pid,
		serving: createServing({ env, platform: process.platform, home: m.home, watch }, logs.service),
		log: logs.service,
		// The service runs in this process, so `stop` must not wait for this pid to exit.
		alive: () => false,
	});
	await serveOnTestPort(control);
	cleanups.push(async () => {
		await control.stop();
	});
	return { log };
}

describe("edits made outside ShipFR while the service runs", () => {
	it("gives one external event within 2 s (5 s when a stat check found it) for a new, an edited, a renamed and a deleted issue file, and an edited descriptor", async () => {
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
		await stream.live(0, wroteAt, "ATL-50-new.md");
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
		await stream.live(1, wroteAt, "ATL-42-add-email-sign-in.md");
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
		await stream.live(2, wroteAt, "ATL-50-renamed.md");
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
		await stream.live(3, wroteAt, "ATL-50-renamed.md");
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
		await stream.live(4, wroteAt, "project.md");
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
	it("gives issue.deleted within the live budget for a file `issue create` made through the service, after exactly one issue.created", async () => {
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
		await stream.live(1, wroteAt, basename(created.file));
		expect(deleted).toMatchObject({
			kind: "issue.deleted",
			origin: "external",
			issue: { id: created.id, file: basename(created.file) },
			revision: null,
		});
	});

	it("gives request.created and request.resolved for an ask and an answer, and request.changed live for an outside edit (ADR 0029)", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		await startService(m);
		const stream = await follow(m);
		const asked = json<{ request: { id: string; uid: string; revision: string } }>(
			["issue", "ask", "ATL-42", "Which port?", "--answer-by", "anyone", "--actor", "ship-cl"],
			atlas,
			m,
		).request;
		const [created] = await stream.settle(1, 1000);
		expect(created).toMatchObject({
			kind: "request.created",
			origin: "shipfr",
			issue: { id: "ATL-42" },
			revision: asked.revision,
			request: {
				uid: asked.uid,
				id: "ATL-42-q1",
				file: ".shipfr/requests/ATL-42-q1.md",
				state: "pending",
			},
		});
		const answer = ["request", "answer", "ATL-42-q1", "--text", "4660.", "--actor", "jo"];
		json([...answer, "--expected-revision", asked.revision ?? ""], atlas, m);
		const [resolved] = (await stream.settle(2, 1000)).slice(-1);
		expect(resolved).toMatchObject({
			kind: "request.resolved",
			origin: "shipfr",
			request: {
				uid: asked.uid,
				id: "ATL-42-q1",
				file: ".shipfr/requests/ATL-42-q1-resolution.md",
				state: "answered",
			},
		});

		const file = join(atlas, ".shipfr", "requests", "ATL-42-q1.md");
		const wroteAt = Date.now();
		appendFileSync(file, "Edited by hand.\n");
		const [changed] = (await stream.settle(3)).slice(-1);
		await stream.live(2, wroteAt, "ATL-42-q1.md");
		expect(changed).toMatchObject({
			kind: "request.changed",
			origin: "external",
			issue: { id: "ATL-42" },
			request: {
				uid: asked.uid,
				id: "ATL-42-q1",
				file: ".shipfr/requests/ATL-42-q1.md",
				state: null,
			},
		});
	});

	it("gives control.created and control.acknowledged for a cancel and its acknowledgement, and control.changed live for an outside edit (ADR 0030)", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		await startService(m);
		json(
			[
				"execution",
				"start",
				"ATL-42",
				"--runner",
				"herdr",
				"--controls",
				"cancel",
				"--actor",
				"ship-cl",
			],
			atlas,
			m,
		);
		const stream = await follow(m);
		const asked = json<{ control: { id: string; uid: string; revision: string } }>(
			["execution", "cancel", "ATL-42", "--reason", "Port clash.", "--actor", "jo"],
			atlas,
			m,
		).control;
		const [created] = await stream.settle(1, 1000);
		expect(created).toMatchObject({
			kind: "control.created",
			origin: "shipfr",
			issue: { id: "ATL-42" },
			revision: asked.revision,
			control: {
				uid: asked.uid,
				id: "ATL-42-e1-c1",
				file: ".shipfr/controls/ATL-42-e1-c1.md",
				state: "pending",
			},
		});
		json(
			["control", "ack", "ATL-42-e1-c1", "--accept", "--runner", "herdr", "--actor", "herdr"],
			atlas,
			m,
		);
		const [acked] = (await stream.settle(2, 1000)).slice(-1);
		expect(acked).toMatchObject({
			kind: "control.acknowledged",
			origin: "shipfr",
			control: {
				uid: asked.uid,
				id: "ATL-42-e1-c1",
				file: ".shipfr/controls/ATL-42-e1-c1-ack.md",
				state: "accepted",
			},
		});

		const file = join(atlas, ".shipfr", "controls", "ATL-42-e1-c1.md");
		const wroteAt = Date.now();
		appendFileSync(file, "Edited by hand.\n");
		const [changed] = (await stream.settle(3)).slice(-1);
		await stream.live(2, wroteAt, "ATL-42-e1-c1.md");
		expect(changed).toMatchObject({
			kind: "control.changed",
			origin: "external",
			issue: { id: "ATL-42" },
			control: {
				uid: asked.uid,
				id: "ATL-42-e1-c1",
				file: ".shipfr/controls/ATL-42-e1-c1.md",
				state: null,
			},
		});
	});

	it("gives issue.deleted within the live budget for a file `issue create` made with no service running", async () => {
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
		await stream.live(0, wroteAt, basename(created.file));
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
		const git = gitIn(m, atlas);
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
		// A stat check (SHIP-13.11) can run between the move and the relocate and rightly report the project gone, then
		// back at its new folder (ADR 0006): two external project.edited, counted apart (as in events.test).
		const gap = (c: ChangeEvent): boolean => c.kind === "project.edited" && c.origin === "external";
		const rest = (): ChangeEvent[] => stream.changes().filter((c) => !gap(c));
		await diagnosed(() => until(() => rest().length >= 3));
		await sleep(700);
		const gaps = stream.changes().filter(gap);
		expect(gaps.map((c) => [c.project?.path, c.revision === null])).toStrictEqual(
			gaps.length === 0
				? []
				: [
						[atlas, true],
						[moved, false],
					],
		);
		all = rest();
		expect(all).toHaveLength(3);
		// An unchanged move gives the relocate and nothing for its issues.
		expect(all[2]).toMatchObject({ kind: "project.relocated", project: { path: moved } });

		appendFileSync(join(moved, ...ISSUES, "ATL-9-write-the-readme.md"), "\nMoved.\n");
		all = (await stream.settle(4 + gaps.length)).filter((c) => !gap(c));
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
		await stream.settle(4 + gaps.length, 1200);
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
		// Its stat checks find nothing either, so only the failure makes the service compare.
		const folders: WatchFolders = (root, onHint) => {
			sends.push(onHint);
			return { ...watchProjectFolders(root, () => undefined), check: () => null };
		};
		// The service's full look just after a watcher starts would find a round's writes before the failure does, so each
		// round waits for it: the first watcher's, then the one started again after round 1's failure.
		let looks = 0;
		const { log } = await serveHere(m, {
			folders,
			armLooked: () => {
				looks += 1;
			},
		});
		const stream = await follow(m);

		for (const round of [1, 2]) {
			await until(() => looks >= round);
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
			// Reports nothing, ever, as a watcher does on macOS after its folder moved; and no stat check finds anything,
			// so only the sweep can.
			const real = watchProjectFolders(root, () => undefined);
			return { ...real, check: () => null };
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
		// The reconcile holds the project lock until both edits have reached the service, not for a length of time: a
		// write waits up to 2 s for a lock and fails with store.locked after, so a fixed hold left the second edit, queued
		// behind it and the first edit, too little of that on a loaded runner (SHIP-389).
		let edits = 0;
		let bothArrived = (): void => undefined;
		const arrived = new Promise<void>((resolve) => {
			bothArrived = resolve;
		});
		const heard = (message: unknown): void => {
			const { request } = message as { request: { method?: string; url?: string } };
			if (request.method !== "POST" || request.url !== API_ROUTES.editIssue) return;
			edits += 1;
			if (edits === 2) bothArrived();
		};
		subscribe("http.server.request.start", heard);
		cleanups.push(() => {
			unsubscribe("http.server.request.start", heard);
		});
		let slow = false;
		let held = 0;
		let editsWhileHeld = 0;
		const { log } = await serveHere(m, {
			hold: async () => {
				if (!slow) return;
				held += 1;
				await arrived;
				editsWhileHeld = edits;
			},
		});
		const stream = await follow(m);
		const transport = new StdioClientTransport({
			command: process.execPath,
			args: [bin, "mcp", "start"],
			cwd: atlas,
			env: childEnv({
				PATH: process.env.PATH ?? "",
				HOME: m.home,
				SHIPFR_HOME: m.data,
				NO_COLOR: "1",
			}),
			stderr: "pipe",
		});
		const agent = new Client({ name: "shipfr-test", version: "0" });
		await agent.connect(transport);
		cleanups.push(() => agent.close().catch(() => undefined));

		slow = true;
		appendFileSync(join(atlas, ...ISSUES, "ATL-42-add-email-sign-in.md"), "\nFrom an editor.\n");
		await diagnosed(() => until(() => held === 1));
		slow = false;
		// The CLI's edit first, and the MCP one once it has arrived: a write waits 2 s for the reconcile, and on a busy
		// machine the CLI's process alone can take longer than that to start (SHIP-674).
		const byCli = shipfrAsync(["issue", "edit", "ATL-42", "--priority", "low"], atlas, m);
		await diagnosed(() => until(() => edits === 1));
		const [cli, mcp] = await Promise.all([
			byCli,
			agent.callTool({
				name: "issue_edit",
				arguments: { ref: "ATL-9", status: "in_progress", expected_revision: atl9 },
			}),
		]);
		expect(cli.code).toBe(0);
		expect(mcp.structuredContent, JSON.stringify(mcp.structuredContent)).toMatchObject({
			ok: true,
		});
		// Both arrived while the reconcile held the lock, so both waited for it.
		expect(editsWhileHeld).toBe(2);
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

describe("changes whose file events were dropped (SHIP-13.11)", () => {
	/** Speed budget of the stat checks: the change at `index` arrived within `ms` of the write at `wroteAt`. */
	const within = (arrived: readonly number[], index: number, wroteAt: number, ms: number): void => {
		expect((arrived[index] ?? Number.POSITIVE_INFINITY) - wroteAt).toBeLessThan(ms);
	};

	it("finds the first within 5.5 s and each after it within 2 s, once each", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		const issues = join(atlas, ...ISSUES);
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		await serveHere(m, { folders: deaf });
		const stream = await follow(m);
		// Past the full look and the check the service takes just after a watcher starts.
		await sleep(500);

		// While file events come, the checks run every 5 s: the first dropped change waits for the next one.
		let wroteAt = Date.now();
		appendFileSync(join(issues, "ATL-9-write-the-readme.md"), "\nDropped.\n");
		await stream.settle(1, 0);
		within(stream.arrived, 0, wroteAt, 5500);

		// Then every second, for as long as changes keep coming without their events.
		const steps: [string, () => void][] = [
			["create", () => writeFileSync(join(issues, "ATL-70.md"), issueText(atlas, 70))],
			[
				"edit",
				() => appendFileSync(join(issues, "ATL-42-add-email-sign-in.md"), "\nDropped too.\n"),
			],
			["rename", () => renameSync(join(issues, "ATL-70.md"), join(issues, "ATL-70-renamed.md"))],
			["delete", () => rmSync(join(issues, "ATL-70-renamed.md"))],
		];
		for (const [index, [, step]] of steps.entries()) {
			wroteAt = Date.now();
			step();
			await stream.settle(index + 2, 0);
			within(stream.arrived, index + 1, wroteAt, 2000);
		}
		await sleep(1500);
		expect(
			stream.changes().map((c) => [c.kind, c.origin, c.issue?.file, c.issue?.previous_file]),
		).toStrictEqual([
			["issue.edited", "external", "ATL-9-write-the-readme.md", null],
			["issue.created", "external", "ATL-70.md", null],
			["issue.edited", "external", "ATL-42-add-email-sign-in.md", null],
			["issue.renamed", "external", "ATL-70-renamed.md", "ATL-70.md"],
			["issue.deleted", "external", "ATL-70-renamed.md", null],
		]);
	});

	it("still finds them in a project paused by a branch switch, which only reads", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		const git = gitIn(m, atlas);
		git("init", "-q", "-b", "main");
		git("add", "-A");
		git("commit", "-q", "-m", "one");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		git("switch", "-q", "-c", "feature-x");
		await serveHere(m, { folders: deaf });
		const stream = await follow(m);
		// Paused (ADR 0008): a write is refused.
		expect(
			(await shipfrAsync(["issue", "edit", "ATL-9", "--priority", "low"], atlas, m)).code,
		).not.toBe(0);
		await sleep(500);

		const wroteAt = Date.now();
		appendFileSync(join(atlas, ...ISSUES, "ATL-9-write-the-readme.md"), "\nOn feature-x.\n");
		const [found] = await stream.settle(1);
		within(stream.arrived, 0, wroteAt, 5500);
		expect(found).toMatchObject({
			kind: "issue.edited",
			origin: "external",
			issue: { id: "ATL-9" },
		});
	});

	it("finds a change lost while another project's watcher starts, within a second", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		const plain = m.project("plain");
		const edited = join(atlas, ...ISSUES, "ATL-9-write-the-readme.md");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		// On macOS, while a watcher in the process starts or stops, the others lose their events for a moment. Here the
		// moment the plain project's watcher starts, ATL-9 is edited and its events are dropped for good.
		let wroteAt = 0;
		// The service has the project's path as the registry keeps it, which on Windows can be the long form of a
		// temporary folder's short (8.3) one: the same folder is told by its real path.
		const real = (path: string): string => {
			try {
				return realpathSync.native(path);
			} catch {
				return path;
			}
		};
		const plainReal = real(plain);
		const folders: WatchFolders = (root, onHint) => {
			if (wroteAt === 0 && real(root) === plainReal) {
				wroteAt = Date.now();
				appendFileSync(edited, "\nIn the window.\n");
			}
			return watchProjectFolders(root, (hint) => {
				if (hint.kind === "names" && hint.names.includes(basename(edited))) return;
				onHint(hint);
			});
		};
		await serveHere(m, { folders });
		const stream = await follow(m);
		await sleep(500);

		expect((await shipfrAsync(["project", "add", "--init", "--key", "PLN"], plain, m)).code).toBe(
			0,
		);
		const all = await stream.settle(2, 0);
		expect(wroteAt).toBeGreaterThan(0);
		const found = all.findIndex((c) => c.kind === "issue.edited");
		expect(all[found]).toMatchObject({ origin: "external", issue: { id: "ATL-9" } });
		// Well before the next regular check (5 s after the start), so the check after the watcher started found it.
		within(stream.arrived, found, wroteAt, 1000);
	});
});
