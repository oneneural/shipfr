import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { checkReleaseTag, compareVersions, releaseKind } from "../scripts/release-tag.ts";

const script = fileURLToPath(new URL("../scripts/release-tag.ts", import.meta.url));
const { version } = JSON.parse(
	readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as { version: string };

describe("checkReleaseTag", () => {
	it("accepts exactly v<version>", () => {
		expect(checkReleaseTag("v0.1.0-pre.1", "0.1.0-pre.1")).toEqual({ ok: true });
		expect(checkReleaseTag("v1.2.3", "1.2.3")).toEqual({ ok: true });
	});

	it("accepts the beta's form, 0.<minor>.0-beta.<n> (ADR 0036)", () => {
		expect(checkReleaseTag("v0.13.0-beta.1", "0.13.0-beta.1")).toEqual({ ok: true });
		expect(checkReleaseTag("v0.13.0-beta.12", "0.13.0-beta.12")).toEqual({ ok: true });
		expect(checkReleaseTag("v0.13.0-beta.1", "0.13.0-beta.2")).toMatchObject({ ok: false });
	});

	it.each([
		["another version", "v0.1.0-pre.2"],
		["no v", "0.1.0-pre.1"],
		["an extra suffix", "v0.1.0-pre.1-rc"],
		["a capital V", "V0.1.0-pre.1"],
		["an empty tag", ""],
	])("refuses %s", (_, tag) => {
		const check = checkReleaseTag(tag, "0.1.0-pre.1");
		expect(check.ok).toBe(false);
		expect(check).toMatchObject({ reason: expect.stringContaining("expected v0.1.0-pre.1") });
	});

	it.each(["0.1", "01.0.0", "0.1.0-", "latest"])("refuses the version %s", (bad) => {
		expect(checkReleaseTag(`v${bad}`, bad)).toMatchObject({
			ok: false,
			reason: expect.stringContaining("is not semver"),
		});
	});
});

describe("releaseKind", () => {
	it("makes a -pre.<n> version, or any form but the beta's, a GitHub pre-release", () => {
		expect(releaseKind("0.12.0-pre.2")).toBe("prerelease");
		expect(releaseKind("0.1.0-pre.1")).toBe("prerelease");
		expect(releaseKind("0.13.0-rc.1")).toBe("prerelease");
		expect(releaseKind("0.13.0-beta")).toBe("prerelease");
		expect(releaseKind("latest")).toBe("prerelease");
	});

	it("marks the beta's -beta.<n> and a version without a pre-release part latest", () => {
		expect(releaseKind("0.13.0-beta.1")).toBe("latest");
		expect(releaseKind("1.0.0")).toBe("latest");
	});
});

describe("compareVersions", () => {
	it("orders versions by semver's precedence, both ways round", () => {
		// The pre-release chain is semver.org's own example.
		const ordered = [
			"0.0.2",
			"0.12.0-pre.2",
			"0.13.0-beta.2",
			"0.13.0-beta.10",
			"0.13.0",
			"0.14.0-beta.1",
			"1.0.0-alpha",
			"1.0.0-alpha.1",
			"1.0.0-alpha.beta",
			"1.0.0-beta",
			"1.0.0-beta.2",
			"1.0.0-beta.11",
			"1.0.0-rc.1",
			"1.0.0",
		];
		for (const [i, a] of ordered.entries())
			for (const [j, b] of ordered.entries())
				expect(Math.sign(compareVersions(a, b)), `${a} and ${b}`).toBe(Math.sign(i - j));
	});

	it("ignores build metadata and throws on a version that isn't semver", () => {
		expect(compareVersions("1.0.0+a", "1.0.0+b")).toBe(0);
		expect(() => compareVersions("1.0.0", "latest")).toThrow('"latest" is not semver');
	});
});

describe("the release-tag script", () => {
	const run = (tag: string, env: Record<string, string> = {}) =>
		spawnSync(process.execPath, [script, tag], {
			encoding: "utf8",
			env: childEnv({ PATH: process.env.PATH, ...env }),
		});

	it("exits 0 for the package's own version", () => {
		expect(run(`v${version}`)).toMatchObject({
			status: 0,
			stdout: `v${version} matches shipfr ${version}\n`,
		});
	});

	it("accepts v0.13.0-beta.10 for this release and refuses the last one's tag", () => {
		expect(run("v0.13.0-beta.10")).toMatchObject({ status: 0 });
		expect(run("v0.13.0-beta.9")).toMatchObject({ status: 1 });
	});

	it("exits 1 for any other tag, naming the expected one", () => {
		const result = run("v9.9.9");
		expect(result.status).toBe(1);
		expect(result.stderr).toContain(`expected v${version}`);
	});

	it("writes the release's kind to GITHUB_OUTPUT, for the Release workflow", () => {
		const folder = mkdtempSync(join(tmpdir(), "release-tag-"));
		try {
			const output = join(folder, "output");
			writeFileSync(output, "earlier=1\n");
			expect(run(`v${version}`, { GITHUB_OUTPUT: output })).toMatchObject({ status: 0 });
			expect(readFileSync(output, "utf8")).toBe(`earlier=1\nkind=${releaseKind(version)}\n`);
			expect(run("v9.9.9", { GITHUB_OUTPUT: output })).toMatchObject({ status: 1 });
			expect(readFileSync(output, "utf8")).toBe(`earlier=1\nkind=${releaseKind(version)}\n`);
		} finally {
			rmSync(folder, { recursive: true, force: true });
		}
	});
});
