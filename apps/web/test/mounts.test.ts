import { describe, expect, it } from "vitest";
import { mountInput, mountPathProblem, shortRevision } from "../src/mounts.ts";

describe("mounting docs from a page (ADR 0034)", () => {
	it("asks for a path inside the project, relative to its folder", () => {
		expect(mountPathProblem("")).toContain("Give a folder");
		expect(mountPathProblem("/home/dana/atlas/docs")).toContain("relative");
		expect(mountPathProblem("~/docs")).toContain("relative");
		expect(mountPathProblem("C:\\docs")).toContain("relative");
		expect(mountPathProblem("docs\\guide")).toBe("Use / between folders.");
		expect(mountPathProblem("../other")).toContain("inside");
		expect(mountPathProblem(" docs ")).toBeNull();
		expect(mountPathProblem(".")).toBeNull();
		expect(mountPathProblem("README.md")).toBeNull();
	});

	it("sends the path and the key only when typed, at the revision read, with its idempotency key", () => {
		expect(
			mountInput("u-1", { path: " docs ", key: " ", revision: "sha256:abc", idempotency: "web-1" }),
		).toStrictEqual({
			scope: { cwd: "/", project: "u-1" },
			path: "docs",
			expected_revision: "sha256:abc",
			idempotency_key: "web-1",
		});
		expect(
			mountInput("u-1", {
				path: "notes",
				key: "guide",
				revision: "sha256:abc",
				idempotency: "web-2",
			}).key,
		).toBe("guide");
	});

	it("shows a revision by its first 12 hex digits", () => {
		expect(shortRevision("sha256:0123456789abcdef")).toBe("0123456789ab");
	});
});
