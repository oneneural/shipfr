import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { checkReleaseTag } from "../scripts/release-tag.ts";

const script = fileURLToPath(new URL("../scripts/release-tag.ts", import.meta.url));
const { version } = JSON.parse(
	readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as { version: string };

describe("checkReleaseTag", () => {
	it("accepts exactly v<version>", () => {
		expect(checkReleaseTag("v0.1.0-pre.1", "0.1.0-pre.1")).toEqual({ ok: true });
		expect(checkReleaseTag("v1.2.3", "1.2.3")).toEqual({ ok: true });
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

describe("the release-tag script", () => {
	const run = (tag: string) =>
		spawnSync(process.execPath, [script, tag], {
			encoding: "utf8",
			env: { PATH: process.env.PATH },
		});

	it("exits 0 for the package's own version", () => {
		expect(run(`v${version}`)).toMatchObject({
			status: 0,
			stdout: `v${version} matches shipfr ${version}\n`,
		});
	});

	it("accepts v0.11.0-pre.7 for this release and refuses the last one's tag", () => {
		expect(run("v0.11.0-pre.7")).toMatchObject({ status: 0 });
		expect(run("v0.11.0-pre.6")).toMatchObject({ status: 1 });
	});

	it("exits 1 for any other tag, naming the expected one", () => {
		const result = run("v9.9.9");
		expect(result.status).toBe(1);
		expect(result.stderr).toContain(`expected v${version}`);
	});
});
