import {
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import type { SourceRead } from "@shipfr/core";
import { parseSource } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { createFileContentStore } from "../src/index.ts";
import { createParseCache, EXECUTION_CACHE_BYTES, executionMemory } from "../src/parse-cache.ts";
import { tempFolder } from "./temp.ts";

// SHIP-148.1: an issue file's parse is reused only while its bytes are unchanged. Every read still reads the file, and a
// parse is reused only when the bytes just read have the revision of the ones it was made from, so no edit outside
// ShipFR, whatever its size, times or inode, is ever hidden.

const UID = "019b3fa1-2ce8-7000-8000-000000000001";
const NAME = "ATL-1-one.md";

const heapUsed = (): number => {
	setFlagsFromString("--expose-gc");
	const gc = runInNewContext("gc") as () => void;
	gc();
	gc();
	return process.memoryUsage().heapUsed;
};

function issue(title: string, status = "todo"): string {
	return `---\nschema_version: 1\nuid: "${UID}"\nid: "ATL-1"\ntitle: "${title}"\nstatus: ${status}\n---\n\nBody.\n`;
}

function project(): { root: string; path: (name?: string) => string } {
	const root = tempFolder();
	mkdirSync(join(root, ".shipfr", "issues"), { recursive: true });
	return { root, path: (name = NAME) => join(root, ".shipfr", "issues", name) };
}

type Read = Extract<SourceRead, { kind: "read" }>;

function readOf(read: SourceRead): Read {
	if (read.kind !== "read") throw new Error(`not read: ${JSON.stringify(read)}`);
	return read;
}

function title(read: SourceRead): unknown {
	const { source } = readOf(read);
	return source.ok ? source.data.title : undefined;
}

describe("reusing an issue file's parse", () => {
	it("reuses the parse while the bytes are the same, and still gives the file's current time", async () => {
		const store = createFileContentStore();
		const { root, path } = project();
		writeFileSync(path(), issue("One"));
		const first = readOf(await store.readIssueFile(root, NAME));
		utimesSync(path(), new Date("2030-01-01T00:00:00Z"), new Date("2030-01-01T00:00:00Z"));
		const second = readOf(await store.readIssueFile(root, NAME));
		expect(second.source).toBe(first.source);
		expect(second.modifiedAt).toBe("2030-01-01T00:00:00.000Z");
		expect(first.modifiedAt).not.toBe(second.modifiedAt);
	});

	it("parses a file edited outside ShipFR again", async () => {
		const store = createFileContentStore();
		const { root, path } = project();
		writeFileSync(path(), issue("One"));
		const before = readOf(await store.readIssueFile(root, NAME));
		writeFileSync(path(), issue("A longer title"));
		const after = readOf(await store.readIssueFile(root, NAME));
		expect(title(after)).toBe("A longer title");
		expect(after.source.revision).not.toBe(before.source.revision);
	});

	it("parses a file written in place with the same size and times again", async () => {
		const store = createFileContentStore();
		const { root, path } = project();
		writeFileSync(path(), issue("One"));
		const { atime, mtime, size, ino } = statSync(path());
		await store.readIssueFile(root, NAME);
		writeFileSync(path(), issue("Two"));
		utimesSync(path(), atime, mtime);
		const now = statSync(path());
		expect([now.size, now.mtimeMs, now.ino]).toStrictEqual([size, mtime.getTime(), ino]);
		expect(title(await store.readIssueFile(root, NAME))).toBe("Two");
	});

	it("parses a file replaced by another with the same size and times again", async () => {
		const store = createFileContentStore();
		const { root, path } = project();
		writeFileSync(path(), issue("One"));
		const { atime, mtime } = statSync(path());
		await store.readIssueFile(root, NAME);
		writeFileSync(path("draft.tmp"), issue("Two"));
		utimesSync(path("draft.tmp"), atime, mtime);
		renameSync(path("draft.tmp"), path());
		expect(statSync(path()).mtimeMs).toBe(mtime.getTime());
		expect(title(await store.readIssueFile(root, NAME))).toBe("Two");
	});

	it("reads a file deleted and created again as it is now", async () => {
		const store = createFileContentStore();
		const { root, path } = project();
		writeFileSync(path(), issue("One"));
		const first = readOf(await store.readIssueFile(root, NAME));
		rmSync(path());
		expect(await store.readIssueFile(root, NAME)).toStrictEqual({ kind: "missing" });
		writeFileSync(path(), issue("Two"));
		expect(title(await store.readIssueFile(root, NAME))).toBe("Two");
		rmSync(path());
		writeFileSync(path(), issue("One"));
		// The same bytes again: the same parse is right for them.
		expect(readOf(await store.readIssueFile(root, NAME)).source).toStrictEqual(first.source);
	});

	it("follows a rename: the old name is gone, and a file renamed onto it is read as itself", async () => {
		const store = createFileContentStore();
		const { root, path } = project();
		const other = "ATL-2-two.md";
		writeFileSync(path(), issue("One"));
		writeFileSync(path(other), issue("Two"));
		await store.readIssueFile(root, NAME);
		await store.readIssueFile(root, other);
		renameSync(path(), path("ATL-1-renamed.md"));
		expect(await store.readIssueFile(root, NAME)).toStrictEqual({ kind: "missing" });
		expect(title(await store.readIssueFile(root, "ATL-1-renamed.md"))).toBe("One");
		renameSync(path(other), path());
		expect(title(await store.readIssueFile(root, NAME))).toBe("Two");
		expect(await store.readIssueFile(root, other)).toStrictEqual({ kind: "missing" });
	});

	it("reports a file made malformed, and reads it again once it is fixed", async () => {
		const store = createFileContentStore();
		const { root, path } = project();
		writeFileSync(path(), issue("One"));
		await store.readIssueFile(root, NAME);
		writeFileSync(path(), issue("One").replace('title: "One"', 'title: "One'));
		const broken = readOf(await store.readIssueFile(root, NAME));
		expect(broken.source.ok).toBe(false);
		// Reused while it stays malformed, diagnostics and all.
		expect(readOf(await store.readIssueFile(root, NAME)).source).toBe(broken.source);
		writeFileSync(path(), issue("Fixed"));
		expect(title(await store.readIssueFile(root, NAME))).toBe("Fixed");
	});

	it("never gives a kept parse for what is no longer a regular file", async () => {
		const store = createFileContentStore();
		const { root, path } = project();
		writeFileSync(path(), issue("One"));
		writeFileSync(path("target.txt"), issue("One"));
		await store.readIssueFile(root, NAME);
		rmSync(path());
		symlinkSync(path("target.txt"), path());
		expect(await store.readIssueFile(root, NAME)).toMatchObject({ kind: "unreadable" });
		rmSync(path());
		mkdirSync(path());
		expect(await store.readIssueFile(root, NAME)).toMatchObject({ kind: "unreadable" });
	});

	it("keeps each project's file of the same name apart", async () => {
		const store = createFileContentStore();
		const a = project();
		const b = project();
		writeFileSync(a.path(), issue("In A"));
		writeFileSync(b.path(), issue("In B"));
		expect(title(await store.readIssueFile(a.root, NAME))).toBe("In A");
		expect(title(await store.readIssueFile(b.root, NAME))).toBe("In B");
		expect(title(await store.readIssueFile(a.root, NAME))).toBe("In A");
	});

	it("gives a parse no caller can change", async () => {
		const store = createFileContentStore();
		const { root, path } = project();
		writeFileSync(path(), issue("One").replace("status: todo", "status: todo\nlabels: [a, b]"));
		const { source } = readOf(await store.readIssueFile(root, NAME));
		if (!source.ok) throw new Error("not parsed");
		const labels = source.data.labels as string[];
		expect(() => labels.push("c")).toThrow(TypeError);
		expect(() => {
			(source.data as Record<string, unknown>).title = "Changed";
		}).toThrow(TypeError);
		expect(title(await store.readIssueFile(root, NAME))).toBe("One");
		expect(readFileSync(path(), "utf8")).toContain("labels: [a, b]");
	});

	it("keeps at most its bound of bytes, the least recently used going first", async () => {
		const { root, path } = project();
		const size = Buffer.byteLength(issue("Title 0"));
		const store = createFileContentStore({ parseCacheBytes: size * 3 });
		for (let n = 0; n < 4; n++) writeFileSync(path(`ATL-${n}.md`), issue(`Title ${n}`));
		const first = readOf(await store.readIssueFile(root, "ATL-0.md")).source;
		const second = readOf(await store.readIssueFile(root, "ATL-1.md")).source;
		await store.readIssueFile(root, "ATL-2.md");
		// ATL-0 used again, so ATL-1 is the least recent when ATL-3 comes.
		expect(readOf(await store.readIssueFile(root, "ATL-0.md")).source).toBe(first);
		await store.readIssueFile(root, "ATL-3.md");
		expect(readOf(await store.readIssueFile(root, "ATL-0.md")).source).toBe(first);
		const again = readOf(await store.readIssueFile(root, "ATL-1.md")).source;
		expect(again).not.toBe(second);
		expect(again).toStrictEqual(second);
	});
});

// SHIP-410.2: an execution file's parse is reused by the same rule, in a cache of its own.
describe("reusing an execution file's parse", () => {
	const EXECUTION = "ATL-1-e1.md";
	const text = (phase: string): string =>
		`---\nschema_version: 1\nid: "ATL-1-e1"\n---\n\n## Progress 1\n\n- Phase: ${phase}\n`;

	function executions(): { root: string; path: string } {
		const root = tempFolder();
		mkdirSync(join(root, ".shipfr", "executions"), { recursive: true });
		return { root, path: join(root, ".shipfr", "executions", EXECUTION) };
	}

	it("reuses it while the bytes are the same, and parses an edit of the same size and times again", async () => {
		const store = createFileContentStore();
		const { root, path } = executions();
		writeFileSync(path, text("one"));
		const { atime, mtime } = statSync(path);
		const first = readOf(await store.readExecutionFile(root, EXECUTION)).source;
		expect(readOf(await store.readExecutionFile(root, EXECUTION)).source).toBe(first);
		writeFileSync(path, text("two"));
		utimesSync(path, atime, mtime);
		const { source } = readOf(await store.readExecutionFile(root, EXECUTION));
		expect(source.ok && source.body).toContain("- Phase: two");
	});

	it("weighs a kept one by the memory it takes, not its file's size, so the limit is a real one", () => {
		const entry = (n: number): string =>
			`## Progress ${n}\n\n- At: 2026-12-26T10:0${n}:00Z\n- Phase: building\n\nUnder way, step ${n}.\n`;
		const file = (n: number): Uint8Array =>
			Buffer.from(
				`---\nid: "ATL-${n}-e1"\nactor: "dana"\n---\n\n${[1, 2, 3, 4].map(entry).join("\n")}`,
			);
		const cache = createParseCache(EXECUTION_CACHE_BYTES, executionMemory);
		cache.parse("/p/warm-up.md", file(0));
		const before = heapUsed();
		for (let n = 1; n <= 500; n++) cache.parse(`/p/${n}.md`, file(n));
		const held = heapUsed() - before;
		expect(cache.size().entries).toBe(501);
		expect(held).toBeLessThan(cache.size().bytes);
		const small = createParseCache(10 * executionMemory(file(1).length), executionMemory);
		for (let n = 1; n < 100; n++) small.parse(`/p/${n}.md`, file(1));
		expect(small.size().entries).toBe(10);
	});

	it("never pushes an issue's parse out", async () => {
		const { root, path } = project();
		mkdirSync(join(root, ".shipfr", "executions"));
		writeFileSync(path(), issue("One"));
		const store = createFileContentStore({ parseCacheBytes: 10_000 });
		const kept = readOf(await store.readIssueFile(root, NAME)).source;
		writeFileSync(join(root, ".shipfr", "executions", EXECUTION), text("one"));
		await store.readExecutionFile(root, EXECUTION);
		expect(readOf(await store.readIssueFile(root, NAME)).source).toBe(kept);
	});
});

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

describe("the parse cache's bound", () => {
	it("never holds more bytes than its bound, or a file larger than it", () => {
		const one = bytes(issue("One"));
		const cache = createParseCache(one.length * 10);
		for (let n = 0; n < 100; n++) cache.parse(`/p/${n}.md`, bytes(issue(`Title ${n}`.padEnd(5))));
		expect(cache.size().entries).toBeLessThanOrEqual(10);
		expect(cache.size().bytes).toBeLessThanOrEqual(one.length * 10);
		cache.parse("/p/big.md", bytes(issue("x".repeat(one.length * 10))));
		expect(cache.size().bytes).toBeLessThanOrEqual(one.length * 10);
	});

	it("drops a path's earlier parse when its bytes change, counting only the new ones", () => {
		const cache = createParseCache(1024);
		cache.parse("/p/1.md", bytes(issue("One")));
		const longer = bytes(issue("A much longer title"));
		cache.parse("/p/1.md", longer);
		expect(cache.size()).toStrictEqual({ entries: 1, bytes: longer.length });
	});
});

// SHIP-148.6: V8 makes a slice of a string share the whole string's memory, so one kept field cut from a file's text
// keeps the whole text. Here each file has a long comment no field holds, so what the kept parses hold shows it.
describe("the memory a kept parse holds", () => {
	const FILES = 40;
	const COMMENT = 256 * 1024;
	const long = "a value long enough that V8 slices it rather than copying it";

	const file = (n: number, front: string, body: string): Uint8Array =>
		new TextEncoder().encode(`---\n# ${String(n).padEnd(COMMENT, "x")}\n${front}\n---\n${body}`);

	it.each([
		["the body", `id: ATL-1`, `\n${long}\n`],
		["a plain value", `title: ${long}`, ""],
		["a quoted value", `title: "${long}"`, ""],
		["a value inside a list of mappings", `related:\n  - issue_uid: ${long}`, ""],
		["a block value", `title: |\n  ${long}\n  ${long}`, ""],
		["a key", `${long.replaceAll(" ", "_")}: 1`, ""],
		["a malformed file's diagnostics", `${long.replaceAll(" ", "_")}: 1\n`.repeat(2).trimEnd(), ""],
	])("is not its file's whole text: %s", (_name, front, body) => {
		const cache = createParseCache(FILES * COMMENT * 2);
		cache.parse("/p/warm-up.md", file(0, front, body));
		const before = heapUsed();
		for (let n = 0; n < FILES; n++) cache.parse(`/p/${n}.md`, file(n, front, body));
		const held = heapUsed() - before;
		expect(cache.size().entries).toBe(FILES + 1);
		// Kept whole, the texts are 10 MB.
		expect(held).toBeLessThan((FILES * COMMENT) / 5);
	});

	it("gives the same parse as the file's own, whatever its values", () => {
		const text = [
			"---",
			"schema_version: 1",
			'title: "Ünïcode, 日本語 and \\uD83D\\uDE00"',
			"numbers: [1, -0.0, 1.5, .nan, .inf]",
			"nothing: null",
			"flag: true",
			"nested: { a: [{ b: c }], __proto__: x }",
			"shared: &s [one, two]",
			"again: *s",
			"---",
			"",
			"Bödy.\r\n",
		].join("\n");
		for (const each of [text, text.replace("flag: true", "flag: [")]) {
			const source = createParseCache().parse("/p/1.md", bytes(each));
			expect(source).toStrictEqual(parseSource(bytes(each)));
			expect(Object.isFrozen(source)).toBe(true);
		}
	});
});
