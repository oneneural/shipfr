import { EventEmitter } from "node:events";
import {
	type FSWatcher,
	mkdirSync,
	realpathSync,
	renameSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import type { ContentReader, ContentStore, LinkOut, MountFilter, WriteEntry } from "@shipfr/core";
import { revisionOf } from "@shipfr/markdown";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	createFileContentStore,
	createShipfrFilesReader,
	type FolderHint,
	type WatchOptions,
	watchProjectFolders,
} from "../src/index.ts";
import { looksIn } from "./looks.ts";
import { tempFolder } from "./temp.ts";

vi.mock("node:fs", async (original) => (await import("./looks.ts")).noting(await original()));
vi.mock("node:fs/promises", async (original) =>
	(await import("./looks.ts")).noting(await original()),
);

// SHIP-709, SHIP-712: Git checks a symbolic link out as one, so a repository can carry a link in place of `.shipfr`, a
// folder in it, a documents folder or a document. Every method of the store that reads a project has its scenario here,
// run on real folders, through links that stay inside, and through a link out of the project: then it gives nothing of
// what is there, and no call looks at it.

const encoder = new TextEncoder();
const MARK = "PRIVATE";
const HERE = "ATL-1-one.md";
const TEMP = `.${HERE}.4242.0a1b2c3d.tmp`;
const TEXT = `---\nschema_version: 1\nid: "ATL-1"\ntitle: "${MARK}"\n---\n${MARK}\n`;
const REVISION = revisionOf(encoder.encode(TEXT));
const EVERY: MountFilter = { excluded: () => false, wanted: (name) => name.endsWith(".md") };

interface Scenario {
	readonly folder: string;
	readonly file?: string;
	/** What it answers through a link out of the project. */
	readonly out: unknown;
	/** The same when `.shipfr` itself is the link; by default as `out`. */
	readonly run: (store: ContentStore, root: string) => Promise<unknown>;
}

/** The answer for a record folder reached through a link out: the link named, in `link` and in the message. */
const unreadable = {
	kind: "unreadable",
	message: expect.stringContaining("is a symbolic link that leads out of the project, to "),
	link: { path: expect.any(String), target: expect.any(String) },
};

const removal: WriteEntry = {
	projectUid: "019b3fa1-2ce8-7000-8000-000000000001",
	operation: "evidence.remove",
	key: null,
	issueUid: null,
	issueId: null,
	file: `.shipfr/evidence/${HERE}`,
	expectedRevision: REVISION,
	newRevision: "",
	temps: [TEMP],
	planned: null,
	startedAt: "2026-12-26T00:00:00Z",
};

type Read = (store: ContentStore, root: string, name: string) => Promise<unknown>;
const record = (folder: string, run: Read): Scenario => ({
	folder: `.shipfr/${folder}`,
	out: unreadable,
	run: (store, root) => run(store, root, HERE),
});

type Reads =
	| Exclude<
			keyof ContentReader,
			"limits" | "paths" | "resolveDirectory" | "folderNow" | "workingOn"
	  >
	| "documentIdentity"
	| "documentRevision"
	| "listRemovalTemps"
	| "readRemoval"
	| "shipfrFileRefusal"
	| "shipfrFileRevision";

/** Every method that reads a project: one added to the port without an entry here fails the type check. */
const READERS: Record<Reads, Scenario> = {
	folderExists: { folder: "docs", out: false, run: (s, root) => s.folderExists(root, "docs/sub") },
	findProjectRoot: { folder: ".shipfr", out: null, run: (s, root) => s.findProjectRoot(root) },
	readDescriptor: {
		folder: ".shipfr",
		out: unreadable,
		run: (s, root) => s.readDescriptor(root),
	},
	readDescriptorBytes: {
		folder: ".shipfr",
		out: null,
		run: (s, root) => s.readDescriptorBytes(root),
	},
	listIssueFiles: record("issues", (s, root) => s.listIssueFiles(root)),
	readIssueFile: record("issues", (s, root, name) => s.readIssueFile(root, name)),
	findIssueFiles: record("issues", (s, root) => s.findIssueFiles(root, MARK)),
	stampIssueFiles: record("issues", (s, root) => s.stampIssueFiles(root)),
	readWorkflowFile: record("workflows", (s, root, name) => s.readWorkflowFile(root, name)),
	readImportConfig: record("imports", (s, root, name) => s.readImportConfig(root, name)),
	readImportConfigBytes: {
		folder: ".shipfr/imports",
		out: null,
		run: (s, root) => s.readImportConfigBytes(root, HERE),
	},
	listExecutionFiles: record("executions", (s, root) => s.listExecutionFiles(root)),
	readExecutionFile: record("executions", (s, root, name) => s.readExecutionFile(root, name)),
	readExecutionTexts: record("executions", (s, root) => s.readExecutionTexts(root)),
	listCommentFiles: record("comments", (s, root) => s.listCommentFiles(root)),
	readCommentFile: record("comments", (s, root, name) => s.readCommentFile(root, name)),
	stampCommentFiles: record("comments", (s, root) => s.stampCommentFiles(root)),
	listGitLinkFiles: record("git-links", (s, root) => s.listGitLinkFiles(root)),
	readGitLinkFile: record("git-links", (s, root, name) => s.readGitLinkFile(root, name)),
	stampGitLinkFiles: record("git-links", (s, root) => s.stampGitLinkFiles(root)),
	listReviewFiles: record("reviews", (s, root) => s.listReviewFiles(root)),
	readReviewFile: record("reviews", (s, root, name) => s.readReviewFile(root, name)),
	stampReviewFiles: record("reviews", (s, root) => s.stampReviewFiles(root)),
	listEvidenceFiles: record("evidence", (s, root) => s.listEvidenceFiles(root)),
	readEvidenceFile: record("evidence", (s, root, name) => s.readEvidenceFile(root, name)),
	stampEvidenceFiles: record("evidence", (s, root) => s.stampEvidenceFiles(root)),
	listRequestFiles: record("requests", (s, root) => s.listRequestFiles(root)),
	readRequestFile: record("requests", (s, root, name) => s.readRequestFile(root, name)),
	stampRequestFiles: record("requests", (s, root) => s.stampRequestFiles(root)),
	listControlFiles: record("controls", (s, root) => s.listControlFiles(root)),
	readControlFile: record("controls", (s, root, name) => s.readControlFile(root, name)),
	stampControlFiles: record("controls", (s, root) => s.stampControlFiles(root)),
	listMilestoneFiles: record("milestones", (s, root) => s.listMilestoneFiles(root)),
	readMilestoneFile: record("milestones", (s, root, name) => s.readMilestoneFile(root, name)),
	listEpicFiles: record("epics", (s, root) => s.listEpicFiles(root)),
	readEpicFile: record("epics", (s, root, name) => s.readEpicFile(root, name)),
	listCycleFiles: record("cycles", (s, root) => s.listCycleFiles(root)),
	readCycleFile: record("cycles", (s, root, name) => s.readCycleFile(root, name)),
	listReleaseFiles: record("releases", (s, root) => s.listReleaseFiles(root)),
	readReleaseFile: record("releases", (s, root, name) => s.readReleaseFile(root, name)),
	listViewFiles: record("views", (s, root) => s.listViewFiles(root)),
	readViewFile: record("views", (s, root, name) => s.readViewFile(root, name)),
	inspectMount: {
		folder: "docs",
		out: { kind: "outside_root" },
		run: (s, root) => s.inspectMount(root, "docs"),
	},
	listMount: {
		folder: "docs",
		out: { kind: "outside_root" },
		run: (s, root) => s.listMount(root, "docs", EVERY),
	},
	locateDocument: {
		folder: "docs",
		out: { kind: "refused", reason: "outside_root" },
		run: (s, root) => s.locateDocument(root, "docs", `docs/sub/${HERE}`, () => false),
	},
	readDocument: {
		folder: "docs",
		out: { kind: "refused", reason: "missing" },
		run: (s, root) =>
			s.readDocument(
				root,
				"docs",
				{
					path: `docs/sub/${HERE}`,
					location: join(root, "docs", "sub", HERE),
					size: 1,
					modifiedAt: "2026-12-26T00:00:00Z",
					stamp: "",
				},
				1_000_000,
			),
	},
	documentFolder: {
		folder: "docs",
		out: "outside_root",
		run: (s, root) => s.documentFolder(root, { mount: "docs", path: `docs/sub/${HERE}` }),
	},
	documentIdentity: {
		folder: "docs",
		out: null,
		run: (s, root) => s.documentIdentity(root, `docs/sub/${HERE}`),
	},
	documentRevision: {
		folder: "docs",
		out: { kind: "unreadable" },
		run: (s, root) => s.documentRevision(root, `docs/sub/${HERE}`),
	},
	listRemovalTemps: {
		folder: ".shipfr/evidence",
		file: TEMP,
		out: [],
		run: (s, root) => s.listRemovalTemps(root),
	},
	readRemoval: {
		folder: ".shipfr/evidence",
		file: TEMP,
		out: { file: null, temp: null },
		run: (s, root) => s.readRemoval(root, removal),
	},
	shipfrFileRefusal: {
		folder: ".shipfr/issues",
		out: expect.stringContaining("is a symbolic link"),
		run: (s, root) => s.shipfrFileRefusal(root, `issues/${HERE}`),
	},
	shipfrFileRevision: {
		folder: ".shipfr/issues",
		out: { kind: "unreadable" },
		run: (s, root) => s.shipfrFileRevision(root, `issues/${HERE}`),
	},
};

/** A project with one file in the scenario's folder, and a document two folders down. */
function project({ folder, file = HERE }: Pick<Scenario, "folder" | "file">): string {
	const root = join(tempFolder(), "work", "atlas");
	const files = [".shipfr/project.md", `docs/sub/${HERE}`];
	if (folder !== ".shipfr" && folder !== "docs") files.push(`${folder}/${file}`);
	for (const path of files) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), TEXT);
	}
	return root;
}

/** Moves `folder` of the project to `to` and leaves a link in its place, as Git checks one out. */
function linkTo(root: string, folder: string, to: string, absolute = false): void {
	mkdirSync(dirname(to), { recursive: true });
	renameSync(join(root, folder), to);
	const target = absolute ? to : relative(dirname(join(root, folder)), to);
	// A junction on Windows (elsewhere the type says nothing): it needs no right to make, so a repository's tool can.
	symlinkSync(target, join(root, folder), absolute ? "junction" : "dir");
}

/** A store, and each file it named as worked on (SHIP-707): one is named only once its folder was judged. */
function namingStore(): { readonly store: ContentStore; readonly named: string[] } {
	const named: string[] = [];
	const workingOn = (root: string, file: string | null): void => {
		if (file !== null) named.push(join(root, file));
	};
	return { store: createFileContentStore({ workingOn }), named };
}

const outsideOf = (root: string): string => join(dirname(dirname(root)), "outside");
const scenarios = Object.entries(READERS).map(([method, scenario]) => ({ method, scenario }));
const linkedOut = scenarios.flatMap(({ method, scenario }) =>
	[
		...new Set(scenario.folder.startsWith(".shipfr") ? [".shipfr", scenario.folder] : ["docs"]),
	].flatMap((linked) => [false, true].map((absolute) => ({ method, linked, absolute, scenario }))),
);

describe("reading through a folder that links out of the project", () => {
	it("has a scenario for every method of the content store that reads a project", () => {
		const methods = Object.entries(createFileContentStore())
			.filter(([, value]) => typeof value === "function")
			.map(([name]) => name);
		// These two look at a folder the person or the registry names, in no project.
		const others = ["resolveDirectory", "folderNow"];
		const reads = methods.filter((name) =>
			/^(read|list|find|stamp|inspect|locate|document|folder|resolve|shipfrFile)/.test(name),
		);
		expect(reads.sort()).toStrictEqual([...Object.keys(READERS), ...others].sort());
	});

	it.each(scenarios)("$method reads real folders", async ({ scenario }) => {
		const root = project(scenario);
		const { store, named } = namingStore();
		const answer = await scenario.run(store, root);
		expect(answer).not.toEqual(scenario.out);
		// Whatever is parsed is named, with the path it has in the project.
		const parsed = (answer as { source?: unknown } | null)?.source !== undefined;
		const file = scenario.folder === ".shipfr" ? "project.md" : (scenario.file ?? HERE);
		expect(named).toStrictEqual(parsed ? [join(root, scenario.folder, file)] : []);
	});

	it.each(linkedOut)(
		"$method gives nothing through a linked $linked (absolute: $absolute), and looks at nothing there",
		async ({ linked, absolute, scenario }) => {
			const root = project(scenario);
			const outside = outsideOf(root);
			linkTo(root, linked, outside, absolute);
			looksIn(outside);
			const { store, named } = namingStore();
			const answer = await scenario.run(store, root);
			expect(looksIn(outside)).toStrictEqual([]);
			expect(named).toStrictEqual([]);
			expect(answer).toEqual(scenario.out);
			if (scenario.out === unreadable) {
				const target = absolute ? outside : relative(dirname(join(root, linked)), outside);
				const { link, message } = answer as { link: LinkOut; message: string };
				expect(link.path).toBe(linked);
				// A junction's text ends with a separator.
				expect(link.target.replace(/\\$/, "")).toBe(target);
				expect(message).toContain(`"${link.target}"`);
			}
		},
	);

	it.each(scenarios.flatMap((one) => [false, true].map((absolute) => ({ ...one, absolute }))))(
		"$method still reads through a link that stays inside (absolute: $absolute)",
		async ({ method, scenario, absolute }) => {
			const root = project(scenario);
			linkTo(root, scenario.folder, join(root, "kept", "here"), absolute);
			const answer = await scenario.run(createFileContentStore(), root);
			// `project upgrade` writes through no folder link at all.
			if (method === "shipfrFileRefusal") expect(answer).toEqual(scenario.out);
			else expect(answer).not.toEqual(scenario.out);
		},
	);

	it.each(scenarios)(
		"$method still reads in a project reached through a link",
		async ({ scenario }) => {
			const real = project(scenario);
			const root = join(dirname(dirname(real)), "linked-project");
			symlinkSync(real, root, "dir");
			expect(await scenario.run(createFileContentStore(), root)).not.toEqual(scenario.out);
		},
	);
});

describe("a link in place of the descriptor", () => {
	it("isn't followed out of the project, and one that stays inside is", async () => {
		const root = project({ folder: ".shipfr" });
		const descriptor = join(root, ".shipfr", "project.md");
		const outside = outsideOf(root);
		mkdirSync(outside);
		renameSync(descriptor, join(outside, "project.md"));
		symlinkSync(join("..", "..", "..", "outside", "project.md"), descriptor);
		const store = createFileContentStore();
		looksIn(outside);
		expect(await store.readDescriptor(root)).toEqual(unreadable);
		expect(await store.findProjectRoot(root)).toBeNull();
		expect(looksIn(outside)).toStrictEqual([]);
	});
});

describe("a document that links out of its project", () => {
	it.each([
		["a file", `outside/${HERE}`, "notes.md"],
		["a folder", "outside", "notes"],
		["a folder named as a file", "outside", "notes.md"],
	])("is left out unseen: %s", async (_what, to, name) => {
		const root = project({ folder: "docs" });
		const outside = outsideOf(root);
		mkdirSync(outside);
		writeFileSync(join(outside, HERE), TEXT);
		symlinkSync(join("..", "..", "..", to), join(root, "docs", name));
		symlinkSync(join("sub", HERE), join(root, "docs", "same.md"));
		const store = createFileContentStore();
		looksIn(outside);
		const listed = await store.listMount(root, "docs", EVERY);
		const asked = await store.locateDocument(root, "docs", `docs/${name}`, () => false);
		const below = await store.locateDocument(root, "docs", `docs/${name}/${HERE}`, () => false);
		expect(looksIn(outside)).toStrictEqual([]);
		expect(listed).toMatchObject({
			kind: "listed",
			entries: [
				...(name.endsWith(".md") ? [{ kind: "outside_mount", path: `docs/${name}` }] : []),
				{ kind: "file", file: { path: "docs/same.md" } },
				{ kind: "file", file: { path: `docs/sub/${HERE}` } },
			],
		});
		expect(asked).toStrictEqual({ kind: "refused", reason: "outside_mount" });
		expect(below).toStrictEqual({ kind: "refused", reason: "outside_mount" });
	});

	it("isn't read when it became a link since it was listed", async () => {
		const root = project({ folder: "docs" });
		const store = createFileContentStore();
		const listed = await store.listMount(root, "docs", EVERY);
		const entry = listed.kind === "listed" ? listed.entries[0] : undefined;
		if (entry?.kind !== "file") throw new Error("nothing listed");
		const outside = outsideOf(root);
		linkTo(root, "docs/sub", outside);
		looksIn(outside);
		const read = await store.readDocument(root, "docs", entry.file, 1_000_000);
		expect(read).toStrictEqual({ kind: "refused", reason: "outside_mount" });
		expect(looksIn(outside)).toStrictEqual([]);
	});
});

describe("writing to a folder that links out of the project", () => {
	it.each([".shipfr/issues", "docs"])("looks at nothing in a linked %s", async (folder) => {
		const root = project({ folder });
		const outside = outsideOf(root);
		linkTo(root, folder, outside);
		const store = createFileContentStore();
		const target = { mount: "docs", path: `docs/sub/${HERE}` };
		const fields = [{ key: "title" as const, value: "Changed" }];
		const file = { fields: [{ key: "id", value: "ATL-2", quote: true }], body: "" };
		const settled = { file: HERE, temps: [TEMP] };
		looksIn(outside);
		await Promise.allSettled(
			folder === "docs"
				? [
						store.createDocument(
							root,
							{ ...target, path: "docs/new.md" },
							{ fields: null, body: "" },
						),
						store.editDocument(root, target, { fields: [], body: "x", expectedRevision: REVISION }),
						store.removeDocument(root, target, REVISION),
						store.moveDocument(root, target, "docs/sub/moved.md", REVISION),
						store.settleDocumentWrite(root, { ...settled, file: target.path }, "forward"),
						store.discardFiles(root, [{ path: target.path, revision: REVISION }], ["docs/sub"]),
					]
				: [
						store.createIssueFile(root, "ATL-2-two.md", file),
						store.editIssueFields(root, HERE, { fields, expectedRevision: REVISION }),
						store.settleWrite(root, settled, "forward"),
						store.settleShipfrWrite(root, { ...settled, file: `issues/${HERE}` }, "back"),
					],
		);
		expect(looksIn(outside)).toStrictEqual([]);
	});
});

describe("listing .shipfr for an archive, a backup or a check", () => {
	it("lists nothing through a linked .shipfr, and names the link", async () => {
		const root = project({ folder: ".shipfr/issues" });
		const outside = outsideOf(root);
		linkTo(root, ".shipfr", outside);
		looksIn(outside);
		const reader = createShipfrFilesReader();
		expect(await reader.listShipfrFiles(root)).toEqual(unreadable);
		const read = await reader.readShipfrFile(root, `.shipfr/issues/${HERE}`, 1_000_000);
		expect(read).toStrictEqual({ kind: "refused", reason: "symlink" });
		expect(looksIn(outside)).toStrictEqual([]);
	});
});

/** Opens no watcher, and says which folders one was asked for. */
function watchers(): {
	readonly watched: string[];
	readonly watch: NonNullable<WatchOptions["watch"]>;
} {
	const watched: string[] = [];
	return {
		watched,
		watch: (path) => {
			watched.push(realpathSync.native(path));
			return Object.assign(new EventEmitter(), { close: () => undefined }) as unknown as FSWatcher;
		},
	};
}

describe("watching a project", () => {
	const watches: { close(): void }[] = [];
	afterEach(() => {
		for (const watch of watches.splice(0)) watch.close();
	});

	it.each(
		[".shipfr", ".shipfr/issues", ".shipfr/milestones", ".shipfr/comments", "docs"].flatMap(
			(linked) => [false, true].map((shared) => ({ linked, shared })),
		),
	)("watches and compares nothing in a linked $linked (shared: $shared)", ({ linked, shared }) => {
		const root = project({ folder: linked });
		const outside = outsideOf(root);
		linkTo(root, linked, outside);
		looksIn(outside);
		const opened = watchers();
		const hints: FolderHint[] = [];
		const watch = watchProjectFolders(
			root,
			(hint) => hints.push(hint),
			[{ path: "docs", filter: EVERY }],
			{ shared, watch: opened.watch },
		);
		watches.push(watch);
		expect(watch.current()).toBe(true);
		watch.check();
		writeFileSync(join(outside, "new.md"), TEXT);
		expect(watch.check()).toBeNull();
		expect(watch.checkDocuments()).toBeNull();
		expect(looksIn(outside)).toStrictEqual([]);
		expect(opened.watched).not.toEqual([]);
		expect(opened.watched.filter((path) => path.startsWith(outside))).toStrictEqual([]);
		expect(hints).toStrictEqual([]);
	});

	it("sees a record folder that becomes a link out as gone", () => {
		const root = project({ folder: ".shipfr/issues" });
		const watch = watchProjectFolders(root, () => undefined, [], { watch: watchers().watch });
		watches.push(watch);
		const outside = outsideOf(root);
		linkTo(root, ".shipfr/issues", outside);
		looksIn(outside);
		expect(watch.current()).toBe(false);
		expect(watch.check()).toMatchObject({ kind: "all", reason: "issues_folder" });
		expect(looksIn(outside)).toStrictEqual([]);
	});
});
