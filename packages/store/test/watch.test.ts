import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type WatchMount, watchMountOf } from "@shipfr/core";
import { afterEach, describe, expect, it } from "vitest";
import { ARRIVAL_MS, diagnosed, waitsForFileEvents } from "../../../test/file-events.ts";
import {
	createFileContentStore,
	type FolderHint,
	type FolderWatch,
	type WatchOptions,
	watchProjectFolders,
} from "../src/index.ts";

// SHIP-11.3: the folder watcher over real folders and `node:fs.watch`. It reports hints; deciding what changed is
// the reconciler's job, so these tests only check that each change is hinted, and nothing is for temporary files.
// Every wait here is an arrival check, not a speed budget (test/file-events.ts): this file runs after the rest of the
// suite, one file at a time (vitest.config.ts, project store-watch).

const made: string[] = [];
const open: FolderWatch[] = [];
afterEach(() => {
	for (const watch of open.splice(0)) watch.close();
	for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function project(withIssues = true): { root: string; issues: string } {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "shipfr-watch-")));
	made.push(root);
	const issues = join(root, ".shipfr", "issues");
	mkdirSync(withIssues ? issues : join(root, ".shipfr"), { recursive: true });
	writeFileSync(join(root, ".shipfr", "project.md"), "---\n---\n");
	return { root, issues };
}

function watching(root: string, mounts: readonly WatchMount[] = [], options: WatchOptions = {}) {
	const hints: FolderHint[] = [];
	const watch = watchProjectFolders(root, (hint) => hints.push(hint), mounts, options);
	open.push(watch);
	const names = (): string[] => hints.flatMap((h) => (h.kind === "names" ? h.names : []));
	const paths = (): string[] =>
		hints.flatMap((h) => (h.kind === "documents" && h.paths !== "all" ? h.paths : []));
	const folders = (): boolean =>
		hints.some((h) => h.kind === "documents" && h.paths === "all" && h.reason === "folders");
	return { hints, names, paths, folders, watch };
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Whether `check` came to hold within `ms`. */
async function holds(check: () => boolean, ms: number): Promise<boolean> {
	const deadline = Date.now() + ms;
	while (!check()) {
		if (Date.now() > deadline) return false;
		await pause(10);
	}
	return true;
}

/**
 * Arrival check. A busy macOS fseventsd can drop a change's event for good (SHIP-265), so this makes the change, and
 * makes it again every 3 s until `check` holds, up to ARRIVAL_MS. A watcher that never reports it fails every time.
 */
function untilMade(change: () => unknown, check: () => boolean, what = "timed out"): Promise<void> {
	return diagnosed(async () => {
		const deadline = Date.now() + ARRIVAL_MS;
		do {
			await change();
			if (await holds(check, Math.min(3_000, deadline - Date.now()))) return;
		} while (Date.now() < deadline);
		throw new Error(what);
	});
}

/**
 * Waits until the events of everything done so far have come, then forgets the hints. FSEvents (macOS) can deliver
 * the setup's own events, from before the watch began, a second or more later when fseventsd is busy, and a late
 * `issues` event makes the watcher start `issues/`'s watcher again, losing what comes with it. Events come in order,
 * so this rewrites `project.md` as it is and waits for its hint, then gives a watcher started again a moment to begin.
 * A write made while a watcher is starting can itself be lost, so it is made again every 3 s, within ARRIVAL_MS.
 */
async function settled(w: ReturnType<typeof watching>, root: string): Promise<void> {
	const descriptor = join(root, ".shipfr", "project.md");
	const hinted = (): boolean => w.hints.some((h) => h.kind === "names" && h.names.length === 0);
	w.hints.length = 0;
	await untilMade(
		() => writeFileSync(descriptor, readFileSync(descriptor)),
		hinted,
		"timed out settling",
	);
	await pause(150);
	w.hints.length = 0;
}

describe("watchProjectFolders", waitsForFileEvents, () => {
	it("hints an atomic write, a plain write, a rename and a delete by file name", async () => {
		const { root, issues } = project();
		const one = join(issues, "ATL-1-one.md");
		const moved = join(issues, "ATL-1-moved.md");
		const w = watching(root);
		await settled(w, root);
		await untilMade(
			() => {
				writeFileSync(join(issues, ".ATL-1-one.md.1.tmp"), "a");
				renameSync(join(issues, ".ATL-1-one.md.1.tmp"), one);
			},
			() => w.names().includes("ATL-1-one.md"),
		);
		w.hints.length = 0;
		await untilMade(
			() => writeFileSync(one, "b"),
			() => w.names().includes("ATL-1-one.md"),
		);
		w.hints.length = 0;
		await untilMade(
			() => {
				if (existsSync(moved)) renameSync(moved, one);
				renameSync(one, moved);
			},
			() => w.names().includes("ATL-1-one.md") && w.names().includes("ATL-1-moved.md"),
		);
		w.hints.length = 0;
		await untilMade(
			async () => {
				if (!existsSync(moved)) {
					writeFileSync(moved, "b");
					await settled(w, root);
				}
				rmSync(moved);
			},
			() => w.names().includes("ATL-1-moved.md"),
		);
		expect(w.watch.current()).toBe(true);
	});

	// SHIP-11.6: on macOS a file that was ever hard-linked gives no event when it is deleted, so ShipFR's own creates
	// must leave a file that never was.
	it("hints the delete of an issue file ShipFR created, by name", async () => {
		const { root, issues } = project();
		const file = join(issues, "ATL-1-one.md");
		const create = (): Promise<unknown> =>
			createFileContentStore().createIssueFile(root, "ATL-1-one.md", {
				fields: [{ key: "title", value: "One", quote: true }],
				body: "",
			});
		await create();
		const w = watching(root);
		await settled(w, root);
		// A delete made again is a new file created by ShipFR, its own events settled, then deleted. A file that gives
		// no event when deleted (SHIP-11.6) still fails every time.
		await untilMade(
			async () => {
				if (!existsSync(file)) {
					await create();
					await settled(w, root);
				}
				rmSync(file);
			},
			() => w.names().includes("ATL-1-one.md"),
		);
	});

	it("hints the delete of a descriptor ShipFR created", async () => {
		const root = realpathSync(mkdtempSync(join(tmpdir(), "shipfr-watch-")));
		made.push(root);
		mkdirSync(join(root, ".shipfr", "issues"), { recursive: true });
		const descriptor = join(root, ".shipfr", "project.md");
		const create = (): Promise<unknown> =>
			createFileContentStore().createDescriptor(root, [
				{ key: "name", value: "Atlas", quote: true },
			]);
		await create();
		const w = watching(root);
		await settled(w, root);
		await untilMade(
			async () => {
				if (!existsSync(descriptor)) {
					await create();
					await settled(w, root);
				}
				rmSync(descriptor);
			},
			() => w.hints.some((h) => h.kind === "names" && h.names.length === 0),
		);
	});

	it("never hints a temporary file or a name that isn't Markdown", async () => {
		const { root, issues } = project();
		const w = watching(root);
		await settled(w, root);
		await untilMade(
			() => {
				writeFileSync(join(issues, ".ATL-2.md.9.tmp"), "a");
				writeFileSync(join(issues, "notes.txt"), "a");
				writeFileSync(join(issues, "ATL-3-three.md"), "a");
			},
			() => w.names().includes("ATL-3-three.md"),
		);
		await pause(150);
		expect(w.names().filter((name) => name !== "ATL-3-three.md")).toStrictEqual([]);
	});

	it("hints the descriptor as no issue names", async () => {
		const { root } = project();
		const w = watching(root);
		await settled(w, root);
		await untilMade(
			() => writeFileSync(join(root, ".shipfr", "project.md"), "---\nname: x\n---\n"),
			() => w.hints.some((h) => h.kind === "names" && h.names.length === 0),
		);
	});

	it("hints a workflow file as the project's own files, in a workflows folder made after it started (SHIP-272)", async () => {
		const { root } = project();
		const workflows = join(root, ".shipfr", "workflows");
		const own = (): boolean => w.hints.some((h) => h.kind === "names" && h.names.length === 0);
		const w = watching(root);
		await settled(w, root);
		await untilMade(() => mkdirSync(workflows, { recursive: true }), own);
		// A watcher just started can miss its first moments; the service looks at every file once more for that.
		await settled(w, root);
		await untilMade(
			() => writeFileSync(join(workflows, "flow.md"), `---\nname: ${Date.now()}\n---\n`),
			own,
		);
		expect(w.names()).toStrictEqual([]);
		expect(w.watch.current()).toBe(true);
	});

	it("hints a milestone file as the project's own files, in a milestones folder made after it started (SHIP-282.11)", async () => {
		const { root } = project();
		const milestones = join(root, ".shipfr", "milestones");
		const own = (): boolean => w.hints.some((h) => h.kind === "names" && h.names.length === 0);
		const w = watching(root);
		await settled(w, root);
		await untilMade(() => mkdirSync(milestones, { recursive: true }), own);
		// A watcher just started can miss its first moments; the service looks at every file once more for that.
		await settled(w, root);
		w.hints.length = 0;
		await untilMade(
			() => writeFileSync(join(milestones, "m-1-one.md"), `---\ntitle: ${Date.now()}\n---\n`),
			own,
		);
		expect(w.names()).toStrictEqual([]);
		expect(w.watch.current()).toBe(true);
		// The stat check finds a change whose event was dropped, as the project's own files.
		w.watch.check();
		writeFileSync(join(milestones, "m-1-one.md"), `---\ntitle: changed ${Date.now()}\n---\n`);
		expect(w.watch.check()).toMatchObject({ kind: "names", names: [] });
	});

	it("hints a comment file as comments/<name>, in a comments folder made after it started (SHIP-300.5)", async () => {
		const { root } = project();
		const comments = join(root, ".shipfr", "comments");
		const w = watching(root);
		await settled(w, root);
		// The folder appearing: look at every comment.
		await untilMade(
			() => mkdirSync(comments, { recursive: true }),
			() => w.names().includes("comments/"),
		);
		// Its watcher started as `.shipfr/` reported it.
		expect(w.watch.current()).toBe(true);
		// A watcher just started can miss its first moments; the service looks at every file once more for that.
		await settled(w, root);
		w.hints.length = 0;
		await untilMade(
			() => writeFileSync(join(comments, "ATL-1-c1.md"), `---\nid: ${Date.now()}\n---\nHi\n`),
			() => w.names().includes("comments/ATL-1-c1.md"),
		);
		// Never as an issue file's name, and never a temporary file's.
		expect(w.names().filter((name) => !name.startsWith("comments/"))).toStrictEqual([]);
		writeFileSync(join(comments, ".ATL-1-c2.md.1.tmp"), "a");
		await pause(150);
		expect(w.names().some((name) => name.includes("tmp"))).toBe(false);
		// The stat check finds a comment change whose event was dropped, and a removed comment.
		w.watch.check();
		writeFileSync(join(comments, "ATL-1-c1.md"), `---\nid: changed ${Date.now()}\n---\nHi\n`);
		expect(w.watch.check()).toMatchObject({ kind: "names", names: ["comments/ATL-1-c1.md"] });
		rmSync(join(comments, "ATL-1-c1.md"));
		expect(w.watch.check()).toMatchObject({ kind: "names", names: ["comments/ATL-1-c1.md"] });
		// The folder going: every comment, again.
		rmSync(comments, { recursive: true, force: true });
		expect(w.watch.check()).toMatchObject({ kind: "names", names: ["comments/"] });
	});

	it("hints a Git link file as git-links/<name>, in a git-links folder made after it started (ADR 0028)", async () => {
		const { root } = project();
		const links = join(root, ".shipfr", "git-links");
		const w = watching(root);
		await settled(w, root);
		await untilMade(
			() => mkdirSync(links, { recursive: true }),
			() => w.names().includes("git-links/"),
		);
		expect(w.watch.current()).toBe(true);
		await settled(w, root);
		w.hints.length = 0;
		await untilMade(
			() => writeFileSync(join(links, "ATL-1-g1.md"), `---\nid: ${Date.now()}\n---\n`),
			() => w.names().includes("git-links/ATL-1-g1.md"),
		);
		expect(w.names().filter((name) => !name.startsWith("git-links/"))).toStrictEqual([]);
		writeFileSync(join(links, ".ATL-1-g2.md.1.tmp"), "a");
		await pause(150);
		expect(w.names().some((name) => name.includes("tmp"))).toBe(false);
		w.watch.check();
		writeFileSync(join(links, "ATL-1-g1.md"), `---\nid: changed ${Date.now()}\n---\n`);
		expect(w.watch.check()).toMatchObject({ kind: "names", names: ["git-links/ATL-1-g1.md"] });
		rmSync(join(links, "ATL-1-g1.md"));
		expect(w.watch.check()).toMatchObject({ kind: "names", names: ["git-links/ATL-1-g1.md"] });
		rmSync(links, { recursive: true, force: true });
		expect(w.watch.check()).toMatchObject({ kind: "names", names: ["git-links/"] });
	});

	it("hints an evidence file as evidence/<name>, in an evidence folder made after it started (ADR 0026)", async () => {
		const { root } = project();
		const evidence = join(root, ".shipfr", "evidence");
		const w = watching(root);
		await settled(w, root);
		await untilMade(
			() => mkdirSync(evidence, { recursive: true }),
			() => w.names().includes("evidence/"),
		);
		expect(w.watch.current()).toBe(true);
		await settled(w, root);
		w.hints.length = 0;
		await untilMade(
			() => writeFileSync(join(evidence, "ATL-1-ev1.md"), `---\nid: ${Date.now()}\n---\n`),
			() => w.names().includes("evidence/ATL-1-ev1.md"),
		);
		expect(w.names().filter((name) => !name.startsWith("evidence/"))).toStrictEqual([]);
		w.watch.check();
		writeFileSync(join(evidence, "ATL-1-ev1.md"), `---\nid: changed ${Date.now()}\n---\n`);
		expect(w.watch.check()).toMatchObject({ kind: "names", names: ["evidence/ATL-1-ev1.md"] });
		// The folder going, with its file: that file, and every record again.
		rmSync(evidence, { recursive: true, force: true });
		expect(w.watch.check()).toMatchObject({
			kind: "names",
			names: ["evidence/ATL-1-ev1.md", "evidence/"],
		});
	});

	it("hints a request file as requests/<name>, in a requests folder made after it started (ADR 0029)", async () => {
		const { root } = project();
		const requests = join(root, ".shipfr", "requests");
		const w = watching(root);
		await settled(w, root);
		await untilMade(
			() => mkdirSync(requests, { recursive: true }),
			() => w.names().includes("requests/"),
		);
		expect(w.watch.current()).toBe(true);
		await settled(w, root);
		w.hints.length = 0;
		await untilMade(
			() => writeFileSync(join(requests, "ATL-1-q1.md"), `---\nid: ${Date.now()}\n---\n`),
			() => w.names().includes("requests/ATL-1-q1.md"),
		);
		expect(w.names().filter((name) => !name.startsWith("requests/"))).toStrictEqual([]);
		w.watch.check();
		writeFileSync(join(requests, "ATL-1-q1-resolution.md"), `---\nid: ${Date.now()}\n---\n`);
		expect(w.watch.check()).toMatchObject({
			kind: "names",
			names: ["requests/ATL-1-q1-resolution.md"],
		});
		// The folder going, with its files: those files, and every record again.
		rmSync(requests, { recursive: true, force: true });
		expect(w.watch.check()).toMatchObject({
			kind: "names",
			names: ["requests/ATL-1-q1-resolution.md", "requests/ATL-1-q1.md", "requests/"],
		});
	});

	it("hints a control file as controls/<name>, in a controls folder made after it started (ADR 0030)", async () => {
		const { root } = project();
		const controls = join(root, ".shipfr", "controls");
		const w = watching(root);
		await settled(w, root);
		await untilMade(
			() => mkdirSync(controls, { recursive: true }),
			() => w.names().includes("controls/"),
		);
		expect(w.watch.current()).toBe(true);
		await settled(w, root);
		w.hints.length = 0;
		await untilMade(
			() => writeFileSync(join(controls, "ATL-1-e1-c1.md"), `---\nid: ${Date.now()}\n---\n`),
			() => w.names().includes("controls/ATL-1-e1-c1.md"),
		);
		expect(w.names().filter((name) => !name.startsWith("controls/"))).toStrictEqual([]);
		w.watch.check();
		writeFileSync(join(controls, "ATL-1-e1-c1-ack.md"), `---\nid: ${Date.now()}\n---\n`);
		expect(w.watch.check()).toMatchObject({
			kind: "names",
			names: ["controls/ATL-1-e1-c1-ack.md"],
		});
		rmSync(controls, { recursive: true, force: true });
		expect(w.watch.check()).toMatchObject({
			kind: "names",
			names: ["controls/ATL-1-e1-c1-ack.md", "controls/ATL-1-e1-c1.md", "controls/"],
		});
	});

	it("picks up an issues folder made after it started, and the writes in it", async () => {
		const { root, issues } = project(false);
		const w = watching(root);
		await settled(w, root);
		await untilMade(
			() => {
				rmSync(issues, { recursive: true, force: true });
				mkdirSync(issues);
			},
			() => w.hints.some((h) => h.kind === "all"),
		);
		// A watcher just started can miss its first moments; the service looks at every file once more for that.
		await settled(w, root);
		await untilMade(
			() => writeFileSync(join(issues, "ATL-1-one.md"), "a"),
			() => w.names().includes("ATL-1-one.md"),
		);
		expect(w.watch.current()).toBe(true);
	});

	it("watches an issues folder that was removed and made again", async () => {
		const { root, issues } = project();
		writeFileSync(join(issues, "ATL-1-one.md"), "a");
		const w = watching(root);
		await settled(w, root);
		await untilMade(
			() => {
				rmSync(issues, { recursive: true, force: true });
				mkdirSync(issues);
			},
			() => w.hints.some((h) => h.kind === "all"),
		);
		await settled(w, root);
		await untilMade(
			() => writeFileSync(join(issues, "ATL-2-two.md"), "a"),
			() => w.names().includes("ATL-2-two.md"),
		);
	});

	it("is no longer current once the project folder is moved away", async () => {
		const { root } = project();
		const w = watching(root);
		await settled(w, root);
		expect(w.watch.current()).toBe(true);
		renameSync(root, `${root}-moved`);
		made.push(`${root}-moved`);
		expect(w.watch.current()).toBe(false);
	});

	// Windows' way, run here too. A folder replaced is left to watch-check.test.ts's synthetic events: Linux's recursive
	// `fs.watch` (Node's own, over inotify) doesn't follow a folder made again, which is why Linux never uses it.
	it("through one watcher on the root, hints by name, and lets the project folder move while watched", async () => {
		const { root, issues } = project();
		const w = watching(root, [], { shared: true });
		await settled(w, root);
		await untilMade(
			() => writeFileSync(join(issues, "ATL-1-one.md"), "a"),
			() => w.names().includes("ATL-1-one.md"),
		);
		expect(w.watch.current()).toBe(true);
		renameSync(root, `${root}-moved`);
		made.push(`${root}-moved`);
		expect(w.watch.current()).toBe(false);
	});

	it("is current while .shipfr is missing, and no longer once it appears", () => {
		const root = realpathSync(mkdtempSync(join(tmpdir(), "shipfr-watch-")));
		made.push(root);
		const w = watching(root);
		expect(w.watch.current()).toBe(true);
		mkdirSync(join(root, ".shipfr", "issues"), { recursive: true });
		expect(w.watch.current()).toBe(false);
	});

	it("reports nothing after close", async () => {
		const { root, issues } = project();
		const w = watching(root);
		await settled(w, root);
		w.watch.close();
		w.hints.length = 0;
		writeFileSync(join(issues, "ATL-1-one.md"), "a");
		await pause(150);
		expect(w.hints).toStrictEqual([]);
		expect(w.watch.current()).toBe(false);
	});
});

// SHIP-13.12: the folders of a project's mounts, each watched by itself; never an excluded one.
describe("watchProjectFolders with mounts", waitsForFileEvents, () => {
	const DOCS = watchMountOf({ key: "docs", path: "docs", exclude: ["drafts"], landing: null });

	function mounted(): { root: string; docs: string } {
		const { root } = project();
		const docs = join(root, "docs");
		mkdirSync(join(docs, "api"), { recursive: true });
		mkdirSync(join(docs, "drafts"));
		mkdirSync(join(docs, "node_modules", "x"), { recursive: true });
		writeFileSync(join(docs, "guide.md"), "# Guide\n");
		return { root, docs };
	}

	it("hints a document written, renamed and deleted in a mount's folders, by its path", async () => {
		const { root, docs } = mounted();
		const http = join(docs, "api", "http.md");
		const rest = join(docs, "api", "rest.md");
		const w = watching(root, [DOCS]);
		await settled(w, root);
		await untilMade(
			() => writeFileSync(join(docs, "guide.md"), `# Guide ${Date.now()}\n`),
			() => w.paths().includes("docs/guide.md"),
		);
		w.hints.length = 0;
		await untilMade(
			() => writeFileSync(http, `# HTTP ${Date.now()}\n`),
			() => w.paths().includes("docs/api/http.md"),
		);
		w.hints.length = 0;
		await untilMade(
			() => {
				if (existsSync(rest)) renameSync(rest, http);
				renameSync(http, rest);
			},
			() => w.paths().includes("docs/api/http.md") && w.paths().includes("docs/api/rest.md"),
		);
		w.hints.length = 0;
		await untilMade(
			() => {
				if (!existsSync(rest)) writeFileSync(rest, "# REST\n");
				rmSync(rest);
			},
			() => w.paths().includes("docs/api/rest.md"),
		);
	});

	it("hints nothing for an excluded folder, node_modules or a name that isn't Markdown", async () => {
		const { root, docs } = mounted();
		const w = watching(root, [DOCS]);
		await settled(w, root);
		writeFileSync(join(docs, "drafts", "wip.md"), "# WIP\n");
		writeFileSync(join(docs, "node_modules", "x", "README.md"), "# x\n");
		writeFileSync(join(docs, "notes.txt"), "x\n");
		// Written last, so once it is reported the others' events have come too (events come in order).
		await untilMade(
			() => writeFileSync(join(docs, "last.md"), `# Last ${Date.now()}\n`),
			() => w.paths().includes("docs/last.md"),
		);
		await pause(150);
		expect(w.paths().filter((path) => path !== "docs/last.md")).toStrictEqual([]);
		expect(w.folders()).toBe(false);
	});

	it("watches a folder made in a mount after it started, and the writes in it (folder by folder)", async () => {
		const { root, docs } = mounted();
		const guides = join(docs, "guides");
		const w = watching(root, [DOCS], { recursive: false });
		await settled(w, root);
		await untilMade(
			() => {
				rmSync(guides, { recursive: true, force: true });
				mkdirSync(guides);
			},
			() => w.folders(),
		);
		expect(w.watch.folders()).toStrictEqual({ total: 3, watched: 3 });
		await settled(w, root);
		await untilMade(
			() => writeFileSync(join(guides, "a.md"), `# A ${Date.now()}\n`),
			() => w.paths().includes("docs/guides/a.md"),
		);
	});

	it("reports a write in a folder made after it started, with no watcher to add (recursive, macOS)", async () => {
		const { root, docs } = mounted();
		const w = watching(root, [DOCS], { recursive: true });
		await settled(w, root);
		mkdirSync(join(docs, "guides"));
		expect(w.watch.folders()).toStrictEqual({ total: 2, watched: 2 });
		await untilMade(
			() => writeFileSync(join(docs, "guides", "a.md"), `# A ${Date.now()}\n`),
			() => w.paths().includes("docs/guides/a.md"),
		);
	});

	it("follows new mounts in place, and the issue folder's watcher keeps reporting", async () => {
		const { root, issues } = project();
		mkdirSync(join(root, "notes"));
		const w = watching(root);
		await settled(w, root);
		w.watch.mounts([watchMountOf({ key: "notes", path: "notes", exclude: [], landing: null })]);
		expect(w.watch.folders()).toStrictEqual({ total: 1, watched: 1 });
		// A watcher just started can miss its first moments (the service checks every project then).
		await untilMade(
			() => writeFileSync(join(root, "notes", "a.md"), `# A ${Date.now()}\n`),
			() => w.paths().includes("notes/a.md"),
		);
		await untilMade(
			() => writeFileSync(join(issues, "ATL-1-one.md"), `a ${Date.now()}`),
			() => w.names().includes("ATL-1-one.md"),
		);
	});
});
