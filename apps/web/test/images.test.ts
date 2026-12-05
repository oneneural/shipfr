import { IMAGE_ROUTE } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { IMAGE_CHIP_TEXT, imageAddressOf, imageUrl } from "../src/images.ts";

// SHIP-305.3: which image addresses the app asks the service for, and how a refusal reads.

describe("imageAddressOf", () => {
	it("asks for a relative address, as written", () => {
		for (const src of ["img/flow.png", "./img/flow.png", "../img/a b.png", "img/my%20flow.png"]) {
			expect(imageAddressOf(src), src).toStrictEqual({ kind: "local", src });
		}
	});

	it("never asks for a remote, embedded or other address, nor an empty one", () => {
		expect(imageAddressOf("https://example.com/a.png")).toStrictEqual({
			kind: "chip",
			reason: "remote",
		});
		expect(imageAddressOf(" HTTP://example.com/a.png")).toStrictEqual({
			kind: "chip",
			reason: "remote",
		});
		expect(imageAddressOf("//example.com/a.png")).toStrictEqual({ kind: "chip", reason: "remote" });
		expect(imageAddressOf("data:image/png;base64,AAAA")).toStrictEqual({
			kind: "chip",
			reason: "embedded",
		});
		expect(imageAddressOf("javascript:alert(1)")).toStrictEqual({ kind: "chip", reason: "scheme" });
		expect(imageAddressOf("file:///etc/passwd")).toStrictEqual({ kind: "chip", reason: "scheme" });
		expect(imageAddressOf("")).toStrictEqual({ kind: "chip", reason: "empty" });
		expect(imageAddressOf(undefined)).toStrictEqual({ kind: "chip", reason: "empty" });
	});
});

describe("imageUrl", () => {
	it("names the project, the address and the document, each encoded once", () => {
		expect(imageUrl({ projectUid: "u-1", document: "docs/a b.md" }, "img/my%20flow.png?x#y")).toBe(
			`${IMAGE_ROUTE}?project=u-1&src=img%2Fmy%2520flow.png%3Fx%23y&document=docs%2Fa+b.md`,
		);
		const url = new URL(imageUrl({ projectUid: "u-1" }, "../a&b=c.png"), "http://127.0.0.1");
		expect([...url.searchParams]).toStrictEqual([
			["project", "u-1"],
			["src", "../a&b=c.png"],
		]);
	});
});

describe("IMAGE_CHIP_TEXT", () => {
	it("says why for every refusal", () => {
		expect(IMAGE_CHIP_TEXT.missing).toBe("Not found");
		expect(IMAGE_CHIP_TEXT.outside_mount).toBe("Outside this doc's mounted folder");
		expect(IMAGE_CHIP_TEXT.lfs_pointer).toContain("git lfs pull");
		expect(IMAGE_CHIP_TEXT.remote).toBe("Remote images aren't loaded");
		for (const text of Object.values(IMAGE_CHIP_TEXT)) expect(text).not.toBe("");
	});
});
