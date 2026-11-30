import type { ShipfrError } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import {
	ApiError,
	accessOf,
	findProject,
	issueCountLabel,
	projectName,
	projectRef,
	unwrap,
} from "../src/state.ts";

const refused = (reason: string): ShipfrError =>
	({ code: "service.refused", message: "refused", details: { reason } }) as ShipfrError;

describe("accessOf", () => {
	it("reads a refused request for want of a session as signed out", () => {
		expect(accessOf(new ApiError(refused("token")))).toBe("signed-out");
	});

	it("keeps other refusals and failures where they happened", () => {
		expect(accessOf(new ApiError(refused("origin")))).toBe("error");
		expect(accessOf(new ApiError(refused("host")))).toBe("error");
		expect(accessOf(new Error("boom"))).toBe("error");
	});

	it("reads an unavailable service as unreachable", () => {
		const down = { code: "service.unavailable", message: "down" } as ShipfrError;
		expect(accessOf(new ApiError(down))).toBe("unreachable");
	});
});

describe("unwrap", () => {
	it("returns the value of an ok outcome and throws the typed error of a failed one", async () => {
		await expect(
			unwrap(Promise.resolve({ ok: true as const, value: 3, warnings: [] })),
		).resolves.toBe(3);
		const failed = unwrap(Promise.resolve({ ok: false as const, error: refused("token") }));
		await expect(failed).rejects.toBeInstanceOf(ApiError);
	});
});

describe("projects", () => {
	const atlas = {
		uid: "019b3fa1-2ce8-7000-8000-000000000001",
		key: "ATL",
		name: "Atlas",
		path: "/dev/atlas",
	};
	const loose = {
		uid: "01a22a5e-dd78-71c4-bfc7-b7170aceeb47",
		key: null,
		name: null,
		path: "/dev/notes/",
	};

	it("goes by key, else by uid", () => {
		expect(projectRef(atlas)).toBe("ATL");
		expect(projectRef(loose)).toBe(loose.uid);
	});

	it("finds a project by key in any case, or by uid", () => {
		expect(findProject([atlas, loose], "atl")).toBe(atlas);
		expect(findProject([atlas, loose], loose.uid)).toBe(loose);
		expect(findProject([atlas, loose], "NOPE")).toBeUndefined();
	});

	it("names a project without a readable name after its folder", () => {
		expect(projectName(atlas)).toBe("Atlas");
		expect(projectName(loose)).toBe("notes");
		expect(projectName({ name: " ", path: "C:\\work\\studio" })).toBe("studio");
	});

	it("counts issues in words", () => {
		expect(issueCountLabel(0)).toBe("0 issues");
		expect(issueCountLabel(1)).toBe("1 issue");
		expect(issueCountLabel(null)).toBe("Issues can't be read");
	});
});
