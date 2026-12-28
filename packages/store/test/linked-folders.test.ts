import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { link, open, rename, unlink } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import {
	type ContentReader,
	type ContentStore,
	type ContentWriter,
	type NewIssueFile,
	PortFailure,
	type WriteEntry,
} from "@shipfr/core";
import { revisionOf } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { createFileContentStore, type FileOps, retryHeldFiles } from "../src/index.ts";
import { bind } from "./failing-ops.ts";
import { snapshot, tempFolder } from "./temp.ts";

// SHIP-490: a repository can carry `.shipfr` or a folder in it as a symbolic link, and nothing ShipFR writes, moves or
// removes in a project may land outside it. Every method of the content store that writes has its scenarios here, each
// run on real folders, through a link out of the project, and through links that stay fine.

const encoder = new TextEncoder();
const TEXT = '---\nschema_version: 1\nid: "ATL-1"\ntitle: "One"\n---\nBody.\n';
const REVISION = revisionOf(encoder.encode(TEXT));
const DESCRIPTOR = "---\nschema_version: 1\nkey: ATL\nworkflow: old\n---\n";
const DESCRIPTOR_REVISION = revisionOf(encoder.encode(DESCRIPTOR));
const FILE: NewIssueFile = { fields: [{ key: "id", value: "ATL-2", quote: true }], body: "" };
const PREPARED = { bytes: encoder.encode("---\nid: x\n---\n") };
const HERE = "ATL-1-one.md";
const NEW = "ATL-2-two.md";
const temp = (name: string, id = "0a1b2c3d"): string => `.${name}.4242.${id}.tmp`;
const journal = { begin: async (): Promise<void> => undefined };

/** What a write through a link out of the project does: throws, answers that it can't, or leaves the folder alone. */
type Outcome = "refused" | "answered" | "left alone";

interface Scenario {
	/** The folder that holds what is written; it and, inside `.shipfr`, `.shipfr` itself are each linked out in turn. */
	readonly folder: string;
	/** Files besides the project's own, by path, that the write needs. */
	readonly files?: Readonly<Record<string, string>>;
	/** Files of the project's own that must not be there. */
	readonly without?: readonly string[];
	readonly outcome?: Outcome;
	/** `project upgrade` writes through no folder link at all, not even one that stays inside. */
	readonly noLinks?: true;
	run(store: ContentStore, root: string): Promise<unknown>;
}

const create = (
	folder: string,
	run: (store: ContentStore, root: string, name: string) => Promise<unknown>,
): Scenario[] => [{ folder, run: (store, root) => run(store, root, NEW) }];

const edit = (
	folder: string,
	run: (
		store: ContentStore,
		root: string,
		name: string,
		edit: { fields: [{ key: "title"; value: string }]; expectedRevision: string },
	) => Promise<unknown>,
): Scenario[] => [
	{
		folder,
		files: { [`${folder}/${HERE}`]: TEXT },
		run: (store, root) =>
			run(store, root, HERE, {
				fields: [{ key: "title", value: "Changed" }],
				expectedRevision: REVISION,
			}),
	},
];

/** A write that stopped: rolled back, its temporary file goes; rolled forward, its copy takes the name. */
const settle = (
	folder: string,
	run: (
		store: ContentStore,
		root: string,
		write: { file: string; temps: string[] },
		direction: "back" | "forward",
	) => Promise<unknown>,
): Scenario[] =>
	(["back", "forward"] as const).map((direction) => ({
		folder,
		files: { [`${folder}/${HERE}`]: TEXT, [`${folder}/${temp(HERE)}`]: TEXT },
		outcome: "left alone",
		run: (store, root) => run(store, root, { file: HERE, temps: [temp(HERE)] }, direction),
	}));

const removal = (file: string): WriteEntry => ({
	projectUid: "019b3fa1-2ce8-7000-8000-000000000001",
	operation: "evidence.remove",
	key: null,
	issueUid: null,
	issueId: null,
	file,
	expectedRevision: REVISION,
	newRevision: "",
	temps: [temp(HERE)],
	planned: null,
	startedAt: "2026-12-26T00:00:00Z",
});

const GUIDE = { mount: "docs", path: "docs/guide.md" };

/** Every method that writes: one added to the port without an entry here fails the type check. */
const WRITERS: Record<Exclude<keyof ContentWriter, WriterReads>, readonly Scenario[]> = {
	createIssueFile: create(".shipfr/issues", (s, root, name) => s.createIssueFile(root, name, FILE)),
	editIssueFields: [
		...edit(".shipfr/issues", (s, root, name, e) => s.editIssueFields(root, name, e)),
		{
			// The review written with the edit: its folder is linked, the issue's is not.
			folder: ".shipfr/reviews",
			files: { [`.shipfr/issues/${HERE}`]: TEXT },
			run: (s, root) =>
				s.editIssueFields(root, HERE, {
					fields: [{ key: "title", value: "Changed" }],
					expectedRevision: REVISION,
					reviews: [{ name: "ATL-1-r1.md", file: FILE }],
				}),
		},
	],
	settleWrite: settle(".shipfr/issues", (s, ...rest) => s.settleWrite(...rest)),
	createMilestoneFile: create(".shipfr/milestones", (s, root, name) =>
		s.createMilestoneFile(root, name, FILE),
	),
	editMilestoneFields: edit(".shipfr/milestones", (s, root, name, e) =>
		s.editMilestoneFields(root, name, e),
	),
	settleMilestoneWrite: settle(".shipfr/milestones", (s, ...rest) =>
		s.settleMilestoneWrite(...rest),
	),
	createEpicFile: create(".shipfr/epics", (s, root, name) => s.createEpicFile(root, name, FILE)),
	editEpicFields: edit(".shipfr/epics", (s, root, name, e) => s.editEpicFields(root, name, e)),
	settleEpicWrite: settle(".shipfr/epics", (s, ...rest) => s.settleEpicWrite(...rest)),
	createCycleFile: create(".shipfr/cycles", (s, root, name) => s.createCycleFile(root, name, FILE)),
	editCycleFields: edit(".shipfr/cycles", (s, root, name, e) => s.editCycleFields(root, name, e)),
	settleCycleWrite: settle(".shipfr/cycles", (s, ...rest) => s.settleCycleWrite(...rest)),
	createReleaseFile: create(".shipfr/releases", (s, root, name) =>
		s.createReleaseFile(root, name, FILE),
	),
	editReleaseFields: edit(".shipfr/releases", (s, root, name, e) =>
		s.editReleaseFields(root, name, e),
	),
	settleReleaseWrite: settle(".shipfr/releases", (s, ...rest) => s.settleReleaseWrite(...rest)),
	createViewFile: create(".shipfr/views", (s, root, name) => s.createViewFile(root, name, FILE)),
	editViewFields: edit(".shipfr/views", (s, root, name, e) => s.editViewFields(root, name, e)),
	settleViewWrite: settle(".shipfr/views", (s, ...rest) => s.settleViewWrite(...rest)),
	removeViewFile: [
		{
			folder: ".shipfr/views",
			files: { [`.shipfr/views/${HERE}`]: TEXT },
			run: (s, root) => s.removeViewFile(root, HERE, REVISION),
		},
	],
	createExecutionFile: create(".shipfr/executions", (s, root, name) =>
		s.createExecutionFile(root, name, FILE),
	),
	appendExecutionFile: [
		{
			folder: ".shipfr/executions",
			files: { [`.shipfr/executions/${HERE}`]: TEXT },
			run: (s, root) =>
				s.appendExecutionFile(root, HERE, {
					entry: { heading: "Progress 1", facts: [["At", "2026-12-26T00:00:00Z"]], text: "Read." },
					expectedRevision: REVISION,
				}),
		},
	],
	settleExecutionWrite: settle(".shipfr/executions", (s, ...rest) =>
		s.settleExecutionWrite(...rest),
	),
	createCommentFile: create(".shipfr/comments", (s, root, name) =>
		s.createCommentFile(root, name, FILE),
	),
	settleCommentWrite: settle(".shipfr/comments", (s, ...rest) => s.settleCommentWrite(...rest)),
	createGitLinkFile: create(".shipfr/git-links", (s, root, name) =>
		s.createGitLinkFile(root, name, FILE),
	),
	settleGitLinkWrite: settle(".shipfr/git-links", (s, ...rest) => s.settleGitLinkWrite(...rest)),
	createReviewFile: create(".shipfr/reviews", (s, root, name) =>
		s.createReviewFile(root, name, FILE),
	),
	settleReviewWrite: settle(".shipfr/reviews", (s, ...rest) => s.settleReviewWrite(...rest)),
	undoReviewWrite: [
		{
			folder: ".shipfr/reviews",
			files: {
				[`.shipfr/reviews/${HERE}`]: TEXT,
				[`.shipfr/reviews/${temp(HERE)}`]: TEXT,
			},
			outcome: "left alone",
			run: (s, root) => s.undoReviewWrite(root, { file: HERE, temps: [temp(HERE)] }),
		},
	],
	createEvidenceFile: create(".shipfr/evidence", (s, root, name) =>
		s.createEvidenceFile(root, name, FILE),
	),
	settleEvidenceWrite: settle(".shipfr/evidence", (s, ...rest) => s.settleEvidenceWrite(...rest)),
	createRequestFile: create(".shipfr/requests", (s, root, name) =>
		s.createRequestFile(root, name, FILE),
	),
	settleRequestWrite: settle(".shipfr/requests", (s, ...rest) => s.settleRequestWrite(...rest)),
	createControlFile: create(".shipfr/controls", (s, root, name) =>
		s.createControlFile(root, name, FILE),
	),
	settleControlWrite: settle(".shipfr/controls", (s, ...rest) => s.settleControlWrite(...rest)),
	removeRecordFile: [".shipfr/evidence", ".shipfr/executions"].map((folder) => ({
		folder,
		files: { [`${folder}/${HERE}`]: TEXT },
		run: (s, root) => s.removeRecordFile(root, `${folder}/${HERE}`, REVISION, journal),
	})),
	dropRemovalTemp: [
		{
			folder: ".shipfr/evidence",
			files: { [`.shipfr/evidence/${temp(HERE)}`]: TEXT },
			run: (s, root) => s.dropRemovalTemp(root, removal(`.shipfr/evidence/${HERE}`)),
		},
	],
	createWorkflowFile: create(".shipfr/workflows", (s, root, name) =>
		s.createWorkflowFile(root, name, PREPARED),
	),
	settleWorkflowWrite: settle(".shipfr/workflows", (s, ...rest) => s.settleWorkflowWrite(...rest)),
	createImportConfig: create(".shipfr/imports", (s, root, name) =>
		s.createImportConfig(root, name, PREPARED),
	),
	replaceImportConfig: [
		{
			folder: ".shipfr/imports",
			files: { [`.shipfr/imports/${HERE}`]: TEXT },
			run: (s, root) =>
				s.replaceImportConfig(root, HERE, { ...PREPARED, expectedRevision: REVISION }),
		},
	],
	settleImportConfigWrite: settle(".shipfr/imports", (s, ...rest) =>
		s.settleImportConfigWrite(...rest),
	),
	replaceShipfrFile: [
		{
			folder: ".shipfr/issues",
			files: { [`.shipfr/issues/${HERE}`]: TEXT },
			noLinks: true,
			run: (s, root) =>
				s.replaceShipfrFile(root, `issues/${HERE}`, { ...PREPARED, expectedRevision: REVISION }),
		},
	],
	settleShipfrWrite: settle(".shipfr/issues", (s, root, write, direction) =>
		s.settleShipfrWrite(
			root,
			{ file: `issues/${write.file}`, temps: write.temps.map((t) => `issues/${t}`) },
			direction,
		),
	),
	createDescriptor: [
		{
			folder: ".shipfr",
			without: [".shipfr/project.md"],
			run: (s, root) => s.createDescriptor(root, [{ key: "key", value: "ATL", quote: false }]),
		},
	],
	editDescriptorList: [
		{
			folder: ".shipfr",
			run: (s, root) =>
				s.editDescriptorList(root, {
					key: "documentation",
					append: { path: "docs" },
					expectedRevision: DESCRIPTOR_REVISION,
				}),
		},
	],
	editDescriptorFields: [
		{
			folder: ".shipfr",
			run: (s, root) =>
				s.editDescriptorFields(root, {
					fields: [{ key: "workflow", value: "new" }],
					expectedRevision: DESCRIPTOR_REVISION,
				}),
		},
	],
	replaceDescriptor: [
		{
			folder: ".shipfr",
			run: (s, root) =>
				s.replaceDescriptor(root, { ...PREPARED, expectedRevision: DESCRIPTOR_REVISION }),
		},
	],
	settleDescriptorWrite: [
		{
			folder: ".shipfr",
			files: { [`.shipfr/${temp("project.md")}`]: DESCRIPTOR },
			outcome: "left alone",
			run: (s, root) => s.settleDescriptorWrite(root, [temp("project.md")]),
		},
	],
	createDocument: [
		{
			folder: "docs",
			outcome: "answered",
			run: (s, root) =>
				s.createDocument(
					root,
					{ mount: "docs", path: "docs/new/a.md" },
					{ fields: null, body: "A\n" },
				),
		},
	],
	editDocument: [
		{
			folder: "docs",
			outcome: "answered",
			run: (s, root) =>
				s.editDocument(root, GUIDE, { fields: [], body: "New.\n", expectedRevision: REVISION }),
		},
	],
	removeDocument: [
		{
			folder: "docs",
			outcome: "answered",
			run: (s, root) => s.removeDocument(root, GUIDE, REVISION),
		},
	],
	moveDocument: [
		{
			folder: "docs",
			outcome: "answered",
			run: (s, root) => s.moveDocument(root, GUIDE, "docs/moved.md", REVISION),
		},
	],
	settleDocumentWrite: settle("docs", (s, root, write, direction) =>
		s.settleDocumentWrite(root, { file: `docs/${write.file}`, temps: write.temps }, direction),
	),
	setModifiedTimes: [".shipfr/issues", "docs"].map((folder) => ({
		folder,
		files: { [`${folder}/${HERE}`]: TEXT },
		run: (s, root) =>
			s.setModifiedTimes(root, [{ path: `${folder}/${HERE}`, at: "2026-01-02T03:04:05Z" }]),
	})),
	discardFiles: [
		{
			// The file goes, and in the second the empty folder.
			folder: ".shipfr/issues",
			files: { [`.shipfr/issues/${HERE}`]: TEXT },
			outcome: "left alone",
			run: (s, root) =>
				s.discardFiles(root, [{ path: `.shipfr/issues/${HERE}`, revision: REVISION }], []),
		},
		{
			folder: "docs",
			files: { [`docs/sub/${HERE}`]: TEXT },
			outcome: "left alone",
			run: (s, root) =>
				s.discardFiles(root, [{ path: `docs/sub/${HERE}`, revision: REVISION }], ["docs/sub"]),
		},
	],
};

/** Methods of the writer's half of the port that only read. */
type WriterReads =
	| "documentIdentity"
	| "documentRevision"
	| "listRemovalTemps"
	| "readRemoval"
	| "shipfrFileRefusal"
	| "shipfrFileRevision";

/** Every method that only reads. One that starts to write moves to `WRITERS`. */
const READERS: Record<
	Exclude<keyof ContentReader, "limits" | "paths" | "workingOn"> | WriterReads,
	true
> = {
	resolveDirectory: true,
	folderNow: true,
	folderExists: true,
	findProjectRoot: true,
	readDescriptor: true,
	readDescriptorBytes: true,
	listIssueFiles: true,
	readIssueFile: true,
	findIssueFiles: true,
	readWorkflowFile: true,
	readImportConfig: true,
	readImportConfigBytes: true,
	stampIssueFiles: true,
	inspectMount: true,
	listMount: true,
	locateDocument: true,
	documentFolder: true,
	readDocument: true,
	listExecutionFiles: true,
	readExecutionFile: true,
	readExecutionTexts: true,
	listCommentFiles: true,
	readCommentFile: true,
	stampCommentFiles: true,
	listGitLinkFiles: true,
	readGitLinkFile: true,
	stampGitLinkFiles: true,
	listReviewFiles: true,
	readReviewFile: true,
	stampReviewFiles: true,
	listEvidenceFiles: true,
	listRemovalTemps: true,
	readEvidenceFile: true,
	listRequestFiles: true,
	readRequestFile: true,
	stampRequestFiles: true,
	listControlFiles: true,
	readControlFile: true,
	stampControlFiles: true,
	stampEvidenceFiles: true,
	listMilestoneFiles: true,
	readMilestoneFile: true,
	listEpicFiles: true,
	readEpicFile: true,
	listCycleFiles: true,
	readCycleFile: true,
	listReleaseFiles: true,
	readReleaseFile: true,
	listViewFiles: true,
	readViewFile: true,
	documentIdentity: true,
	documentRevision: true,
	readRemoval: true,
	shipfrFileRefusal: true,
	shipfrFileRevision: true,
};

/** A project with one document, the files of `scenario`, and the folder it writes to there and real. */
function project(scenario: Scenario): string {
	const root = join(tempFolder(), "work", "atlas");
	const files: Record<string, string> = {
		".shipfr/project.md": DESCRIPTOR,
		"docs/guide.md": TEXT,
		...scenario.files,
	};
	for (const path of scenario.without ?? []) delete files[path];
	mkdirSync(join(root, scenario.folder), { recursive: true });
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), text);
	}
	return root;
}

/** Moves `folder` of the project to `to` and leaves a relative link in its place, as Git checks one out. */
function linkTo(root: string, folder: string, to: string): void {
	mkdirSync(dirname(to), { recursive: true });
	renameSync(join(root, folder), to);
	symlinkSync(relative(dirname(join(root, folder)), to), join(root, folder), "dir");
}

const scenarios = Object.entries(WRITERS).flatMap(([method, list]) =>
	list.map((scenario, i) => ({
		title: `${method}${list.length > 1 ? ` (${i + 1})` : ""}, ${scenario.folder}`,
		scenario,
	})),
);
const linkedOut = scenarios.flatMap(({ title, scenario }) =>
	[...new Set(scenario.folder.startsWith(".shipfr") ? [".shipfr", scenario.folder] : ["docs"])].map(
		(linked) => ({ title, linked, scenario }),
	),
);

describe("a folder that links out of the project (SHIP-490)", () => {
	it("has a scenario for every method of the content store that isn't a read", () => {
		const methods = Object.entries(createFileContentStore())
			.filter(([, value]) => typeof value === "function")
			.map(([name]) => name);
		expect(methods.filter((name) => !Object.hasOwn(READERS, name)).sort()).toStrictEqual(
			Object.keys(WRITERS).sort(),
		);
		expect(scenarios.length).toBeGreaterThanOrEqual(Object.keys(WRITERS).length);
	});

	it.each(scenarios)("writes in real folders: $title", async ({ scenario }) => {
		const root = project(scenario);
		const before = snapshot(root);
		await scenario.run(createFileContentStore(), root);
		expect(snapshot(root)).not.toStrictEqual(before);
	});

	it.each(linkedOut)(
		"writes nothing through a linked $linked: $title",
		async ({ linked, scenario }) => {
			const root = project(scenario);
			const outside = join(dirname(dirname(root)), "outside");
			linkTo(root, linked, outside);
			const before = snapshot(dirname(dirname(root)));
			const answer = await scenario.run(createFileContentStore(), root).then(
				(value) => ({ value }),
				(error: unknown) => ({ error }),
			);
			expect(snapshot(dirname(dirname(root)))).toStrictEqual(before);
			if ((scenario.outcome ?? "refused") !== "refused") {
				expect(answer).not.toHaveProperty("error");
				if (scenario.outcome === "answered") {
					expect((answer as { value: { kind: string } }).value.kind).toMatch(/^(refused|missing)$/);
				}
				return;
			}
			const { error } = answer as { error: PortFailure };
			expect(error).toBeInstanceOf(PortFailure);
			expect(error.error.code).toBe("io.failure");
			expect(error.error.details).toStrictEqual({ path: join(root, linked) });
			expect(error.message.startsWith(`${join(root, linked)} is a symbolic link`)).toBe(true);
		},
	);

	it.each(scenarios)(
		"still writes through a link that stays inside the project: $title",
		async ({ scenario }) => {
			const root = project(scenario);
			const inside = join(root, "kept", "here");
			linkTo(root, scenario.folder, inside);
			const before = snapshot(inside);
			const run = scenario.run(createFileContentStore(), root);
			if (scenario.noLinks === true) {
				await expect(run).rejects.toBeInstanceOf(PortFailure);
				expect(snapshot(inside)).toStrictEqual(before);
				return;
			}
			await run;
			expect(snapshot(inside)).not.toStrictEqual(before);
		},
	);

	it.each(scenarios)(
		"still writes in a project reached through a link: $title",
		async ({ scenario }) => {
			const real = project(scenario);
			const root = join(dirname(dirname(real)), "linked-project");
			symlinkSync(real, root, "dir");
			const before = snapshot(real);
			await scenario.run(createFileContentStore(), root);
			expect(snapshot(real)).not.toStrictEqual(before);
		},
	);

	it.each(
		scenarios.flatMap(({ title, scenario }) =>
			[".git", "tracker.git"].map((git) => ({ title, git, scenario })),
		),
	)("writes nothing through a link into $git: $title", async ({ git, scenario }) => {
		const root = project(scenario);
		// A repository of its own, or one under another name (bare, or `--separate-git-dir`).
		for (const folder of ["objects", "refs"]) {
			mkdirSync(join(root, git, folder), { recursive: true });
		}
		writeFileSync(join(root, git, "HEAD"), "ref: refs/heads/main\n");
		linkTo(root, scenario.folder, join(root, git, "hooks"));
		const before = snapshot(root);
		const run = scenario.run(createFileContentStore(), root);
		if (scenario.outcome === "left alone") {
			await run;
		} else {
			await expect(run).rejects.toMatchObject({
				error: { code: "io.failure", details: { path: join(root, scenario.folder) } },
			});
			if (scenario.noLinks !== true) {
				await expect(run).rejects.toThrow("is a symbolic link that leads into a Git folder");
			}
		}
		expect(snapshot(root)).toStrictEqual(before);
	});

	it("names a link that leads nowhere", async () => {
		const root = project({ folder: "docs", run: async () => undefined });
		symlinkSync("../../../gone", join(root, ".shipfr", "issues"), "dir");
		await expect(createFileContentStore().createIssueFile(root, NEW, FILE)).rejects.toMatchObject({
			error: { code: "io.failure", details: { path: join(root, ".shipfr", "issues") } },
		});
		expect(existsSync(join(dirname(dirname(root)), "gone"))).toBe(false);
	});

	it("refuses before the write is journaled, so nothing is left to settle", async () => {
		const [scenario] = WRITERS.editIssueFields;
		if (scenario === undefined) throw new Error("no scenario");
		const root = project(scenario);
		linkTo(root, ".shipfr/issues", join(dirname(dirname(root)), "outside"));
		const began: string[] = [];
		const recording = { begin: async ({ file }: { file: string }) => void began.push(file) };
		const store = createFileContentStore();
		const change = {
			fields: [{ key: "title" as const, value: "Changed" }],
			expectedRevision: REVISION,
		};
		await expect(store.editIssueFields(root, HERE, change, recording)).rejects.toThrow();
		await expect(store.createIssueFile(root, NEW, FILE, recording)).rejects.toThrow();
		expect(began).toStrictEqual([]);
	});
});

describe("a folder swapped for a link while a write runs (SHIP-490)", () => {
	const setUp = () => {
		const root = project({
			folder: ".shipfr/issues",
			files: { [`.shipfr/issues/${HERE}`]: TEXT },
			run: async () => undefined,
		});
		const outside = join(dirname(dirname(root)), "outside");
		mkdirSync(outside);
		writeFileSync(join(outside, HERE), TEXT);
		const issues = join(root, ".shipfr", "issues");
		return {
			root,
			outside,
			swap: () => {
				renameSync(issues, `${issues}-before`);
				symlinkSync(outside, issues, "dir");
			},
		};
	};
	const change = {
		fields: [{ key: "title" as const, value: "Changed" }],
		expectedRevision: REVISION,
	};
	const real: FileOps = { open, rename, link, unlink };

	it("is refused at the rename, after the first look found a real folder", async () => {
		const { root, outside, swap } = setUp();
		const ops: FileOps = {
			...real,
			async open(path, flags, mode) {
				const handle = await open(path, flags, mode);
				if (!path.endsWith(".tmp")) return handle;
				return {
					...bind(handle),
					close: async () => {
						await handle.close();
						swap();
					},
				};
			},
		};
		await expect(
			createFileContentStore({ fileOps: ops }).editIssueFields(root, HERE, change),
		).rejects.toMatchObject({ error: { code: "io.failure" } });
		expect(readdirSync(outside)).toStrictEqual([HERE]);
		expect(readFileSync(join(outside, HERE), "utf8")).toBe(TEXT);
	});

	it("is refused at the next try, when Windows held the file at the first", async () => {
		const { root, outside, swap } = setUp();
		let tries = 0;
		const ops = retryHeldFiles(
			{
				...real,
				async rename(from, to) {
					tries += 1;
					if (tries > 1) return rename(from, to);
					swap();
					throw Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" });
				},
			},
			{ wait: async () => undefined, now: () => 0 },
		);
		await expect(
			createFileContentStore({ fileOps: ops }).editIssueFields(root, HERE, change),
		).rejects.toMatchObject({ error: { code: "io.failure" } });
		expect(tries).toBe(1);
		expect(readdirSync(outside)).toStrictEqual([HERE]);
		expect(readFileSync(join(outside, HERE), "utf8")).toBe(TEXT);
	});
});

describe("the calls that change files (SHIP-490)", () => {
	it("are in the store's known files only, so a new writer comes to a project through project-files.ts", () => {
		const source = join(import.meta.dirname, "..", "src");
		const changes =
			/^(appendFile|chmod|copyFile|cp|createWriteStream|link|lutimes|mkdir|mkdtemp|rename|rm|rmdir|symlink|truncate|unlink|utimes|writeFile)(Sync)?$|^(createFile|nodeFileOps|placeFile|plainFileOps|replaceFile)$/;
		const found = readdirSync(source).filter((name) => {
			const text = readFileSync(join(source, name), "utf8");
			return [
				...text.matchAll(
					/import \{([^}]*)\} from "(?:node:fs(?:\/promises)?|\.\/atomic\.ts|\.\/file-ops\.ts)"/g,
				),
			].some(([, names]) =>
				(names ?? "").split(",").some((one) => changes.test(one.trim().split(" as ")[0] ?? "")),
			);
		});
		// content-store.ts gives its calls to project-files.ts, which checks each. The others write the data folder, an MCP
		// client's own file, or a new file or folder the person names.
		expect(found.sort()).toStrictEqual([
			"activity-store.ts",
			"agents.ts",
			"archive.ts",
			"atomic.ts",
			"backups.ts",
			"browser-key.ts",
			"client-config.ts",
			"content-store.ts",
			"file-ops.ts",
			"health-files.ts",
			"holder-tokens.ts",
			"home.ts",
			"index-store.ts",
			"lock.ts",
			"project-files.ts",
			"project-locks.ts",
			"registry.ts",
			"restore-files.ts",
			"review-key.ts",
			"runtime-store.ts",
			"service-files.ts",
			"site-folder.ts",
			"trusted-keys.ts",
			"windows-acl.ts",
		]);
	});
});
