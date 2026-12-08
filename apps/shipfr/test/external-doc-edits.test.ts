import {
	appendFileSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createServiceClient } from "@shipfr/client";
import type { Envelope, ServiceControl, ServiceEvent } from "@shipfr/contracts";
import type { WatchFolders } from "@shipfr/service";
import { createServiceFiles, createServiceSettings, watchProjectFolders } from "@shipfr/store";
import { afterEach, describe, expect, it } from "vitest";
import { diagnosed, witness } from "../../../test/file-events.ts";
import { createLogFunnel, createServing } from "../src/compose.ts";
import { createServiceControl } from "../src/service-control.ts";
import { machine, VERSION } from "./harness.ts";
import {
	liveChange,
	serveOnTestPort,
	serviceFiles,
	shipfr,
	startService,
	until,
} from "./service-harness.ts";

// SHIP-13.12: while the service runs, a document changed in a mounted folder by any editor reaches every subscribed
// client as one `document.changed`, within the bounds issues have (ADR 0006); excluded folders never report, and the
// watching follows the mounts. The tests at the end drop the file events, as a busy macOS fseventsd does, or cap the
// watched folders, and show the stat checks find the changes within their bounds.
// The file waits for file events, so it runs after the rest of the suite, one file at a time (vitest.config.ts, project
// shipfr-watch). Each wait is an arrival check (service-harness `until`, 10 s) unless it is marked a speed budget. A
// live change made with the built service running has 2 s, or 5 s when the system was late with it (service-harness
// `liveChange`); the in-process tests at the end hold the stat checks to their own bounds.

type M = ReturnType<typeof machine>;
type ChangeEvent = Extract<ServiceEvent, { type: "change" }>;

const ATLAS_UID = "019b3fa1-2ce8-7000-8000-000000000001";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Speed budget: the change at `index` arrived within `ms` of the write at `wroteAt`. */
function within(
	arrived: readonly number[],
	index: number,
	wroteAt: number,
	ms: number,
): Promise<void> {
	return diagnosed(async () => {
		expect((arrived[index] ?? Number.POSITIVE_INFINITY) - wroteAt).toBeLessThan(ms);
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
		/** Waits for `count` changes in all, then long enough for any other to come. */
		settle: async (count: number, quiet = 700): Promise<ChangeEvent[]> => {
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

const revisionOf = (m: M, cwd: string, path: string): string =>
	json<{ document: { revision: string } }>(["doc", "show", path], cwd, m).document.revision;

/** Atlas, registered, with `docs/` (a guide, `api/`, an excluded `drafts/`, `node_modules/` and `.git/`) mounted. */
function atlasWithDocs(m: M): string {
	const atlas = m.project("atlas");
	const docs = join(atlas, "docs");
	for (const folder of ["api", "drafts", join("node_modules", "x"), ".git"]) {
		mkdirSync(join(docs, folder), { recursive: true });
	}
	writeFileSync(join(docs, "guide.md"), "# Guide\n");
	writeFileSync(join(docs, "api", "http.md"), "# HTTP\n");
	writeFileSync(join(docs, "drafts", "wip.md"), "# WIP\n");
	expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
	expect(shipfr(["doc", "mount", "docs", "--exclude", "drafts"], atlas, m).code).toBe(0);
	return atlas;
}

/** Runs the service in this process with the given watch seams; the CLI finds it through its record. */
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

const project = (atlas: string) => ({ uid: ATLAS_UID, key: "ATL", path: atlas });

describe("mounted documents edited outside ShipFR while the service runs", () => {
	it("gives one document.changed within 2 s (5 s when the system was late) for a new, an edited, a renamed and a deleted document", async () => {
		const m = machine();
		const atlas = atlasWithDocs(m);
		const docs = join(atlas, "docs");
		await startService(m);
		const stream = await follow(m);
		// Past the new watchers' own full comparison.
		await sleep(600);

		let wroteAt = Date.now();
		writeFileSync(join(docs, "api", "new.md"), "# New\n");
		let [last] = (await stream.settle(1)).slice(-1);
		await stream.live(0, wroteAt, "new.md");
		expect(last).toStrictEqual({
			type: "change",
			cursor: last?.cursor,
			at: last?.at,
			kind: "document.changed",
			origin: "external",
			project: project(atlas),
			issue: null,
			document: { path: "docs/api/new.md", mount: "docs", previous_path: null },
			revision: revisionOf(m, atlas, "docs/api/new.md"),
			fields: null,
		});

		wroteAt = Date.now();
		appendFileSync(join(docs, "guide.md"), "\nA line from an editor.\n");
		[last] = (await stream.settle(2)).slice(-1);
		await stream.live(1, wroteAt, "guide.md");
		expect(last).toMatchObject({
			kind: "document.changed",
			document: { path: "docs/guide.md", mount: "docs", previous_path: null },
			revision: revisionOf(m, atlas, "docs/guide.md"),
		});

		wroteAt = Date.now();
		renameSync(join(docs, "api", "new.md"), join(docs, "api", "renamed.md"));
		[last] = (await stream.settle(3)).slice(-1);
		await stream.live(2, wroteAt, "renamed.md");
		expect(last).toMatchObject({
			kind: "document.changed",
			document: { path: "docs/api/renamed.md", previous_path: "docs/api/new.md" },
			revision: revisionOf(m, atlas, "docs/api/renamed.md"),
		});

		wroteAt = Date.now();
		rmSync(join(docs, "api", "renamed.md"));
		[last] = (await stream.settle(4)).slice(-1);
		await stream.live(3, wroteAt, "renamed.md");
		expect(last).toMatchObject({
			kind: "document.changed",
			document: { path: "docs/api/renamed.md", previous_path: null },
			revision: null,
		});
	});

	// SHIP-148.2: the start takes the documents as seen before it answers, and its first looks take turns with requests,
	// so an issue file and a document edited the moment it answers are each reported once, even while those looks run.
	it("reports an issue file and a document edited outside ShipFR the moment a start answers, once each", async () => {
		const m = machine();
		const atlas = atlasWithDocs(m);
		const issues = join(atlas, ".shipfr", "issues");
		const pages = join(atlas, "docs", "api");
		// Enough of each that the first looks take several turns of the service's loop.
		const template = readFileSync(join(issues, "ATL-42-add-email-sign-in.md"), "utf8");
		for (let n = 1000; n < 1300; n++) {
			writeFileSync(
				join(issues, `ATL-${n}-copy.md`),
				template
					.replace("000000000042", String(n).padStart(12, "0"))
					.replace('id: "ATL-42"', `id: "ATL-${n}"`),
			);
			writeFileSync(join(pages, `page-${n}.md`), `# Page ${n}\n`);
		}
		await startService(m);
		const stream = await follow(m);

		const wroteAt = Date.now();
		appendFileSync(join(issues, "ATL-1150-copy.md"), "\nEdited just after the start.\n");
		appendFileSync(join(pages, "page-1150.md"), "\nEdited just after the start.\n");
		const all = await stream.settle(2);
		const issue = all.findIndex((c) => c.kind === "issue.edited");
		const document = all.findIndex((c) => c.kind === "document.changed");
		expect(all[issue]).toMatchObject({
			origin: "external",
			issue: { id: "ATL-1150", file: "ATL-1150-copy.md" },
		});
		expect(all[document]).toMatchObject({
			origin: "external",
			document: { path: "docs/api/page-1150.md", previous_path: null },
			revision: revisionOf(m, atlas, "docs/api/page-1150.md"),
		});
		await stream.live(issue, wroteAt, "ATL-1150-copy.md");
		await stream.live(document, wroteAt, "page-1150.md");
	});

	it("gives nothing for an excluded folder, node_modules, .git or a file that isn't Markdown", async () => {
		const m = machine();
		const atlas = atlasWithDocs(m);
		const docs = join(atlas, "docs");
		await startService(m);
		const stream = await follow(m);
		await sleep(600);
		writeFileSync(join(docs, "drafts", "wip.md"), "# WIP, edited\n");
		writeFileSync(join(docs, "drafts", "more.md"), "# More\n");
		writeFileSync(join(docs, "node_modules", "x", "README.md"), "# x\n");
		writeFileSync(join(docs, ".git", "HEAD.md"), "x\n");
		writeFileSync(join(docs, "notes.txt"), "x\n");
		await sleep(300);
		// One more change is the very next event: nothing came for the others.
		appendFileSync(join(docs, "guide.md"), "\nLast.\n");
		const all = await stream.settle(1, 1500);
		expect(
			all.map((c) => (c.kind === "document.changed" ? c.document.path : c.kind)),
		).toStrictEqual(["docs/guide.md"]);
	});

	it("follows a mount and an unmount through ShipFR, and a hand edit of the mounts", async () => {
		const m = machine();
		const atlas = atlasWithDocs(m);
		mkdirSync(join(atlas, "notes"));
		writeFileSync(join(atlas, "notes", "a.md"), "# A\n");
		mkdirSync(join(atlas, "wiki"));
		writeFileSync(join(atlas, "wiki", "home.md"), "# Home\n");
		await startService(m);
		const stream = await follow(m);
		await sleep(600);

		// Mounting gives the descriptor's change only: the documents now in view are not news.
		expect(shipfr(["doc", "mount", "notes"], atlas, m).code).toBe(0);
		const [mounted] = await stream.settle(1, 1000);
		expect(mounted).toMatchObject({
			kind: "project.edited",
			origin: "shipfr",
			fields: ["documentation"],
		});
		let wroteAt = Date.now();
		appendFileSync(join(atlas, "notes", "a.md"), "\nEdited.\n");
		let [last] = (await stream.settle(2)).slice(-1);
		await stream.live(1, wroteAt, "a.md");
		expect(last).toMatchObject({
			kind: "document.changed",
			document: { path: "notes/a.md", mount: "notes" },
		});

		// Unmounted: its documents leave view with no event, and edits there give none.
		expect(shipfr(["doc", "unmount", "notes"], atlas, m).code).toBe(0);
		await stream.settle(3, 1000);
		appendFileSync(join(atlas, "notes", "a.md"), "\nEdited after the unmount.\n");
		await sleep(1500);
		expect(stream.changes()).toHaveLength(3);

		// A hand edit of `documentation`: one external project.edited, and the new mount is watched.
		const descriptor = join(atlas, ".shipfr", "project.md");
		writeFileSync(
			descriptor,
			readFileSync(descriptor, "utf8").replace(
				"documentation:\n",
				"documentation:\n  - key: wiki\n    path: wiki\n",
			),
		);
		[last] = (await stream.settle(4, 1000)).slice(-1);
		expect(last).toMatchObject({ kind: "project.edited", origin: "external" });
		wroteAt = Date.now();
		appendFileSync(join(atlas, "wiki", "home.md"), "\nEdited.\n");
		[last] = (await stream.settle(5)).slice(-1);
		await stream.live(4, wroteAt, "home.md");
		expect(last).toMatchObject({
			kind: "document.changed",
			document: { path: "wiki/home.md", mount: "wiki" },
		});
	});
});

describe("document changes found by the stat checks (SHIP-13.12)", () => {
	it("finds a document change whose file events were dropped, the first within 5.5 s and the next within 2 s", async () => {
		const m = machine();
		const atlas = atlasWithDocs(m);
		const docs = join(atlas, "docs");
		// The store's real watcher with every file event dropped: only a failure and the stat checks reach the service.
		const deaf: WatchFolders = (root, onHint, mounts) =>
			watchProjectFolders(
				root,
				(hint) => {
					if (hint.kind === "failed") onHint(hint);
				},
				mounts,
			);
		await serveHere(m, { folders: deaf });
		const stream = await follow(m);
		await sleep(500);

		let wroteAt = Date.now();
		appendFileSync(join(docs, "guide.md"), "\nDropped.\n");
		await stream.settle(1, 0);
		await within(stream.arrived, 0, wroteAt, 5500);

		wroteAt = Date.now();
		writeFileSync(join(docs, "api", "dropped.md"), "# Dropped too\n");
		await stream.settle(2, 0);
		await within(stream.arrived, 1, wroteAt, 2000);
		await sleep(1500);
		expect(
			stream.changes().map((c) => (c.kind === "document.changed" ? c.document.path : c.kind)),
		).toStrictEqual(["docs/guide.md", "docs/api/dropped.md"]);
	});

	// Folder by folder, as off macOS (macOS watches each mount by one recursive watcher, so nothing is capped there).
	it("watches no more folders than the cap, says so once, and still finds a change beyond it within 5.5 s", async () => {
		const m = machine();
		const atlas = atlasWithDocs(m);
		const docs = join(atlas, "docs");
		const capped: WatchFolders = (root, onHint, mounts) =>
			watchProjectFolders(root, onHint, mounts, { mountFolderCap: 1, recursive: false });
		const { log } = await serveHere(m, { folders: capped });
		const stream = await follow(m);
		await sleep(500);
		expect(log.filter((line) => line.includes("mount folders"))).toHaveLength(1);
		expect(log.find((line) => line.includes("mount folders"))).toContain(
			"2 mount folders, watching 1",
		);

		const wroteAt = Date.now();
		appendFileSync(join(docs, "api", "http.md"), "\nBeyond the cap.\n");
		const [found] = await stream.settle(1, 0);
		await within(stream.arrived, 0, wroteAt, 5500);
		expect(found).toMatchObject({
			kind: "document.changed",
			document: { path: "docs/api/http.md" },
		});
		// A change beyond the cap is not a dropped event: the checks stay at every 5 s.
		expect(log.some((line) => line.includes("no file event"))).toBe(false);
	});
});
