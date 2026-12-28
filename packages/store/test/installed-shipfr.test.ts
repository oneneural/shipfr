import { chmodSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { skipped } from "../../../test/skips.ts";
import { tempRoot } from "../../../test/temp.ts";
import { installedShipfr, isGone } from "../src/index.ts";

// Which `shipfr` stands in for one whose files an upgrade removed (SHIP-685): the person's, by the rule of SHIP-678, and
// never one that the repository a session runs in can bring. The platform is injected where Windows' lookup differs.

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A person's home, a repository in it, and a folder an install left on the PATH, which has a `shipfr`. */
function person() {
	const root = tempRoot("shipfr-installed-");
	roots.push(root);
	const home = join(root, "home");
	const project = join(home, "dev", "atlas");
	mkdirSync(join(project, ".git"), { recursive: true });
	return { root, home, project, bin: program(join(root, "opt", "bin"), "shipfr") };
}

/** Puts an executable `name` in `folder`, and answers the folder. */
function program(folder: string, name: string, text = "#!/bin/sh\n"): string {
	mkdirSync(folder, { recursive: true });
	writeFileSync(join(folder, name), text);
	chmodSync(join(folder, name), 0o755);
	return folder;
}

const noLinks =
	process.platform === "win32" ? "a link to a file needs a right on Windows" : undefined;

const on = (...folders: string[]): string => folders.join(delimiter);
/** Not started, and why. */
const refused = (why: Record<string, unknown>) => ({ kind: "refused", why });
const inProject = (folder: string) => refused({ kind: "project", folder });
/** The lookup of macOS and Linux, on any system. */
const find = (cwd: string, home: string, path: string) =>
	installedShipfr({ path, cwd, home, platform: "linux" });

describe("the installed ShipFR", () => {
	it("is the first shipfr on the PATH, started with the PATH it was found on", async () => {
		const { root, home, project, bin } = person();
		const second = program(join(root, "usr", "bin"), "shipfr");
		const empty = join(root, "gone", "bin");
		expect(await find(project, home, on(empty, bin, second))).toStrictEqual({
			kind: "found",
			shipfr: join(bin, "shipfr"),
			program: join(bin, "shipfr"),
			args: [],
			path: on(empty, bin, second),
		});
		expect(await find(project, home, on(empty))).toBeNull();
		expect(await find(project, home, "")).toBeNull();
	});

	it("is never in the repository of the working folder, whose folders leave the PATH too", async () => {
		const { root, home, project, bin } = person();
		const inner = join(project, "packages", "app");
		mkdirSync(inner, { recursive: true });
		const tools = program(join(project, "tools"), "shipfr");
		const link = join(root, "link");
		symlinkSync(tools, link, "junction");
		for (const cwd of [project, inner]) {
			for (const planted of [tools, link, join(inner, "..", "..", "tools")]) {
				expect(await find(cwd, home, on(planted))).toStrictEqual({
					...inProject(project),
					shipfr: join(planted, "shipfr"),
				});
				expect(await find(cwd, home, on(planted, bin))).toMatchObject({
					shipfr: join(bin, "shipfr"),
					path: bin,
				});
			}
		}
	});

	it("is never found through a relative or empty folder, or a node_modules/.bin", async () => {
		const { root, home, project, bin } = person();
		const other = program(join(root, "other", "node_modules", ".bin"), "shipfr");
		expect(await find(project, home, on("", ".", "tools", other))).toMatchObject({
			shipfr: join(other, "shipfr"),
			...refused({ kind: "package_bin" }),
		});
		const relative = join("..", "..", "..", "opt", "bin");
		expect(await find(project, home, on("tools", relative))).toMatchObject({
			shipfr: join(bin, "shipfr"),
			...refused({ kind: "relative" }),
		});
		expect(await find(project, home, on("", ".", "tools"))).toBeNull();
		expect(await find(project, home, on("", ".", "tools", other, bin))).toMatchObject({
			path: bin,
		});
	});

	it.skipIf(noLinks !== undefined)(
		skipped("is refused when it is a link into the repository, whatever comes after it", noLinks),
		async () => {
			const { root, home, project, bin } = person();
			const tools = program(join(project, "tools"), "shipfr");
			const linked = join(root, "linked");
			mkdirSync(linked);
			symlinkSync(join(tools, "shipfr"), join(linked, "shipfr"));
			expect(await find(project, home, on(linked, bin))).toMatchObject(inProject(project));
		},
	);

	it("is never in a repository around it, or in the main checkout of a linked worktree", async () => {
		const { home, project } = person();
		// A repository kept in another one.
		const inside = join(project, "vendor", "lib");
		mkdirSync(join(inside, ".git"), { recursive: true });
		const outer = program(join(project, "tools"), "shipfr");
		expect(await find(inside, home, on(outer))).toMatchObject(inProject(project));
		// A worktree beside its main checkout, as `git worktree add` writes it.
		const worktree = join(home, "dev", "atlas-wt");
		const admin = join(project, ".git", "worktrees", "atlas-wt");
		mkdirSync(worktree);
		mkdirSync(admin, { recursive: true });
		writeFileSync(join(worktree, ".git"), `gitdir: ${admin}\n`);
		writeFileSync(join(admin, "commondir"), "../..\n");
		expect(await find(worktree, home, on(outer))).toMatchObject(inProject(project));
	});

	it("is never in a working folder that is no repository, unless that holds the person's home", async () => {
		const { root, home } = person();
		const plain = join(home, "notes");
		const tools = program(join(plain, "tools"), "shipfr");
		expect(await find(plain, home, on(tools))).toMatchObject(inProject(plain));
		const own = program(join(home, ".local", "bin"), "shipfr");
		const found = { shipfr: join(own, "shipfr"), path: own };
		// A session opened in the home, or above it, as a desktop app opens one in `/`.
		expect(await find(home, home, on(own))).toMatchObject(found);
		expect(await find(root, home, on(own))).toMatchObject(found);
		// A home that is a repository of its own doesn't take its projects' sessions with it.
		mkdirSync(join(home, ".git"));
		expect(await find(join(home, "dev", "atlas"), home, on(own))).toMatchObject(found);
		expect(await find(home, home, on(own))).toMatchObject(inProject(home));
	});
});

const NPM_CMD = (script: string) =>
	`@ECHO off\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n)\r\n"%_prog%"  "%dp0%\\${script}" %*\r\n`;

describe("the installed ShipFR on Windows", () => {
	const lookup = (cwd: string, home: string, path: string) =>
		installedShipfr({ path, cwd, home, platform: "win32" });

	/** An npm prefix: `shipfr.cmd`, and the script it names. */
	function npm(root: string) {
		const bin = program(
			join(root, "npm"),
			"shipfr.cmd",
			NPM_CMD("node_modules\\shipfr\\dist\\bin.js"),
		);
		const script = join(bin, "node_modules", "shipfr", "dist", "bin.js");
		mkdirSync(dirname(script), { recursive: true });
		writeFileSync(script, "");
		return { bin, script };
	}

	it("is the script npm's shim names, run by the Node beside it or on the PATH, never by cmd", async () => {
		const { root, home, project } = person();
		const { bin, script } = npm(root);
		// No Node anywhere it may look, and one the repository holds.
		const planted = program(join(project, "tools"), "node.exe");
		expect(await lookup(project, home, on(planted, bin))).toMatchObject(
			refused({ kind: "no_node" }),
		);
		const nodes = program(join(root, "nodejs"), "node.exe");
		expect(await lookup(project, home, on(planted, bin, nodes))).toStrictEqual({
			kind: "found",
			shipfr: join(bin, "shipfr.cmd"),
			program: join(nodes, "node.exe"),
			args: [script],
			path: on(bin, nodes),
		});
		program(bin, "node.exe");
		expect(await lookup(project, home, on(bin, nodes))).toMatchObject({
			program: join(bin, "node.exe"),
		});
	});

	it("is refused when the shim names no script that is there", async () => {
		const shim = refused({ kind: "shim" });
		const { root, home, project } = person();
		const nodes = program(join(root, "nodejs"), "node.exe");
		const { bin, script } = npm(root);
		rmSync(script);
		expect(await lookup(project, home, on(bin, nodes))).toMatchObject(shim);
		const other = program(join(root, "volta"), "shipfr.cmd", "@volta run shipfr %*\r\n");
		expect(await lookup(project, home, on(other, nodes))).toMatchObject(shim);
		const exe = program(join(root, "exe"), "shipfr.exe");
		expect(await lookup(project, home, on(exe, nodes))).toMatchObject(shim);
	});
});

describe("isGone", () => {
	it("is true once nothing is there, a folder above it included", async () => {
		const { root, bin } = person();
		expect(await isGone(join(bin, "shipfr"))).toBe(false);
		expect(await isGone(join(bin, "shipfr", "below"))).toBe(true);
		rmSync(join(root, "opt"), { recursive: true });
		expect(await isGone(join(bin, "shipfr"))).toBe(true);
	});

	it.skipIf(noLinks !== undefined)(
		skipped("is true for a link whose file is gone, as Homebrew's can be", noLinks),
		async () => {
			const { root, bin } = person();
			symlinkSync(join(bin, "shipfr"), join(root, "shipfr"));
			expect(await isGone(join(root, "shipfr"))).toBe(false);
			rmSync(join(bin, "shipfr"));
			expect(await isGone(join(root, "shipfr"))).toBe(true);
		},
	);
});
