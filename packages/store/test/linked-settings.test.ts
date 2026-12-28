import {
	lstatSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { readClientConfig, writeClientEntry } from "../src/index.ts";
import { looksIn } from "./looks.ts";
import { snapshot, tempFolder } from "./temp.ts";

vi.mock("node:fs", async (original) => (await import("./looks.ts")).noting(await original()));
vi.mock("node:fs/promises", async (original) =>
	(await import("./looks.ts")).noting(await original()),
);

// SHIP-682: a repository can bring its `.mcp.json` as a symbolic link. ShipFR reads and writes it only while it stays
// in the checkout; Codex's own file is the person's, and is followed wherever they link it (client-config.test.ts).

/** `home/dev/atlas`, a checkout, and `home/.claude.json`, a file of the person's. */
function machine() {
	const home = realpathSync.native(tempFolder());
	const root = join(home, "dev", "atlas");
	mkdirSync(root, { recursive: true });
	const own = join(home, ".claude.json");
	writeFileSync(own, '{\n  "numStartups": 7\n}\n');
	return { home, root, own, path: join(root, ".mcp.json") };
}

const add = (
	path: string,
	root: string,
	more: { beforeWrite?: () => Promise<void>; places?: string[] } = {},
) =>
	writeClientEntry({
		path,
		format: "json",
		name: "shipfr",
		entry: { command: "shipfr", args: ["mcp", "start"] },
		replace: false,
		checkout: { root, places: more.places ?? [] },
		...(more.beforeWrite === undefined ? {} : { beforeWrite: more.beforeWrite }),
	});

describe("a project's .mcp.json that is a link", () => {
	it.each([
		{ how: "relative", target: (own: string, root: string) => relative(root, own) },
		{ how: "absolute", target: (own: string) => own },
		{ how: "to a file that isn't there", target: (own: string) => `${own}.new` },
	])("out of the checkout, $how: neither read, looked at nor written", async ({ target }) => {
		const { home, root, own, path } = machine();
		const text = target(own, root);
		symlinkSync(text, path);
		const before = snapshot(home);
		looksIn(own);
		const refused = {
			ok: false,
			error: {
				code: "io.failure",
				message: `${path} is neither read nor changed: .mcp.json is a symbolic link that leads out of the project, to ${JSON.stringify(text).replaceAll("\\\\", "\\")}, so ShipFR reads nothing through it.`,
				details: { path, link: ".mcp.json" },
			},
		};
		expect(await readClientConfig(path, "json", { root })).toMatchObject(refused);
		expect(await add(path, root)).toMatchObject(refused);
		expect(looksIn(own)).toStrictEqual([]);
		expect(snapshot(home)).toStrictEqual(before);
	});

	it("judges where a chain of links ends, and names the one that leads out", async () => {
		const { home, root, own, path } = machine();
		mkdirSync(join(root, "tools"));
		symlinkSync(join("tools", "mcp.json"), path);
		symlinkSync(relative(join(root, "tools"), own), join(root, "tools", "mcp.json"));
		const before = snapshot(home);
		expect(await add(path, root)).toMatchObject({
			ok: false,
			error: { code: "io.failure", details: { path, link: "tools/mcp.json" } },
		});
		expect(snapshot(home)).toStrictEqual(before);
	});

	it.each([false, true])(
		"inside the checkout (absolute: %s) is written through, and stays a link",
		async (absolute) => {
			const { root, path } = machine();
			const target = join(root, "tools", "mcp.json");
			mkdirSync(dirname(target));
			writeFileSync(target, "{}\n");
			symlinkSync(absolute ? target : relative(root, target), path);
			expect(await add(path, root)).toMatchObject({ ok: true, value: { change: "added" } });
			expect(lstatSync(path).isSymbolicLink()).toBe(true);
			expect(JSON.parse(readFileSync(target, "utf8"))).toHaveProperty("mcpServers.shipfr");
		},
	);

	it("works in a checkout reached through a link, spelled that way in the file's link too", async () => {
		const { home, root } = machine();
		symlinkSync(join(home, "dev"), join(home, "work"), "dir");
		const spelled = join(home, "work", "atlas");
		writeFileSync(join(root, "mcp.json"), "{}\n");
		symlinkSync(join(spelled, "mcp.json"), join(root, ".mcp.json"));
		for (const at of [spelled, root]) {
			const result = await add(join(at, ".mcp.json"), at, { places: [join(home, "work")] });
			expect(result, at).toMatchObject({ ok: true });
		}
		expect(JSON.parse(readFileSync(join(root, "mcp.json"), "utf8"))).toHaveProperty(
			"mcpServers.shipfr",
		);
	});

	it("put in the file's place between the read and the write changes nothing outside", async () => {
		const { root, own, path } = machine();
		writeFileSync(path, readFileSync(own));
		const before = readFileSync(own, "utf8");
		const result = await add(path, root, {
			beforeWrite: async () => {
				rmSync(path);
				symlinkSync(relative(root, own), path);
			},
		});
		expect(result).toMatchObject({ ok: false, error: { details: { link: ".mcp.json" } } });
		expect(readFileSync(own, "utf8")).toBe(before);
	});
});
