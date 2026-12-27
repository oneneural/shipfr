import type { ShipfrError } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import {
	ApiError,
	accessOf,
	findProject,
	isArchived,
	isHiddenPath,
	issueCountLabel,
	locationText,
	offeredProjects,
	PATH_HIDDEN,
	projectName,
	projectRef,
	retries,
	STATE_LABEL,
	unwrap,
} from "../src/state.ts";

const refused = (reason: string): ShipfrError =>
	({ code: "service.refused", message: "refused", details: { reason } }) as ShipfrError;

describe("accessOf", () => {
	it("reads a refused address, origin or network as refused: there is no sign-in to fix (ADR 0023)", () => {
		expect(accessOf(new ApiError(refused("host")))).toBe("refused");
		expect(accessOf(new ApiError(refused("origin")))).toBe("refused");
		expect(accessOf(new ApiError(refused("peer")))).toBe("refused");
	});

	it("tells a service that couldn't check who calls from one that turned the page away (SHIP-564)", () => {
		expect(accessOf(new ApiError(refused("owner_unchecked")))).toBe("unchecked");
		expect(accessOf(new ApiError(refused("owner")))).toBe("refused");
	});

	it("keeps a route that needs the token, and other failures, where they happened", () => {
		expect(accessOf(new ApiError(refused("token")))).toBe("error");
		expect(accessOf(new Error("boom"))).toBe("error");
	});

	it("keeps a step only this machine's pages take where it was tried: a LAN page keeps the board (ADR 0034)", () => {
		expect(accessOf(new ApiError(refused("local_only")))).toBe("error");
	});

	it("reads an unavailable service as unreachable", () => {
		const down = { code: "service.unavailable", message: "down" } as ShipfrError;
		expect(accessOf(new ApiError(down))).toBe("unreachable");
	});
});

describe("retries", () => {
	const unavailable = {
		code: "project.unavailable",
		message: "Atlas is unavailable.",
	} as ShipfrError;

	it("never tries an unavailable project's read again: its panel shows on the first answer (SHIP-301)", () => {
		expect(retries(0, new ApiError(unavailable))).toBe(false);
	});

	it("tries another failure twice, but not a refused page or a stopped service", () => {
		const locked = new ApiError({ code: "store.locked", message: "busy" } as ShipfrError);
		expect(retries(0, locked)).toBe(true);
		expect(retries(1, new Error("boom"))).toBe(true);
		expect(retries(2, locked)).toBe(false);
		expect(retries(0, new ApiError(refused("origin")))).toBe(false);
		// The person tries that one again: the page doesn't by itself.
		expect(retries(0, new ApiError(refused("owner_unchecked")))).toBe(false);
		expect(
			retries(0, new ApiError({ code: "service.unavailable", message: "down" } as ShipfrError)),
		).toBe(false);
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

	it("names a project by key or UID, and its place in words, to a page off loopback (ADR 0034)", () => {
		expect(isHiddenPath("")).toBe(true);
		expect(isHiddenPath("/home/dana/dev/atlas")).toBe(false);
		expect(projectName({ name: null, path: "", key: "ATL", uid: "u1" })).toBe("ATL");
		expect(projectName({ name: null, path: "", key: null, uid: "u1" })).toBe("u1");
		expect(projectName({ name: "Atlas", path: "" })).toBe("Atlas");
		expect(locationText({ path: "", location: "folder" })).toBe(`Own folder: ${PATH_HIDDEN}`);
		expect(locationText({ path: "/home/dana/dev/atlas", location: "home" })).toBe(
			"In the home: /home/dana/dev/atlas",
		);
	});

	it("counts issues in words", () => {
		expect(issueCountLabel(0)).toBe("0 issues");
		expect(issueCountLabel(1)).toBe("1 issue");
		expect(issueCountLabel(null)).toBe("Issues can't be read");
	});
});

describe("archived and unavailable projects (SHIP-300.7)", () => {
	type Row = { uid: string; archived_at: string | null };
	const p = (uid: string, archived_at: string | null | undefined): Row =>
		// A service older than archiving sends no archived_at.
		(archived_at === undefined ? { uid } : { uid, archived_at }) as Row;

	it("reads archived_at, and a service older than archiving as not archived", () => {
		expect(isArchived({ archived_at: "2026-12-05T08:00:00Z" })).toBe(true);
		expect(isArchived({ archived_at: null })).toBe(false);
		expect(isArchived({} as { archived_at: null })).toBe(false);
	});

	it("offers every project but the archived ones, keeping an archived one while it is in view", () => {
		const projects = [p("a", null), p("b", "2026-12-05T08:00:00Z"), p("c", undefined)];
		expect(offeredProjects(projects, undefined).map((x) => x.uid)).toStrictEqual(["a", "c"]);
		expect(offeredProjects(projects, { uid: "b" }).map((x) => x.uid)).toStrictEqual([
			"a",
			"b",
			"c",
		]);
	});

	it("labels a missing project Unavailable", () => {
		expect(STATE_LABEL.missing).toBe("Unavailable");
	});
});
