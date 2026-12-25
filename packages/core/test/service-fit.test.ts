import { describe, expect, it } from "vitest";
import { compareReleases, serviceFit, sharedApiVersion } from "../src/index.ts";

// ADR 0004 and ADR 0035 (SHIP-421): a client and a service agree by API version, not by exact release.

const at = (version: string, api_version: string | null) => ({ version, api_version });
const mine = at("0.13.0-beta.5", "1.2");

describe("how a running service fits this ShipFR", () => {
	it.each([
		["the same build", at("0.13.0-beta.5", "1.2"), "same"],
		["a newer release", at("0.13.0-beta.6", "1.2"), "newer"],
		["a newer release and API", at("0.14.0", "1.9"), "newer"],
		["a newer build of the same release", at("0.13.0-beta.5", "1.3"), "newer"],
		["an older release of the same API", at("0.13.0-beta.4", "1.2"), "older"],
		["an older release and API", at("0.12.0-pre.2", "1.0"), "older"],
		["an older build of the same release", at("0.13.0-beta.5", "1.1"), "older"],
		["another API major", at("0.20.0", "2.0"), "incompatible"],
		["a service from before API versions", at("0.12.0-pre.1", null), "incompatible"],
		["an API version that isn't one", at("0.13.0-beta.6", "1"), "incompatible"],
		["a release that isn't semver, of an older API", at("dev", "1.1"), "older"],
		["a release that isn't semver, of the same API", at("dev", "1.2"), "newer"],
	] as const)("%s", (_name, running, fit) => {
		expect(serviceFit(mine, running)).toBe(fit);
	});

	it("is never older both ways round, so restarts between two versions end", () => {
		const all = ["0.12.0-pre.2", "0.13.0-beta.4", "0.13.0-beta.10", "0.13.0", "dev"].flatMap((v) =>
			["1.0", "1.2", "1.10"].map((api) => at(v, api)),
		);
		for (const a of all) {
			for (const b of all) {
				expect([serviceFit(a, b), serviceFit(b, a)]).not.toStrictEqual(["older", "older"]);
			}
		}
	});
});

describe("versions", () => {
	it("shares the lower API minor, compared as numbers", () => {
		expect(sharedApiVersion("1.2", "1.1")).toBe("1.1");
		expect(sharedApiVersion("1.2", "1.10")).toBe("1.2");
		expect(sharedApiVersion("1.10", "1.9")).toBe("1.9");
	});

	it("orders releases as semver does", () => {
		const ordered = ["0.12.0-pre.2", "0.13.0-beta", "0.13.0-beta.2", "0.13.0-beta.10", "0.13.0"];
		for (const [i, a] of ordered.entries()) {
			for (const [j, b] of ordered.entries()) {
				expect(Math.sign(compareReleases(a, b) ?? Number.NaN)).toBe(Math.sign(i - j));
			}
		}
		expect(compareReleases("dev", "0.13.0")).toBeNull();
	});
});
