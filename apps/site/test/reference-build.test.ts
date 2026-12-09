import { execFileSync } from "node:child_process";
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const root = fileURLToPath(new URL("../../../", import.meta.url));

test("the site build step regenerates the reference after an edit to CLI help", () => {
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
		const cli = join(fixture, "packages/cli/src/commands/release.ts");
		const built = join(fixture, "apps/site/src/content/docs/docs/reference/cli.md");
		const original = "record what each one shipped";
		const changed = "describe what each release shipped";
		const build = (): string => {
			execFileSync("pnpm", ["--filter", "@shipfr/site", "sync:reference"], {
				cwd: fixture,
				stdio: "pipe",
			});
			return readFileSync(built, "utf8");
		};

		expect(build()).toContain(original);
		writeFileSync(cli, readFileSync(cli, "utf8").replace(original, changed));
		const rebuilt = build();
		expect(rebuilt).toContain(changed);
		expect(rebuilt).not.toContain(original);
	} finally {
		rmSync(fixture, { recursive: true, force: true });
	}
});
