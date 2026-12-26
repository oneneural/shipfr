import {
	chmodSync,
	existsSync,
	linkSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { PortFailure } from "@shipfr/core";
import { revisionOf } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { skipped } from "../../../test/skips.ts";
import { createFile, finishPlacedFile, placeFile, unplaceFile } from "../src/atomic.ts";
import { type FileOps, plainFileOps } from "../src/file-ops.ts";
import { createFileContentStore } from "../src/index.ts";
import { heldOps } from "./held.ts";
import { tempFolder } from "./temp.ts";

// SHIP-495: on Windows a rename or a removal is tried again while another program holds the file, and that program is
// often an editor saving it. What the person saved while ShipFR waited must stay: every try looks at the file again.
// The hold is faked, so it shows on every system; the real one is in apps/shipfr/test/held-files.test.ts.

type Store = ReturnType<typeof createFileContentStore>;

const ISSUE = "---\nid: ATL-1\ntitle: One\nstatus: todo\n---\n\nBefore.\n";
const SAVED = "---\nid: ATL-1\ntitle: One\nstatus: todo\n---\n\nWhat the person typed.\n";
const NAME = "ATL-1-one.md";
const TEMPS = [`.${NAME}.123.0a1b2c3d.tmp`, `.${NAME}.123.4e5f6a7b.tmp`] as const;
const REVISION = revisionOf(Buffer.from(ISSUE));
const STALE = { kind: "stale", currentRevision: revisionOf(Buffer.from(SAVED)) };
const GUIDE = { mount: "docs", path: "docs/guide.md" };

interface Place {
	/** The file held and saved, from the root. */
	readonly file: string;
	/** What else is there: other names of the file (`link`) or copies of it, by path. */
	readonly others?: Readonly<Record<string, "link" | "copy">>;
	readonly run: (store: Store, root: string, ops: FileOps) => Promise<unknown>;
	/** What it answers when the file was saved while it waited. */
	readonly saved: unknown;
}

const issue = `.shipfr/issues/${NAME}`;
const review = `.shipfr/reviews/${NAME}`;
const at = (root: string, folder: string): readonly [string, string] => [
	join(root, folder, TEMPS[0]),
	join(root, folder, TEMPS[1]),
];

/** Every place that replaces, moves or removes a file by its name once it has looked at it. */
const PLACES: Readonly<Record<string, Place>> = {
	"an issue's edit": {
		file: issue,
		run: (store, root) =>
			store.editIssueFields(root, NAME, {
				expectedRevision: REVISION,
				fields: [{ key: "status", value: "done" }],
			}),
		saved: STALE,
	},
	"a document's removal": {
		file: "docs/guide.md",
		run: (store, root) => store.removeDocument(root, GUIDE, REVISION),
		saved: STALE,
	},
	"a document's move": {
		file: "docs/guide.md",
		run: (store, root) => store.moveDocument(root, GUIDE, "docs/moved.md", REVISION),
		saved: STALE,
	},
	"a view's removal": {
		file: ".shipfr/views/mine.md",
		run: (store, root) => store.removeViewFile(root, "mine.md", REVISION),
		saved: STALE,
	},
	"an undone import": {
		file: issue,
		run: (store, root) => store.discardFiles(root, [{ path: issue, revision: REVISION }], []),
		saved: [issue],
	},
	"settling a killed create": {
		file: issue,
		others: {
			[`.shipfr/issues/${TEMPS[0]}`]: "link",
			[`.shipfr/issues/${TEMPS[1]}`]: "copy",
		},
		run: (store, root) => store.settleWrite(root, { file: NAME, temps: [...TEMPS] }, "forward"),
		saved: undefined,
	},
	"undoing a review": {
		file: review,
		others: { [`.shipfr/reviews/${TEMPS[1]}`]: "copy" },
		run: (store, root) => store.undoReviewWrite(root, { file: NAME, temps: [...TEMPS] }),
		saved: undefined,
	},
	"a placed review taken back": {
		file: review,
		others: { [`.shipfr/reviews/${TEMPS[0]}`]: "link" },
		run: (_store, root, ops) => unplaceFile(join(root, review), ops, at(root, ".shipfr/reviews")),
		saved: undefined,
	},
	"a placed review finished": {
		file: review,
		others: {
			[`.shipfr/reviews/${TEMPS[0]}`]: "link",
			[`.shipfr/reviews/${TEMPS[1]}`]: "copy",
		},
		run: (_store, root, ops) =>
			finishPlacedFile(join(root, review), ops, at(root, ".shipfr/reviews")),
		saved: undefined,
	},
};

/** The project of a place, its file held; `during` is what happens to the file while ShipFR waits. */
function held(place: Place, during: (path: string, root: string) => "held" | undefined) {
	const root = tempFolder();
	const path = join(root, place.file);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, ISSUE);
	for (const [other, how] of Object.entries(place.others ?? {})) {
		if (how === "link") linkSync(path, join(root, other));
		else writeFileSync(join(root, other), ISSUE);
	}
	const ops = heldOps(
		(each) => each === path,
		() => during(path, root),
	);
	const run = (): Promise<unknown> =>
		place.run(createFileContentStore({ fileOps: ops }), root, ops);
	return { root, path, run };
}

/** Saves as an editor does: the same file, its text replaced. */
const save = (path: string): undefined => void writeFileSync(path, SAVED);

describe("a file saved while a write waits for the program that holds it", () => {
	it.each(Object.entries(PLACES))("%s keeps what was saved", async (_title, place) => {
		const { path, run } = held(place, save);
		expect(await run()).toStrictEqual(place.saved);
		expect(readFileSync(path, "utf8")).toBe(SAVED);
	});

	it.each(Object.entries(PLACES))("%s goes on when it was only held", async (_title, place) => {
		const { path, run } = held(place, () => undefined);
		expect(await run()).not.toStrictEqual(place.saved ?? STALE);
		if (existsSync(path)) expect(readFileSync(path, "utf8")).not.toBe(SAVED);
	});

	it("a move keeps a file that appeared at the new name", async () => {
		const place = PLACES["a document's move"] as Place;
		const { root, path, run } = held(place, (_path, there) => {
			writeFileSync(join(there, "docs/moved.md"), SAVED);
			return undefined;
		});
		expect(await run()).toStrictEqual({ kind: "exists" });
		expect(readFileSync(join(root, "docs/moved.md"), "utf8")).toBe(SAVED);
		expect(readFileSync(path, "utf8")).toBe(ISSUE);
	});

	it("a removal that puts the file back keeps one that appeared at its name", async () => {
		const root = tempFolder();
		const file = ".shipfr/executions/ATL-1-x1.md";
		const path = join(root, file);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, ISSUE);
		// This file system has no hard links, so the file goes back by a rename, which is what the hold refuses.
		let linkless = false;
		const ops = heldOps(
			(each) => linkless && each === path,
			() => save(path),
			{
				...plainFileOps,
				rename: async (from, to) => {
					// Changed just before it is moved aside, so the removal puts it back.
					if (from === path) writeFileSync(path, "changed\n");
					await plainFileOps.rename(from, to);
				},
				link: async () => {
					linkless = true;
					throw Object.assign(new Error("ENOTSUP"), { code: "ENOTSUP" });
				},
			},
		);
		const store = createFileContentStore({ fileOps: ops });
		const outcome = await store.removeRecordFile(root, file, REVISION, {
			begin: async () => undefined,
		});
		expect(outcome).toMatchObject({ kind: "changed", keptAside: expect.stringMatching(/\.tmp$/) });
		expect(readFileSync(path, "utf8")).toBe(SAVED);
	});

	it("a create's last rename keeps what was saved in the new file", async () => {
		const path = join(tempFolder(), NAME);
		// The first refusals are the clean-up's: the new file is there by then.
		const ops = heldOps(
			(each) => each === path && existsSync(path),
			() => save(path),
		);
		expect(await createFile(path, Buffer.from(ISSUE), ops)).toBe(true);
		expect(readFileSync(path, "utf8")).toBe(SAVED);
	});
});

describe("a file that is another thing by a later try", () => {
	const edit = PLACES["an issue's edit"] as Place;

	it("gone is a conflict, and it stays gone", async () => {
		const { path, run } = held(edit, (at) => void rmSync(at));
		expect(await run()).toStrictEqual({ kind: "stale", currentRevision: "" });
		expect(readdirSync(dirname(path))).toStrictEqual([]);
	});

	it("a folder is a conflict, and it stays", async () => {
		const { path, run } = held(edit, (at) => {
			rmSync(at);
			mkdirSync(at);
			writeFileSync(join(at, "mine.md"), SAVED);
			return undefined;
		});
		const outcome = await run().catch((error: unknown) => error);
		if (!(outcome instanceof PortFailure))
			expect(outcome).toStrictEqual({ kind: "stale", currentRevision: "" });
		expect(readFileSync(join(path, "mine.md"), "utf8")).toBe(SAVED);
	});

	const noLinks =
		process.platform === "win32" ? "a link needs a right this user may lack" : undefined;
	it.skipIf(noLinks !== undefined)(
		skipped("a link is a conflict, and what it leads to stays", noLinks),
		async () => {
			const { root, path, run } = held(edit, (at, there) => {
				rmSync(at);
				writeFileSync(join(there, "mine.md"), ISSUE);
				symlinkSync(join(there, "mine.md"), at);
				return undefined;
			});
			expect(await run()).toStrictEqual({ kind: "stale", currentRevision: "" });
			expect(readFileSync(join(root, "mine.md"), "utf8")).toBe(ISSUE);
			expect(readFileSync(path, "utf8")).toBe(ISSUE);
		},
	);
});

const reads = process.platform === "win32" || process.getuid?.() === 0;
describe.skipIf(reads)(
	skipped(
		"a file held so that nobody can read it",
		reads ? "it needs a file this user can't read, by its mode" : undefined,
	),
	() => {
		const edit = PLACES["an issue's edit"] as Place;

		it("is tried again, and written once it can be read and is as it was", async () => {
			let waits = 0;
			const { path, run } = held(edit, (at) => {
				waits += 1;
				chmodSync(at, waits === 1 ? 0 : 0o644);
				return undefined;
			});
			expect(await run()).toMatchObject({ kind: "written" });
			expect(waits).toBe(2);
			expect(readFileSync(path, "utf8")).toBe(ISSUE.replace("todo", "done"));
		});

		it.each(["undoing a review", "settling a killed create"])(
			"is tried again by %s, which then goes through",
			async (title) => {
				let waits = 0;
				const { path, run } = held(PLACES[title] as Place, (at) => {
					waits += 1;
					chmodSync(at, waits === 1 ? 0 : 0o644);
					return undefined;
				});
				const copy = join(dirname(path), TEMPS[1]);
				const { ino } = statSync(copy);
				await run();
				expect(waits).toBe(2);
				// The undone review is gone; the settled create's name holds the copy.
				expect(existsSync(path) ? statSync(path).ino : null).toBe(
					title === "undoing a review" ? null : ino,
				);
				expect(readdirSync(dirname(path)).filter((name) => name.endsWith(".tmp"))).toStrictEqual(
					[],
				);
			},
		);

		it("fails at the bound with the hint when it never can be, with nothing changed", async () => {
			const { path, run } = held(edit, (at) => void chmodSync(at, 0));
			const failure = await run().catch((error: unknown) => error);
			chmodSync(path, 0o644);
			expect(failure).toBeInstanceOf(PortFailure);
			expect((failure as PortFailure).error).toMatchObject({
				code: "io.failure",
				hint: expect.stringContaining("Another program may have the file open"),
				details: { errno: "EACCES" },
			});
			expect(readFileSync(path, "utf8")).toBe(ISSUE);
			expect(readdirSync(dirname(path))).toStrictEqual([NAME]);
		});
	},
);

describe("a review placed with an issue's edit", () => {
	it("is placed and finished whole when nothing holds it", async () => {
		const root = tempFolder();
		const path = join(root, NAME);
		const temps = [join(root, TEMPS[0]), join(root, TEMPS[1])] as const;
		const ops = heldOps(
			() => false,
			() => undefined,
		);
		expect(await placeFile(path, Buffer.from(ISSUE), ops, temps)).toBe(true);
		await finishPlacedFile(path, ops, temps);
		expect(readdirSync(root)).toStrictEqual([NAME]);
	});
});
