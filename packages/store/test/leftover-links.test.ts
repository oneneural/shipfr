import {
	linkSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	statSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { NewIssueFile } from "@shipfr/core";
import { PortFailure } from "@shipfr/core";
import { revisionOf } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { createFile } from "../src/atomic.ts";
import { type FileOps, plainFileOps, type WriteHandle } from "../src/file-ops.ts";
import { createFileContentStore } from "../src/index.ts";
import { heldOps } from "./held.ts";
import { snapshot, tempFolder } from "./temp.ts";

// SHIP-496: a new file is claimed by a hard link from a temporary one, whose name then goes. A scanner that holds the
// new file on Windows, or a kill, can leave that name behind: a second hard link, which a replace refuses, so the file
// could never be edited again. The clean-up waits for the scanner, and the next write clears ShipFR's own leftover,
// never a link someone else made.

const NAME = "ATL-1-one.md";
const TEXT = "---\nid: ATL-1\nstatus: todo\n---\n\nBody.\n";
const NEW: NewIssueFile = {
	fields: [
		{ key: "id", value: "ATL-1" },
		{ key: "status", value: "todo" },
	],
	body: "Body.\n",
};
const LEFT = `.${NAME}.4321.0a1b2c3d.tmp`;
const DONE = {
	expectedRevision: revisionOf(Buffer.from(TEXT)),
	fields: [{ key: "status" as const, value: "done" }],
};

function project(): { root: string; issues: string; path: string } {
	const root = tempFolder();
	const issues = join(root, ".shipfr", "issues");
	mkdirSync(issues, { recursive: true });
	return { root, issues, path: join(issues, NAME) };
}

const edited = (path: string): void => {
	expect(readFileSync(path, "utf8")).toBe(TEXT.replace("todo", "done"));
	expect(statSync(path).nlink).toBe(1);
};

describe("a create whose new file another program holds", () => {
	it("waits for it and leaves no second name", async () => {
		const { root, issues, path } = project();
		const ops = heldOps(
			(each) => each.endsWith(".tmp") || each === path,
			() => undefined,
		);
		// Held from the moment the file appears: the link itself goes through.
		const scanned: FileOps = { ...ops, link: plainFileOps.link };
		const store = createFileContentStore({ fileOps: scanned });
		expect((await store.createIssueFile(root, NAME, NEW)).kind).toBe("created");
		expect(readdirSync(issues)).toStrictEqual([NAME]);
		expect(statSync(path).nlink).toBe(1);
	});

	it("held for good, is created all the same, and the next edit clears what was left", async () => {
		const { root, issues, path } = project();
		const ops = heldOps(
			(each) => each.endsWith(".tmp") || each === path,
			() => "held",
		);
		const scanned: FileOps = { ...ops, link: plainFileOps.link };
		expect(
			(await createFileContentStore({ fileOps: scanned }).createIssueFile(root, NAME, NEW)).kind,
		).toBe("created");
		expect(statSync(path).nlink).toBe(2);
		const made = readFileSync(path);
		const edit = { ...DONE, expectedRevision: revisionOf(made) };
		expect((await createFileContentStore().editIssueFields(root, NAME, edit)).kind).toBe("written");
		expect(readFileSync(path, "utf8")).toBe(made.toString("utf8").replace("todo", "done"));
		expect(statSync(path).nlink).toBe(1);
		// The copy, never linked to anything, is no obstacle: only the second name of the file had to go.
		expect(readdirSync(issues).filter((name) => !name.startsWith("."))).toStrictEqual([NAME]);
	});
});

describe("ShipFR's own leftover name", () => {
	it("goes with the next write, whichever step of the create was the last", async () => {
		for (const last of ["open", "link", "unlink", "rename"] as const) {
			const { root, path } = project();
			// Killed right after the `n`th call of `last`: nothing after it happens.
			for (let n = 1; n <= 2; n++) {
				let calls = 0;
				let dead = false;
				const opened: WriteHandle[] = [];
				const kill =
					<A extends unknown[], R>(name: string, call: (...args: A) => Promise<R>) =>
					async (...args: A): Promise<R> => {
						if (dead) throw new Error("killed");
						const result = await call(...args);
						if (name === last && ++calls === n) {
							dead = true;
							throw new Error("killed");
						}
						return result;
					};
				const ops: FileOps = {
					open: kill("open", async (path, flags, mode) => {
						const handle = await plainFileOps.open(path, flags, mode);
						opened.push(handle);
						return handle;
					}),
					link: kill("link", plainFileOps.link),
					rename: kill("rename", plainFileOps.rename),
					unlink: kill("unlink", plainFileOps.unlink),
				};
				await createFile(path, Buffer.from(TEXT), ops).catch(() => undefined);
				// A killed process's files are closed by the system.
				for (const handle of opened) await handle.close().catch(() => undefined);
				const there = readdirSync(join(root, ".shipfr", "issues")).includes(NAME);
				if (there) {
					const { kind } = await createFileContentStore().editIssueFields(root, NAME, DONE);
					expect(kind, `after ${last} ${n}`).toBe("written");
					edited(path);
					unlinkSync(path);
				}
			}
		}
	});

	it("goes under a create still running with no harm: it answers created, and the edit stays", async () => {
		const { root, issues, path } = project();
		let edit = "";
		// The project lock rules this out between ShipFR's processes; here the edit lands without it.
		const ops: FileOps = {
			...plainFileOps,
			link: async (from, to) => {
				await plainFileOps.link(from, to);
				const made = readFileSync(to);
				const outcome = await createFileContentStore().editIssueFields(root, NAME, {
					...DONE,
					expectedRevision: revisionOf(made),
				});
				expect(outcome.kind).toBe("written");
				edit = made.toString("utf8").replace("todo", "done");
			},
		};
		const store = createFileContentStore({ fileOps: ops });
		expect((await store.createIssueFile(root, NAME, NEW)).kind).toBe("created");
		expect(readFileSync(path, "utf8")).toBe(edit);
		expect(readdirSync(issues)).toStrictEqual([NAME]);
	});

	it("goes when the file has another name since, in the same folder", async () => {
		const { root, issues, path } = project();
		writeFileSync(join(issues, "ATL-1-old.md"), TEXT);
		linkSync(join(issues, "ATL-1-old.md"), join(issues, ".ATL-1-old.md.4321.0a1b2c3d.tmp"));
		renameSync(join(issues, "ATL-1-old.md"), path);
		expect((await createFileContentStore().editIssueFields(root, NAME, DONE)).kind).toBe("written");
		edited(path);
		expect(readdirSync(issues)).toStrictEqual([NAME]);
	});

	it("isn't in the way of an upgrade's plan, which only reads", async () => {
		const { root, issues, path } = project();
		writeFileSync(path, TEXT);
		linkSync(path, join(issues, LEFT));
		const before = snapshot(root);
		expect(await createFileContentStore().shipfrFileRefusal(root, `issues/${NAME}`)).toBeNull();
		expect(snapshot(root)).toStrictEqual(before);
	});

	it("stays when the edit is refused its look at a name that changed meanwhile", async () => {
		const { root, issues, path } = project();
		writeFileSync(path, TEXT);
		linkSync(path, join(issues, LEFT));
		// While ShipFR waits to remove the leftover, the person's own file takes its name: never removed.
		const ops = heldOps(
			(each) => each.endsWith(LEFT),
			() => {
				unlinkSync(join(issues, LEFT));
				writeFileSync(join(issues, LEFT), "mine\n");
				return undefined;
			},
		);
		const store = createFileContentStore({ fileOps: ops });
		expect((await store.editIssueFields(root, NAME, DONE)).kind).toBe("written");
		edited(path);
		expect(readFileSync(join(issues, LEFT), "utf8")).toBe("mine\n");
	});
});

describe("a hard link someone else made", () => {
	/** Each way a second name can differ from ShipFR's leftover; `make` answers the names that must stay. */
	const LINKS: Readonly<Record<string, (path: string, root: string, issues: string) => string[]>> =
		{
			"by a name of its own": (path, _root, issues) => {
				linkSync(path, join(issues, "copy.md"));
				return [join(issues, "copy.md")];
			},
			"by a hidden name not in ShipFR's form": (path, _root, issues) => {
				linkSync(path, join(issues, `.${NAME}.tmp`));
				return [join(issues, `.${NAME}.tmp`)];
			},
			"in another folder, though in ShipFR's form": (path, root) => {
				linkSync(path, join(root, LEFT));
				return [join(root, LEFT)];
			},
			"beside a leftover, so 3 in all": (path, root, issues) => {
				linkSync(path, join(root, "mine.md"));
				linkSync(path, join(issues, LEFT));
				return [join(root, "mine.md"), join(issues, LEFT)];
			},
			"with another file under a name in ShipFR's form": (path, root, issues) => {
				linkSync(path, join(root, "mine.md"));
				writeFileSync(join(issues, LEFT), TEXT);
				return [join(root, "mine.md"), join(issues, LEFT)];
			},
		};

	it.each(Object.entries(LINKS))(
		"%s is never removed, and the refusal says what to do",
		async (_title, make) => {
			const { root, issues, path } = project();
			writeFileSync(path, TEXT);
			const stay = make(path, root, issues);
			const before = snapshot(root);
			const store = createFileContentStore();
			const failure = await store
				.editIssueFields(root, NAME, DONE)
				.catch((error: unknown) => error);
			expect(failure).toBeInstanceOf(PortFailure);
			expect((failure as PortFailure).error).toMatchObject({
				code: "io.failure",
				message: expect.stringContaining("hard links"),
				hint: expect.stringContaining("hard link"),
			});
			expect(await store.shipfrFileRefusal(root, `issues/${NAME}`)).toContain("hard links");
			expect(snapshot(root)).toStrictEqual(before);
			for (const each of stay) expect(readFileSync(each, "utf8")).toBe(TEXT);
		},
	);
});
