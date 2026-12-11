import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
	npmTarball,
	PACKAGE_NAME,
	REPOSITORY_URL,
	releaseTarball,
	stagedManifest,
} from "../scripts/npm-package.ts";
import type { Manifest } from "../scripts/third-party.ts";

// ADR 0036, the npm package: the staged manifest is @oneneural/shipfr, public, with the shipfr command; the workspace
// package stays shipfr; the Release's asset keeps its name.

const source = JSON.parse(
	readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as Manifest & { readonly private?: boolean; readonly dependencies?: object };

describe("the staged manifest", () => {
	const staged = stagedManifest(source);
	const manifest = staged.ok ? staged.manifest : {};

	it("is @oneneural/shipfr, public, with no private flag and the shipfr command", () => {
		expect(staged.ok).toBe(true);
		expect(manifest).toMatchObject({
			name: "@oneneural/shipfr",
			version: source.version,
			publishConfig: { access: "public" },
			bin: { shipfr: "./dist/bin.js" },
			type: "module",
		});
		expect(manifest).not.toHaveProperty("private");
	});

	it("keeps the source's engines, license and repository, and has no dependencies", () => {
		expect(manifest).toMatchObject({
			engines: source.engines,
			license: source.license,
			repository: { url: "git+https://github.com/oneneural/shipfr.git" },
		});
		expect(Object.keys(manifest).filter((key) => /dependencies$/i.test(key))).toEqual([]);
	});

	it("leaves the workspace package as it is: shipfr, private", () => {
		expect(source.name).toBe("shipfr");
		expect(source.private).toBe(true);
	});

	it("is refused unless repository.url is exactly the one trusted publishing checks", () => {
		const { repository: _, ...withoutRepository } = source;
		const refused = [
			stagedManifest(withoutRepository),
			...[
				"https://github.com/oneneural/shipfr.git",
				"git+https://github.com/oneneural/shipfr",
				"git+https://github.com/someone/shipfr.git",
			].map((url) => stagedManifest({ ...source, repository: { type: "git", url } })),
		];
		for (const staged of refused) {
			expect(staged).toMatchObject({ ok: false, reason: expect.stringContaining(REPOSITORY_URL) });
		}
	});
});

describe("the tarball's names", () => {
	it("renames npm's oneneural-shipfr-<version>.tgz to the Release's shipfr-<version>.tgz", () => {
		expect(PACKAGE_NAME).toBe("@oneneural/shipfr");
		expect(npmTarball("0.13.0-beta.1")).toBe("oneneural-shipfr-0.13.0-beta.1.tgz");
		expect(releaseTarball("0.13.0-beta.1")).toBe("shipfr-0.13.0-beta.1.tgz");
	});
});
