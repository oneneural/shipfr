import {
	chmodSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { isAbsolutePath as storesRule } from "@shipfr/store";
import { describe, expect, it } from "vitest";
import { compileCacheFolder, homeFolder, isAbsolutePath } from "../src/compile-cache.ts";
import { machine, VERSION } from "./harness.ts";
import { shipfr } from "./service-harness.ts";

// SHIP-148.4: the entry turns on Node's compile cache in the platform's cache folder, one folder per ShipFR version.
// Whatever state the cache is in, a command prints and exits exactly as it would without it.

describe("the compile cache's folder", () => {
	const home = "/home/dana";
	const at = (env: Record<string, string>, platform: NodeJS.Platform = "linux") =>
		compileCacheFolder({ env, platform, home });

	it("is the platform's cache folder", () => {
		expect(at({})).toBe("/home/dana/.cache/shipfr/compile");
		expect(at({ XDG_CACHE_HOME: "/var/cache/dana" })).toBe("/var/cache/dana/shipfr/compile");
		expect(at({}, "darwin")).toBe("/home/dana/Library/Caches/shipfr/compile");
		expect(at({ LOCALAPPDATA: "C:\\Users\\dana\\AppData\\Local" }, "win32")).toBe(
			"C:\\Users\\dana\\AppData\\Local\\shipfr-cache\\compile",
		);
	});

	it("ignores a relative or empty XDG_CACHE_HOME, and SHIPFR_HOME", () => {
		expect(at({ XDG_CACHE_HOME: "cache" })).toBe("/home/dana/.cache/shipfr/compile");
		expect(at({ XDG_CACHE_HOME: "" })).toBe("/home/dana/.cache/shipfr/compile");
		expect(at({ SHIPFR_HOME: "/srv/shipfr" })).toBe("/home/dana/.cache/shipfr/compile");
	});

	it("is none when it would hang on the folder a command runs in", () => {
		const none = (home: string, platform: NodeJS.Platform, env = {}) =>
			compileCacheFolder({ env, platform, home });
		expect(none("", "linux")).toBeUndefined();
		expect(none("rel", "linux")).toBeUndefined();
		expect(none("", "darwin")).toBeUndefined();
		expect(none("", "win32")).toBeUndefined();
		expect(none("C:\\Users\\dana", "win32", { LOCALAPPDATA: "Local" })).toBeUndefined();
		expect(none("", "linux", { XDG_CACHE_HOME: "/var/cache" })).toBe("/var/cache/shipfr/compile");
	});

	it("calls the same paths absolute as the store's data folder does", () => {
		const paths = [
			"/x",
			"//x/y",
			"C:\\x",
			"c:/x",
			"\\\\s\\x",
			"\\\\?\\C:\\x",
			"C:x",
			"C:",
			"\\x",
			"~/x",
			"x",
			"",
		];
		for (const platform of ["linux", "darwin", "win32"] as const) {
			for (const path of paths) {
				expect([path, isAbsolutePath(path, platform)]).toStrictEqual([
					path,
					storesRule(path, platform),
				]);
			}
		}
	});

	it("takes the account's own home for an empty HOME, and none where the system knows none", () => {
		const system = {
			homedir: () => "/from/env",
			userInfo: () => ({ homedir: "/home/dana" }),
		} as unknown as Parameters<typeof homeFolder>[2];
		expect(homeFolder({ HOME: "/from/env" }, "linux", system)).toBe("/from/env");
		expect(homeFolder({ HOME: "" }, "linux", system)).toBe("/home/dana");
		expect(homeFolder({ USERPROFILE: "" }, "win32", system)).toBe("/home/dana");
		expect(homeFolder({ HOME: "" }, "win32", system)).toBe("/from/env");
		const none = (): never => {
			throw new Error("ENOENT");
		};
		const unknown = { homedir: none, userInfo: none };
		expect(homeFolder({}, "linux", unknown)).toBe("");
		expect(homeFolder({ HOME: "" }, "linux", unknown)).toBe("");
	});

	it("is none when Node's own variables decide", () => {
		expect(at({ NODE_DISABLE_COMPILE_CACHE: "1" })).toBeUndefined();
		// Node turns the cache off when the variable is set at all, even empty.
		expect(at({ NODE_DISABLE_COMPILE_CACHE: "" }, "darwin")).toBeUndefined();
		expect(at({ NODE_COMPILE_CACHE: "/var/tmp/node-cache" })).toBeUndefined();
		// An empty NODE_COMPILE_CACHE turns nothing on in Node, so ShipFR's folder is used.
		expect(at({ NODE_COMPILE_CACHE: "" })).toBe("/home/dana/.cache/shipfr/compile");
	});
});

describe("the binary with a compile cache", () => {
	// ShipFR's own cache, not the run's shared one that childEnv gives every other test's process (SHIP-389).
	const OWN = { NODE_COMPILE_CACHE: undefined };

	/** A machine, its cache root and this version's folder, as the binary resolves them there. */
	function setup() {
		const m = machine();
		const root = compileCacheFolder({ env: {}, platform: process.platform, home: m.home }) ?? "";
		return { m, root, folder: join(root, VERSION) };
	}

	/** The cache entries Node wrote under a version's folder (one subfolder per Node version). */
	function entries(folder: string): string[] {
		if (!existsSync(folder)) return [];
		return readdirSync(folder).flatMap((node) =>
			readdirSync(join(folder, node)).map((name) => join(folder, node, name)),
		);
	}

	const COMMANDS: readonly (readonly string[])[] = [
		["--version"],
		["project", "list", "--json"],
		["nope"],
	];

	/** Every command's output and exit code; uncached, as the reference. */
	function outputs(m: ReturnType<typeof machine>, env: Record<string, string> = {}) {
		return COMMANDS.map((args) => shipfr(args, m.home, m, { ...OWN, ...env }));
	}

	it("is made on the first run, and the output is the same as without it", () => {
		const { m, folder } = setup();
		const uncached = outputs(m, { NODE_DISABLE_COMPILE_CACHE: "1" });
		expect(existsSync(join(m.home, ".cache"))).toBe(false);
		expect(uncached[0]).toStrictEqual({ code: 0, stdout: `${VERSION}\n`, stderr: "" });

		expect(outputs(m)).toStrictEqual(uncached);
		expect(entries(folder).length).toBeGreaterThan(0);
		if (process.platform !== "win32") expect(statSync(folder).mode & 0o777).toBe(0o700);
		// Warm: read from the cache, same again.
		expect(outputs(m)).toStrictEqual(uncached);
	});

	it("drops an older version's folder when this version's is new, and keeps what isn't a folder", () => {
		const { m, root, folder } = setup();
		mkdirSync(join(root, "0.1.0-pre.1", "v24.16.0-x64-0-1000"), { recursive: true });
		writeFileSync(join(root, "0.1.0-pre.1", "v24.16.0-x64-0-1000", "1234abcd"), "old code");
		writeFileSync(join(root, "notes.txt"), "mine");

		expect(shipfr(["--version"], m.home, m, OWN).stdout).toBe(`${VERSION}\n`);
		expect(readdirSync(root).sort()).toStrictEqual([VERSION, "notes.txt"].sort());
		expect(entries(folder).length).toBeGreaterThan(0);

		// Once this version's folder exists, another version's (say, a second install) is left alone.
		mkdirSync(join(root, "0.2.0"));
		shipfr(["--version"], m.home, m, OWN);
		expect(existsSync(join(root, "0.2.0"))).toBe(true);
	});

	it("rewrites a damaged entry, and the command runs as before", () => {
		const { m, folder } = setup();
		const uncached = outputs(m, { NODE_DISABLE_COMPILE_CACHE: "1" });
		outputs(m);
		const written = entries(folder);
		expect(written.length).toBeGreaterThan(0);
		// One entry cut short, the rest overwritten with bytes Node can't have written.
		const damaged = written.map((_, i) => (i === 0 ? Buffer.from("xx") : Buffer.alloc(5000, 7)));
		for (const [i, path] of written.entries()) writeFileSync(path, damaged[i] ?? "");

		expect(outputs(m)).toStrictEqual(uncached);
		const rewritten = written.filter(
			(path, i) => !readFileSync(path).equals(damaged[i] ?? Buffer.alloc(0)),
		);
		expect(rewritten).toStrictEqual(written);
	});

	it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
		"leaves the command as it is when the cache can't be made or written",
		() => {
			const { m, root, folder } = setup();
			const uncached = outputs(m, { NODE_DISABLE_COMPILE_CACHE: "1" });

			// The cache root's parent is read-only: no folder.
			mkdirSync(join(root, ".."), { recursive: true });
			chmodSync(join(root, ".."), 0o500);
			try {
				expect(outputs(m)).toStrictEqual(uncached);
				expect(existsSync(root)).toBe(false);
			} finally {
				chmodSync(join(root, ".."), 0o700);
			}

			// This version's folder is read-only: Node can't write an entry.
			mkdirSync(folder, { recursive: true });
			chmodSync(folder, 0o500);
			try {
				expect(outputs(m)).toStrictEqual(uncached);
				expect(readdirSync(folder)).toStrictEqual([]);
			} finally {
				chmodSync(folder, 0o700);
			}
		},
	);

	it("follows Node's own variables: off with NODE_DISABLE_COMPILE_CACHE, Node's folder with NODE_COMPILE_CACHE", () => {
		const { m } = setup();
		expect(shipfr(["--version"], m.home, m, { NODE_DISABLE_COMPILE_CACHE: "" }).stdout).toBe(
			`${VERSION}\n`,
		);
		expect(existsSync(join(m.home, ".cache"))).toBe(false);

		const theirs = join(m.root, "node-cache");
		const run = shipfr(["--version"], m.home, m, { NODE_COMPILE_CACHE: theirs });
		expect(run).toStrictEqual({ code: 0, stdout: `${VERSION}\n`, stderr: "" });
		expect(existsSync(join(m.home, ".cache"))).toBe(false);
		expect(entries(theirs).length).toBeGreaterThan(0);
	});
});
