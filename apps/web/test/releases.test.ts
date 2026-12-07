import {
	type IssueSummary,
	type ReleaseSummary,
	type ShippedIn,
	SOFTWARE_WORKFLOW,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import {
	releaseChoices,
	releaseName,
	releaseRef,
	releaseSections,
	shipPreview,
	shippedInText,
} from "../src/releases.ts";

function release(
	n: number,
	status: ReleaseSummary["status"],
	more: Partial<ReleaseSummary> = {},
): ReleaseSummary {
	return {
		uid: `uid-${n}`,
		id: `release-${n}`,
		version: `0.${n}.0`,
		title: null,
		status,
		due: null,
		released_at: null,
		file: `.shipfr/releases/release-${n}.md`,
		state: "ok",
		valid: true,
		diagnostics: [],
		revision: `sha256:${n}`,
		updated_at: null,
		progress: { done: 0, total: 0, open: 0, canceled: 0, by_status: [] },
		shipped_count: 0,
		...more,
	};
}

function issue(n: number, status: string | null): IssueSummary {
	return {
		uid: `issue-${n}`,
		id: `ATL-${n}`,
		title: `Issue ${n}`,
		status,
	} as IssueSummary;
}

describe("releaseRef and releaseName", () => {
	it("names a release by its UID, else its ID, and shows its version, else its ID", () => {
		expect(releaseRef(release(1, "planned"))).toBe("uid-1");
		expect(releaseRef(release(1, "planned", { uid: null }))).toBe("release-1");
		expect(releaseRef(release(1, "planned", { uid: null, id: null }))).toBeNull();
		expect(releaseName(release(2, "planned"))).toBe("0.2.0");
		expect(releaseName(release(2, "planned", { version: null }))).toBe("release-2");
	});
});

describe("releaseChoices", () => {
	it("offers planned releases, and shows the others with why they take no issue", () => {
		const choices = releaseChoices([
			release(1, "released"),
			release(2, "planned"),
			release(3, "rolled_back"),
			release(4, "planned", { valid: false }),
			release(5, "planned", { uid: null }),
		]);
		expect(choices.map((c) => [c.id, c.version, c.unusable])).toStrictEqual([
			["release-1", "0.1.0", "Released"],
			["release-2", "0.2.0", null],
			["release-3", "0.3.0", "Rolled back"],
			["release-4", "0.4.0", "Has problems"],
		]);
	});
});

describe("releaseSections", () => {
	it("puts planned releases first in ID order, then released and rolled back, newest first", () => {
		const sections = releaseSections([
			release(1, "released", { released_at: "2026-12-01T10:00:00Z" }),
			release(2, "rolled_back", { released_at: "2026-12-02T10:00:00Z" }),
			release(3, "released", { released_at: "2026-12-05T10:00:00Z" }),
			release(4, "planned"),
			release(5, "planned"),
			release(6, null),
		]);
		expect(sections.map((s) => [s.key, s.releases.map((r) => r.id)])).toStrictEqual([
			["planned", ["release-4", "release-5", "release-6"]],
			["released", ["release-3", "release-1"]],
			["rolled_back", ["release-2"]],
		]);
	});

	it("leaves out a section with no release", () => {
		expect(releaseSections([release(1, "planned")]).map((s) => s.key)).toStrictEqual(["planned"]);
		expect(releaseSections([])).toStrictEqual([]);
	});
});

describe("shipPreview", () => {
	it("splits the planned issues as a ship would: open ones refuse it, canceled ones are left out", () => {
		const preview = shipPreview(
			[
				issue(1, "done"),
				issue(2, "in_progress"),
				issue(3, "canceled"),
				issue(4, "todo"),
				issue(5, "not_a_state"),
			],
			SOFTWARE_WORKFLOW.states,
		);
		expect(preview.shipping.map((i) => i.id)).toStrictEqual(["ATL-1"]);
		expect(preview.open.map((i) => i.id)).toStrictEqual(["ATL-2", "ATL-4", "ATL-5"]);
		expect(preview.canceled.map((i) => i.id)).toStrictEqual(["ATL-3"]);
	});
});

describe("shippedInText", () => {
	const shipped = (status: ShippedIn["status"]): ShippedIn => ({
		uid: "uid-1",
		id: "release-1",
		version: "0.12.0",
		status,
		released_at: "2026-12-19T16:20:00Z",
	});

	it("says where an issue shipped, and that it was reopened when it is open again", () => {
		expect(shippedInText(shipped("released"), "done")).toBe("Shipped in 0.12.0");
		expect(shippedInText(shipped("released"), "started")).toBe("Shipped in 0.12.0, reopened");
		expect(shippedInText(shipped("released"), "canceled")).toBe("Shipped in 0.12.0");
	});

	it("says when that release was rolled back", () => {
		expect(shippedInText(shipped("rolled_back"), "done")).toBe("Shipped in 0.12.0, rolled back");
		expect(shippedInText(shipped("rolled_back"), "unstarted")).toBe(
			"Shipped in 0.12.0, rolled back, reopened",
		);
	});

	it("names the release by its ID when its version can't be read", () => {
		expect(shippedInText({ ...shipped("released"), version: null }, "done")).toBe(
			"Shipped in release-1",
		);
	});
});
