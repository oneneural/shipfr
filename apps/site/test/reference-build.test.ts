import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { removeFolder } from "../../../test/temp.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const site = JSON.parse(readFileSync(join(root, "apps/site/package.json"), "utf8")) as {
	scripts: Record<string, string>;
};
const cli = JSON.parse(readFileSync(join(root, "packages/cli/package.json"), "utf8")) as {
	scripts: Record<string, string>;
};

// The next build regenerates the reference only if build (and dev) generate it before Astro runs.
test("the site's build and dev scripts generate the reference first", () => {
	expect(site.scripts.build).toMatch(/^pnpm sync:reference && /);
	expect(site.scripts.dev).toMatch(/^pnpm sync:reference && /);
	// The test below runs these two steps itself.
	expect(site.scripts["sync:reference"]).toBe(
		"pnpm --filter @shipfr/cli... build && node scripts/sync-reference.ts",
	);
	expect(cli.scripts.build).toBe("tsc -b tsconfig.build.json");
});

test("the site build step regenerates the reference after an edit to CLI help", async () => {
	const fixture = mkdtempSync(join(tmpdir(), "shipfr-reference-"));
	try {
		for (const path of [
			"package.json",
			"pnpm-workspace.yaml",
			"tsconfig.base.json",
			"tsconfig.build.json",
			"CHANGELOG.md",
			"apps/site",
			"packages/cli",
			"packages/contracts",
			"packages/mcp/docs/tools.md",
			"packages/service/docs/http-api.md",
		]) {
			cpSync(join(root, path), join(fixture, path), {
				recursive: true,
				verbatimSymlinks: true,
				filter: (source) =>
					![".astro", "dist", "generated", ".wrangler"].includes(basename(source)),
			});
		}
		// The fixture's package links still point to its own workspace packages. Share the installed third-party
		// modules so the generation step needs no network and leaves the checkout untouched.
		mkdirSync(join(fixture, "node_modules"));
		for (const path of ["node_modules/.bin", "node_modules/.pnpm", "node_modules/@types"]) {
			symlinkSync(join(root, path), join(fixture, path), "junction");
		}
		const help = join(fixture, "packages/cli/src/commands/release.ts");
		const built = join(fixture, "apps/site/src/content/docs/docs/reference/cli.md");
		const original = "record what each one shipped";
		const changed = "describe what each release shipped";
		// sync:reference, step by step, through Node itself: pnpm's launcher can't be spawned directly on macOS.
		const typescript = createRequire(join(root, "package.json")).resolve("typescript/package.json");
		const tsc = join(
			dirname(typescript),
			(JSON.parse(readFileSync(typescript, "utf8")) as { bin: { tsc: string } }).bin.tsc,
		);
		const build = (): string => {
			execFileSync(process.execPath, [tsc, "-b", "tsconfig.build.json"], {
				cwd: join(fixture, "packages/cli"),
				stdio: "pipe",
			});
			execFileSync(process.execPath, ["scripts/sync-reference.ts"], {
				cwd: join(fixture, "apps/site"),
				stdio: "pipe",
			});
			return readFileSync(built, "utf8");
		};

		expect(build()).toContain(original);
		writeFileSync(help, readFileSync(help, "utf8").replace(original, changed));
		const rebuilt = build();
		expect(rebuilt).toContain(changed);
		expect(rebuilt).not.toContain(original);
	} finally {
		await removeFolder(fixture);
	}
});
