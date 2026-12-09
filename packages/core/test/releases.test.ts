import type { Outcome, ShipfrApi, ShipfrError } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { createShipfr, PortFailure } from "../src/index.ts";
import { parseReleaseRef } from "../src/releases.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
	NEW_UID,
} from "./memory-ports.ts";

// ADR 0031 (calls 5 and 6): release files in `.shipfr/releases/`, `release_uid` on issues, and a ship that freezes
// what shipped, when and from where in one write of the release file.

const ROOT = "/dev/atlas";
const CODE = "/dev/code/atlas";
const CODE_GIT = `${CODE}/.git`;
const scope = { cwd: ROOT };

/** 0.12.0's revision as shown now: a whole body, or regenerated notes, replace only the text read (ADR 0035). */
async function readAt(api: ShipfrApi): Promise<string> {
	return value(await api.showRelease({ scope, ref: "0.12.0" })).release.revision as string;
}
const decoder = new TextDecoder();
const R1_UID = "019b3fa1-2ce8-7000-8000-0000000000f1";
const R2_UID = "019b3fa1-2ce8-7000-8000-0000000000f2";
const R3_UID = "019b3fa1-2ce8-7000-8000-0000000000f3";
const KEY = "0b5c2f4e-7a1d-4c3b-9e8f-112233445566";
const HEAD = "4f2c9e1d0a7b3e5f60c1d2e3f4a5b6c7d8e9f001";
const GIVEN = "9f2c4e1d0a7b3c5e8f6a1b2c3d4e5f6a7b8c9d0e";

/** A release file as a person writes it. */
function releaseText(
	id: string,
	releaseUid: string,
	version: string,
	changes: Record<string, string | null> = {},
	body = "",
): string {
	const keys: Record<string, string | null> = {
		schema_version: "1",
		uid: `"${releaseUid}"`,
		id: `"${id}"`,
		project_uid: `"${ATLAS_UID}"`,
		version: `"${version}"`,
		status: "planned",
		created_at: '"2026-12-01T10:00:00Z"',
		...changes,
	};
	const lines = Object.entries(keys)
		.filter(([, value]) => value !== null)
		.map(([key, value]) => `${key}: ${value}`);
	return `---\n${lines.join("\n")}\n---\n${body}`;
}

/** Atlas with the issues and release files given; bound to a checkout when `bound`. */
function atlas(
	issues: Record<string, string> = {},
	releases: Record<string, string> = {},
	bound = false,
) {
	const content = new MemoryContent().descriptor(
		ROOT,
		descriptorText(
			ATLAS_UID,
			"ATL",
			"Atlas",
			bound ? ["repositories:", "  - key: app", "    remote: github.com/example/atlas"] : [],
		),
	);
	for (const [name, text] of Object.entries(issues)) content.issue(ROOT, name, text);
	for (const [name, text] of Object.entries(releases)) content.release(ROOT, name, text);
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({
			uid: ATLAS_UID,
			path: ROOT,
			added_at: "2026-11-01T09:00:00Z",
			...(bound ? { bindings: [{ key: "app", common_dir: CODE_GIT, path: CODE }] } : {}),
		}),
	);
	if (bound) ports.git.add(CODE, CODE_GIT);
	const api = createShipfr(ports);
	const issue = (name: string): string => decoder.decode(content.issueBytes(ROOT, name));
	return { api, content, ports, issue };
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function warned<T>(outcome: Outcome<T>): string[] {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.warnings.map((w) => w.code);
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected an error, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

/** Issue `ATL-<n>` in a status, planned for a release when one is given. */
function filed(n: number, status: string, release?: string): string {
	return issueText(n, {
		status,
		...(release === undefined ? {} : { release_uid: `"${release}"` }),
	});
}

/** 0.12.0 (release-1) with ATL-1 and ATL-2 done, ATL-3 canceled; 0.13.0 (release-2) planned, empty; ATL-4 in none. */
function shippable(bound = false) {
	return atlas(
		{
			"ATL-1-one.md": filed(1, "done", R1_UID),
			"ATL-2-two.md": filed(2, "done", R1_UID),
			"ATL-3-three.md": filed(3, "canceled", R1_UID),
			"ATL-4-four.md": filed(4, "todo"),
		},
		{
			"release-1-0-12-0.md": releaseText("release-1", R1_UID, "0.12.0", { due: '"2026-12-20"' }),
			"release-2-0-13-0.md": releaseText("release-2", R2_UID, "0.13.0"),
		},
		bound,
	);
}

const ISSUE_NAMES = ["ATL-1-one.md", "ATL-2-two.md", "ATL-3-three.md", "ATL-4-four.md"];

describe("release references", () => {
	it("reads an ID in any case or a UID, and anything else as a version", () => {
		expect(value(parseReleaseRef("RELEASE-04"))).toMatchObject({ kind: "id", id: "release-4" });
		expect(value(parseReleaseRef(R1_UID.toUpperCase()))).toMatchObject({
			kind: "uid",
			uid: R1_UID,
		});
		expect(value(parseReleaseRef("0.12.0"))).toMatchObject({ kind: "version", version: "0.12.0" });
		expect(error(parseReleaseRef(" ")).code).toBe("invalid_input");
	});
});

describe("release create", () => {
	it("writes ADR 0031's planned example, named from the ID and the version", async () => {
		const { api, content } = atlas();
		const created = value(await api.createRelease({ scope, version: "0.12.0", due: "2026-12-20" }));
		expect(created.release).toMatchObject({
			uid: NEW_UID,
			id: "release-1",
			version: "0.12.0",
			title: null,
			status: "planned",
			due: "2026-12-20",
			released_at: null,
			file: ".shipfr/releases/release-1-0-12-0.md",
			valid: true,
			shipped_count: 0,
			source: null,
			shipped: [],
		});
		expect(content.releaseText(ROOT, "release-1-0-12-0.md")).toBe(
			[
				"---",
				"schema_version: 1",
				`uid: "${NEW_UID}"`,
				'id: "release-1"',
				`project_uid: "${ATLAS_UID}"`,
				'version: "0.12.0"',
				"status: planned",
				'created_at: "2026-11-29T12:34:56Z"',
				'due: "2026-12-20"',
				"---",
				"",
			].join("\n"),
		);
	});

	it("refuses a version another release has, or one that reads as an ID, and repeats a keyed call", async () => {
		const { api, content } = shippable();
		expect(error(await api.createRelease({ scope, version: "0.12.0" })).code).toBe(
			"release.version_taken",
		);
		expect(error(await api.createRelease({ scope, version: "release-9" })).code).toBe(
			"invalid_input",
		);
		expect(error(await api.createRelease({ scope, version: "1.0", url: "not a url" })).code).toBe(
			"invalid_input",
		);
		expect(content.releaseWrites).toStrictEqual([]);
		const first = value(await api.createRelease({ scope, version: "1.0.0", idempotency_key: KEY }));
		expect(first.release).toMatchObject({
			id: "release-3",
			file: ".shipfr/releases/release-3-1-0-0.md",
		});
		expect(
			value(await api.createRelease({ scope, version: "1.0.0", idempotency_key: KEY })),
		).toStrictEqual(first);
		expect(content.releaseWrites).toHaveLength(1);
	});
});

describe("release list and show", () => {
	it("lists nothing, and makes no folder, in a project without releases", async () => {
		const { api, content } = atlas({ "ATL-1-one.md": filed(1, "todo") });
		expect(value(await api.listReleases({ scope }))).toMatchObject({ releases: [], total: 0 });
		expect(content.releases.get(ROOT)).toBeUndefined();
	});

	it("shows a release by version with its planned issues and progress", async () => {
		const { api } = shippable();
		const shown = value(await api.showRelease({ scope, ref: "0.12.0" }));
		expect(shown.release).toMatchObject({
			id: "release-1",
			progress: { done: 2, total: 2, canceled: 1 },
		});
		expect(shown.issues.map((i) => i.id)).toStrictEqual(["ATL-1", "ATL-2", "ATL-3"]);
		expect(shown.shipped).toStrictEqual([]);
	});

	it("warns of two releases with one version, which then names neither", async () => {
		const { api } = atlas(
			{},
			{
				"release-1-1-0.md": releaseText("release-1", R1_UID, "1.0"),
				"release-2-1-0.md": releaseText("release-2", R2_UID, "1.0"),
			},
		);
		const listed = value(await api.listReleases({ scope }));
		expect(listed.releases.map((r) => r.diagnostics.map((d) => d.code))).toStrictEqual([
			["release.duplicate_version"],
			["release.duplicate_version"],
		]);
		expect(error(await api.showRelease({ scope, ref: "1.0" })).code).toBe("identity.ambiguous_id");
		expect(value(await api.showRelease({ scope, ref: "release-2" })).release.uid).toBe(R2_UID);
	});
});

describe("release ship (AC-1, AC-2, AC-5)", () => {
	it("freezes status, released_at, source and shipped in one write, and writes no issue file", async () => {
		const { api, content, issue, ports } = shippable(true);
		const before = ISSUE_NAMES.map(issue);
		const shipped = value(await api.editRelease({ scope, ref: "0.12.0", status: "released" }));
		expect(shipped.ship).toStrictEqual({
			shipped: [
				{ uid: expect.any(String), id: "ATL-1", title: "Issue 1", status: "done" },
				{ uid: expect.any(String), id: "ATL-2", title: "Issue 2", status: "done" },
			],
			canceled: [{ uid: expect.any(String), id: "ATL-3", title: "Issue 3", status: "canceled" }],
			open: [],
			source_from: "checkout",
		});
		expect(shipped.changes.map((c) => c.field)).toStrictEqual([
			"status",
			"released_at",
			"source",
			"shipped",
			"body",
		]);
		expect(content.releaseWrites).toStrictEqual([
			{ name: "release-1-0-12-0.md", kind: "edit", locked: true },
		]);
		const [one, two] = shipped.ship?.shipped ?? [];
		expect(content.releaseText(ROOT, "release-1-0-12-0.md")).toBe(
			[
				"---",
				"schema_version: 1",
				`uid: "${R1_UID}"`,
				'id: "release-1"',
				`project_uid: "${ATLAS_UID}"`,
				'version: "0.12.0"',
				"status: released",
				'created_at: "2026-12-01T10:00:00Z"',
				'due: "2026-12-20"',
				'released_at: "2026-11-29T12:34:56Z"',
				"source:",
				"  repository: app",
				`  commit: ${HEAD}`,
				"shipped:",
				`  - ${one?.uid}`,
				`  - ${two?.uid}`,
				"---",
				"",
				"### Changed",
				"",
				"- Issue 1 (ATL-1)",
				"- Issue 2 (ATL-2)",
				"",
			].join("\n"),
		);
		expect(ISSUE_NAMES.map(issue)).toStrictEqual(before);
		expect(ports.git.checkoutCalls).toStrictEqual([{ folder: CODE, base: null }]);
		expect(ports.runtime.calls).toContain("begin release.edit release-1-0-12-0.md");
		expect(ports.events.changes.at(-1)).toMatchObject({
			kind: "project.edited",
			fields: ["releases"],
		});
		const shown = value(await api.showRelease({ scope, ref: "release-1" }));
		expect(shown.release).toMatchObject({
			status: "released",
			released_at: "2026-11-29T12:34:56Z",
			source: { repository: "app", commit: HEAD },
			shipped_count: 2,
		});
		expect(shown.shipped.map((s) => s.issue?.id)).toStrictEqual(["ATL-1", "ATL-2"]);
	});

	it("takes the commit given, and refuses a short one or one with no repository bound", async () => {
		const bound = shippable(true);
		expect(
			error(
				await bound.api.editRelease({
					scope,
					ref: "0.12.0",
					status: "released",
					commit: "9f2c4e1",
				}),
			).code,
		).toBe("invalid_input");
		const shipped = value(
			await bound.api.editRelease({
				scope,
				ref: "0.12.0",
				status: "released",
				commit: GIVEN.toUpperCase(),
			}),
		);
		expect(shipped.ship?.source_from).toBe("given");
		expect(shipped.release.source).toStrictEqual({ repository: "app", commit: GIVEN });
		expect(bound.ports.git.checkoutCalls).toStrictEqual([]);
		const unbound = shippable();
		expect(
			error(
				await unbound.api.editRelease({ scope, ref: "0.12.0", status: "released", commit: GIVEN }),
			).code,
		).toBe("invalid_input");
		expect(unbound.content.releaseWrites).toStrictEqual([]);
	});

	it("ships without a source in a project with no repository binding (AC-5)", async () => {
		const { api, content, ports } = shippable();
		const shipped = value(await api.editRelease({ scope, ref: "release-1", status: "released" }));
		expect(shipped.ship?.source_from).toBe("none");
		expect(shipped.release.source).toBeNull();
		expect(content.releaseText(ROOT, "release-1-0-12-0.md")).not.toContain("source");
		expect(ports.git.checkoutCalls).toStrictEqual([]);
	});

	it("ships a release with no done issue without a shipped key", async () => {
		const { api, content } = shippable();
		const shipped = value(await api.editRelease({ scope, ref: "0.13.0", status: "released" }));
		expect(shipped.ship).toMatchObject({ shipped: [], canceled: [], open: [] });
		expect(shipped.changes.map((c) => c.field)).toStrictEqual(["status", "released_at"]);
		expect(shipped.release).toMatchObject({ status: "released", shipped: [], shipped_count: 0 });
		expect(content.releaseText(ROOT, "release-2-0-13-0.md")).not.toContain("shipped");
	});

	it("refuses a ship when the bound checkout's commit can't be read", async () => {
		const { api, content, ports } = shippable(true);
		ports.git.checkoutReads.set(CODE, { kind: "unavailable", message: "git is not installed" });
		const failed = error(await api.editRelease({ scope, ref: "0.12.0", status: "released" }));
		expect(failed.code).toBe("io.failure");
		expect(failed.hint).toContain("--commit");
		expect(content.releaseWrites).toStrictEqual([]);
	});

	it("refuses open issues, each named, and writes nothing (AC-2)", async () => {
		const { api, content, issue } = shippable();
		content.issue(ROOT, "ATL-5-five.md", filed(5, "in_progress", R1_UID));
		content.issue(ROOT, "ATL-6-six.md", filed(6, "todo", R1_UID));
		const failed = error(await api.editRelease({ scope, ref: "0.12.0", status: "released" }));
		expect(failed.code).toBe("release.open_issues");
		expect(((failed.details?.issues ?? []) as { id: string }[]).map((i) => i.id)).toStrictEqual([
			"ATL-5",
			"ATL-6",
		]);
		expect(content.releaseWrites).toStrictEqual([]);
		expect(issue("ATL-5-five.md")).toContain(`release_uid: "${R1_UID}"`);
	});

	it("leaves the open issues out first, each reported, then ships (AC-2)", async () => {
		const { api, content, issue } = shippable();
		content.issue(ROOT, "ATL-5-five.md", filed(5, "in_progress", R1_UID));
		const shipped = value(
			await api.editRelease({
				scope,
				ref: "0.12.0",
				status: "released",
				leave_out: true,
				idempotency_key: KEY,
			}),
		);
		expect(shipped.ship?.open).toStrictEqual([
			{
				uid: expect.any(String),
				id: "ATL-5",
				title: "Issue 5",
				status: "in_progress",
				result: "changed",
				moved_to: null,
			},
		]);
		expect(issue("ATL-5-five.md")).toContain("\nrelease_uid: null\n");
		expect(shipped.ship?.shipped.map((i) => i.id)).toStrictEqual(["ATL-1", "ATL-2"]);
		// A retry repeats nothing: the issue edit and the ship each answer from their key.
		const again = value(
			await api.editRelease({
				scope,
				ref: "0.12.0",
				status: "released",
				leave_out: true,
				idempotency_key: KEY,
			}),
		);
		expect(again).toStrictEqual(shipped);
		expect(content.releaseWrites).toHaveLength(1);
	});

	it("moves the open issues to another planned release first, never the one shipping (AC-2)", async () => {
		const { api, content, issue } = shippable();
		content.issue(ROOT, "ATL-5-five.md", filed(5, "todo", R1_UID));
		expect(
			error(
				await api.editRelease({ scope, ref: "0.12.0", status: "released", move_open_to: "0.12.0" }),
			).code,
		).toBe("invalid_input");
		expect(
			error(
				await api.editRelease({
					scope,
					ref: "0.12.0",
					status: "released",
					leave_out: true,
					move_open_to: "0.13.0",
				}),
			).code,
		).toBe("invalid_input");
		const shipped = value(
			await api.editRelease({ scope, ref: "0.12.0", status: "released", move_open_to: "0.13.0" }),
		);
		expect(shipped.ship?.open).toMatchObject([
			{ id: "ATL-5", result: "changed", moved_to: "release-2" },
		]);
		expect(issue("ATL-5-five.md")).toContain(`release_uid: "${R2_UID}"`);
		expect(content.releaseText(ROOT, "release-2-0-13-0.md")).toBe(
			releaseText("release-2", R2_UID, "0.13.0"),
		);
	});

	it("runs every other check before an open issue is left out, so a refused ship changes no issue", async () => {
		const open = filed(5, "in_progress", R1_UID);
		const leave = { scope, ref: "0.12.0", status: "released", leave_out: true } as const;
		const unchanged = (setup: ReturnType<typeof shippable>) => {
			expect(setup.issue("ATL-5-five.md")).toBe(open);
			expect(setup.ports.content.issueWrites).toStrictEqual([]);
			expect(setup.content.releaseWrites).toStrictEqual([]);
		};

		// The bound checkout's commit can't be read.
		const headless = shippable(true);
		headless.content.issue(ROOT, "ATL-5-five.md", open);
		headless.ports.git.checkoutReads.set(CODE, {
			kind: "unavailable",
			message: "git is not installed",
		});
		expect(error(await headless.api.editRelease({ ...leave, idempotency_key: KEY })).code).toBe(
			"io.failure",
		);
		unchanged(headless);

		// A stale revision, as an agent shipping from an old read sends it.
		const stale = shippable();
		stale.content.issue(ROOT, "ATL-5-five.md", open);
		expect(
			error(await stale.api.editRelease({ ...leave, expected_revision: "sha256:000000000000" }))
				.code,
		).toBe("conflict.stale_revision");
		unchanged(stale);

		// Several repositories and none named, and a commit with no binding.
		const unbound = shippable();
		unbound.content.issue(ROOT, "ATL-5-five.md", open);
		expect(error(await unbound.api.editRelease({ ...leave, commit: GIVEN })).code).toBe(
			"invalid_input",
		);
		unchanged(unbound);

		// A newer-format file, and an invalid one.
		for (const [changes, code] of [
			[{ schema_version: "2" }, "schema.unsupported"],
			[{ tag: '"a b"' }, "validation.failed"],
		] as const) {
			const broken = atlas(
				{ "ATL-1-one.md": filed(1, "done", R1_UID), "ATL-5-five.md": open },
				{ "release-1-0-12-0.md": releaseText("release-1", R1_UID, "0.12.0", changes) },
			);
			expect(error(await broken.api.editRelease(leave)).code).toBe(code);
			expect(broken.issue("ATL-5-five.md")).toBe(open);
			expect(broken.ports.content.issueWrites).toStrictEqual([]);
		}

		// A release that already shipped edits no issue either.
		const done = atlas(
			{ "ATL-5-five.md": open },
			{
				"release-1-0-12-0.md": releaseText("release-1", R1_UID, "0.12.0", {
					status: "released",
					released_at: '"2026-12-02T10:00:00Z"',
				}),
			},
		);
		expect(error(await done.api.editRelease(leave)).code).toBe("release.wrong_status");
		expect(done.issue("ATL-5-five.md")).toBe(open);
	});

	it("names the issues already left out when a ship fails after them, and a retry reports them too", async () => {
		const { api, content, ports, issue } = shippable(true);
		content.issue(ROOT, "ATL-5-five.md", filed(5, "in_progress", R1_UID));
		// The checkout reads at the check before the issue edits, then can't under the lock.
		const checkout = ports.git.checkout.bind(ports.git);
		let reads = 0;
		ports.git.checkout = async (folder, base) => {
			reads += 1;
			return reads === 1
				? checkout(folder, base)
				: { kind: "unavailable", message: "git is not installed" };
		};
		const failed = error(
			await api.editRelease({
				scope,
				ref: "0.12.0",
				status: "released",
				leave_out: true,
				idempotency_key: KEY,
			}),
		);
		expect(failed.code).toBe("io.failure");
		expect(failed.details?.open).toMatchObject([
			{ id: "ATL-5", result: "changed", moved_to: null },
		]);
		expect(issue("ATL-5-five.md")).toContain("\nrelease_uid: null\n");
		expect(content.releaseWrites).toStrictEqual([]);

		// The same key with the commit given: the issue edit answers from its own key, and the ship reports it.
		const shipped = value(
			await api.editRelease({
				scope,
				ref: "0.12.0",
				status: "released",
				leave_out: true,
				commit: GIVEN,
				idempotency_key: KEY,
			}),
		);
		expect(shipped.ship?.open).toMatchObject([{ id: "ATL-5", result: "changed", moved_to: null }]);
		expect(shipped.ship?.shipped.map((i) => i.id)).toStrictEqual(["ATL-1", "ATL-2"]);
		// ATL-4, in no release and never edited by this ship, isn't reported, and its key isn't left held.
		expect(shipped.ship?.open.map((i) => i.id)).not.toContain("ATL-4");
		value(
			await api.editIssue({
				scope,
				ref: "ATL-4",
				release: "0.13.0",
				idempotency_key: `${KEY}:${value(await api.showIssue({ scope, ref: "ATL-4" })).issue.uid}`,
			}),
		);
	});

	it("keys each issue edit from the whole ship key, so two long keys alike at the start never collide", async () => {
		const { api, content, issue } = shippable();
		content.issue(ROOT, "ATL-5-five.md", filed(5, "in_progress", R1_UID));
		const first = `${"k".repeat(95)}-one`;
		const second = `${"k".repeat(95)}-two`;
		const one = value(
			await api.editRelease({
				scope,
				ref: "0.12.0",
				status: "released",
				leave_out: true,
				idempotency_key: first,
			}),
		);
		expect(one.ship?.open).toMatchObject([{ id: "ATL-5", result: "changed" }]);
		// ATL-5 is planned again, for 0.13.0, and left out of that ship under a key that starts the same way.
		value(await api.editIssue({ scope, ref: "ATL-5", release: "0.13.0" }));
		const two = value(
			await api.editRelease({
				scope,
				ref: "0.13.0",
				status: "released",
				leave_out: true,
				idempotency_key: second,
			}),
		);
		expect(two.ship?.open).toMatchObject([{ id: "ATL-5", result: "changed", moved_to: null }]);
		expect(issue("ATL-5-five.md")).toContain("\nrelease_uid: null\n");
	});

	it("replaces a shipped list or source written by hand, so the file says what this ship froze", async () => {
		const handWritten = releaseText("release-2", R2_UID, "0.13.0", {
			source: `{ repository: app, commit: ${HEAD} }`,
			shipped: '["019b3fa1-2ce8-7000-8000-000000000099"]',
		});
		const { api, content } = atlas({}, { "release-2-0-13-0.md": handWritten });
		const shipped = value(await api.editRelease({ scope, ref: "0.13.0", status: "released" }));
		expect(shipped.release).toMatchObject({ source: null, shipped: [], shipped_count: 0 });
		const text = content.releaseText(ROOT, "release-2-0-13-0.md");
		expect(text).toContain("\nsource: null\n");
		expect(text).toContain("\nshipped: null\n");
		expect(value(await api.showRelease({ scope, ref: "0.13.0" })).release).toMatchObject({
			source: null,
			shipped: [],
		});
	});

	it("freezes a shipped release's version, keeping its other values editable", async () => {
		const { api, content } = shippable();
		value(await api.editRelease({ scope, ref: "0.12.0", status: "released" }));
		const frozen = error(await api.editRelease({ scope, ref: "0.12.0", version: "0.12.1" }));
		expect(frozen.code).toBe("release.wrong_status");
		expect(frozen.details).toMatchObject({ status: "released", field: "version" });
		expect(content.releaseWrites).toHaveLength(1);
		const titled = value(await api.editRelease({ scope, ref: "0.12.0", title: "Sign in" }));
		expect(titled.changes.map((c) => c.field)).toStrictEqual(["title"]);
		value(
			await api.editRelease({
				scope,
				ref: "0.12.0",
				status: "rolled_back",
				reason: "Broke sign in",
			}),
		);
		expect(error(await api.editRelease({ scope, ref: "release-1", version: "0.12.2" })).code).toBe(
			"release.wrong_status",
		);
		// The same version again is no change.
		expect(
			value(await api.editRelease({ scope, ref: "release-1", version: "0.12.0" })).change,
		).toBe("unchanged");
	});

	it("refuses a release that isn't planned, an invalid one and a newer-format one, writing nothing", async () => {
		const { api, content } = atlas(
			{},
			{
				"release-1-1-0.md": releaseText("release-1", R1_UID, "1.0", { status: "released" }),
				"release-2-2-0.md": releaseText("release-2", R2_UID, "2.0", { status: "shipped" }),
				"release-3-3-0.md": releaseText("release-3", R3_UID, "3.0", { schema_version: "2" }),
			},
		);
		const wrong = error(await api.editRelease({ scope, ref: "1.0", status: "released" }));
		expect(wrong.code).toBe("release.wrong_status");
		expect(wrong.details?.status).toBe("released");
		expect(error(await api.editRelease({ scope, ref: "release-2", status: "released" })).code).toBe(
			"validation.failed",
		);
		expect(error(await api.editRelease({ scope, ref: "release-3", status: "released" })).code).toBe(
			"schema.unsupported",
		);
		expect(error(await api.editRelease({ scope, ref: "1.0", status: "planned" })).code).toBe(
			"release.wrong_status",
		);
		expect(content.releaseWrites).toStrictEqual([]);
	});

	it("settles a ship that landed before its process stopped, and answers its key from the file", async () => {
		const { api, ports, content } = shippable();
		ports.runtime.endFailure = new PortFailure({ code: "store.locked", message: "stopped here" });
		expect(
			error(
				await api.editRelease({ scope, ref: "0.12.0", status: "released", idempotency_key: KEY }),
			).code,
		).toBe("store.locked");
		ports.runtime.endFailure = undefined;
		expect([...ports.runtime.writes.values()]).toMatchObject([
			{ operation: "release.edit", file: "release-1-0-12-0.md", state: "open" },
		]);
		const again = value(
			await api.editRelease({ scope, ref: "0.12.0", status: "released", idempotency_key: KEY }),
		);
		expect(again).toMatchObject({ change: "replaced", release: { status: "released" } });
		expect([...ports.runtime.writes.values()]).toStrictEqual([]);
		expect(content.releaseWrites).toHaveLength(1);
	});
});

/** Issue `ATL-<n>` done in 0.12.0, of the type given (none when null). */
function typed(n: number, type: string | null, status = "done"): string {
	return issueText(n, {
		status,
		release_uid: `"${R1_UID}"`,
		...(type === null ? {} : { type }),
	});
}

describe("release notes at ship (ADR 0031, call 7)", () => {
	it("groups what shipped under Added, Fixed and Changed by type, in readable-number order", async () => {
		const { api, content } = atlas(
			{
				"ATL-1-one.md": typed(1, "feature"),
				"ATL-2-two.md": typed(2, "bug"),
				"ATL-3-three.md": typed(3, "chore"),
				"ATL-4-four.md": typed(4, null),
				"ATL-5-five.md": typed(5, "bug", "canceled"),
				"ATL-10-ten.md": typed(10, "feature"),
			},
			{ "release-1-0-12-0.md": releaseText("release-1", R1_UID, "0.12.0") },
		);
		const shipped = value(await api.editRelease({ scope, ref: "0.12.0", status: "released" }));
		const notes = [
			"",
			"### Added",
			"",
			"- Issue 1 (ATL-1)",
			"- Issue 10 (ATL-10)",
			"",
			"### Fixed",
			"",
			"- Issue 2 (ATL-2)",
			"",
			"### Changed",
			"",
			"- Issue 3 (ATL-3)",
			"- Issue 4 (ATL-4)",
			"",
		].join("\n");
		expect(shipped.changes.find((c) => c.field === "body")).toStrictEqual({
			field: "body",
			previous: "",
			value: notes,
		});
		expect(shipped.release.body).toBe(notes);
		expect(content.releaseText(ROOT, "release-1-0-12-0.md").endsWith(`---\n${notes}`)).toBe(true);
		expect(content.releaseWrites).toHaveLength(1);
		expect(value(await api.showRelease({ scope, ref: "0.12.0" })).release.body).toBe(notes);
	});

	it("leaves out an empty group", async () => {
		const { api } = atlas(
			{ "ATL-1-one.md": typed(1, "bug"), "ATL-2-two.md": typed(2, "bug") },
			{ "release-1-0-12-0.md": releaseText("release-1", R1_UID, "0.12.0") },
		);
		const shipped = value(await api.editRelease({ scope, ref: "0.12.0", status: "released" }));
		expect(shipped.release.body).toBe("\n### Fixed\n\n- Issue 1 (ATL-1)\n- Issue 2 (ATL-2)\n");
	});

	it("keeps a body people wrote, before the ship or in it", async () => {
		const written = atlas(
			{ "ATL-1-one.md": typed(1, "feature") },
			{
				"release-1-0-12-0.md": releaseText("release-1", R1_UID, "0.12.0", {}, "\nOur own notes.\n"),
			},
		);
		const kept = value(await written.api.editRelease({ scope, ref: "0.12.0", status: "released" }));
		expect(kept.changes.map((c) => c.field)).not.toContain("body");
		expect(kept.release.body).toBe("\nOur own notes.\n");
		expect(
			written.content.releaseText(ROOT, "release-1-0-12-0.md").endsWith("---\n\nOur own notes.\n"),
		).toBe(true);

		const given = atlas(
			{ "ATL-1-one.md": typed(1, "feature") },
			{ "release-1-0-12-0.md": releaseText("release-1", R1_UID, "0.12.0") },
		);
		const asked = value(
			await given.api.editRelease({
				scope,
				ref: "0.12.0",
				status: "released",
				body: "Shipped by hand.\n",
				expected_revision: await readAt(given.api),
			}),
		);
		expect(asked.release.body).toBe("Shipped by hand.\n");
	});

	it("writes the notes over a body of blank lines, and none when nothing shipped", async () => {
		const blank = atlas(
			{ "ATL-1-one.md": typed(1, "feature") },
			{ "release-1-0-12-0.md": releaseText("release-1", R1_UID, "0.12.0", {}, "\n  \n") },
		);
		const filled = value(await blank.api.editRelease({ scope, ref: "0.12.0", status: "released" }));
		expect(filled.release.body).toBe("\n### Added\n\n- Issue 1 (ATL-1)\n");

		const none = atlas(
			{ "ATL-1-one.md": typed(1, "bug", "canceled") },
			{ "release-1-0-12-0.md": releaseText("release-1", R1_UID, "0.12.0") },
		);
		const empty = value(await none.api.editRelease({ scope, ref: "0.12.0", status: "released" }));
		expect(empty.changes.map((c) => c.field)).not.toContain("body");
		expect(empty.release.body).toBe("");
	});

	it("rolls back without touching the notes", async () => {
		const { api } = atlas(
			{ "ATL-1-one.md": typed(1, "feature") },
			{ "release-1-0-12-0.md": releaseText("release-1", R1_UID, "0.12.0") },
		);
		const shipped = value(await api.editRelease({ scope, ref: "0.12.0", status: "released" }));
		const rolled = value(
			await api.editRelease({
				scope,
				ref: "0.12.0",
				status: "rolled_back",
				reason: "Broke sign-in",
			}),
		);
		expect(rolled.changes.map((c) => c.field)).not.toContain("body");
		expect(rolled.release.body).toBe(shipped.release.body);
	});
});

describe("release notes read and regenerated (ADR 0031, call 7)", () => {
	/** 0.12.0 shipped with ATL-1 (feature) and ATL-2 (bug), then its notes edited by a person. */
	async function edited() {
		const made = atlas(
			{ "ATL-1-one.md": typed(1, "feature"), "ATL-2-two.md": typed(2, "bug") },
			{ "release-1-0-12-0.md": releaseText("release-1", R1_UID, "0.12.0") },
		);
		value(await made.api.editRelease({ scope, ref: "0.12.0", status: "released" }));
		const generated = "\n### Added\n\n- Issue 1 (ATL-1)\n\n### Fixed\n\n- Issue 2 (ATL-2)\n";
		const people =
			"\n### Added\n\n- Shared trips, at last (ATL-1)\n\n### Fixed\n\n- Issue 2 (ATL-2)\n";
		value(
			await made.api.editRelease({
				scope,
				ref: "0.12.0",
				body: people,
				expected_revision: await readAt(made.api),
			}),
		);
		return { ...made, generated, people };
	}

	it("reads a planned release's body with nothing to regenerate", async () => {
		const { api } = atlas(
			{ "ATL-1-one.md": typed(1, "feature") },
			{
				"release-1-0-12-0.md": releaseText("release-1", R1_UID, "0.12.0", {}, "\nDraft.\n"),
			},
		);
		const read = value(await api.releaseNotes({ scope, ref: "release-1" }));
		expect(read).toMatchObject({ notes: "\nDraft.\n", generated: null, diff: [] });
		expect(read.release.version).toBe("0.12.0");
	});

	it("keeps an edited body, and shows what regenerating would change line by line", async () => {
		const { api, content, generated, people } = await edited();
		const writes = content.releaseWrites.length;
		const read = value(await api.releaseNotes({ scope, ref: "0.12.0" }));
		expect(read.notes).toBe(people);
		expect(read.generated).toBe(generated);
		expect(read.diff.filter((line) => line.op !== " ")).toStrictEqual([
			{ op: "-", text: "- Shared trips, at last (ATL-1)" },
			{ op: "+", text: "- Issue 1 (ATL-1)" },
		]);
		expect(content.releaseWrites).toHaveLength(writes);
		// A roll back keeps people's text too.
		const rolled = value(
			await api.editRelease({
				scope,
				ref: "0.12.0",
				status: "rolled_back",
				reason: "Broke sign-in",
			}),
		);
		expect(rolled.release.body).toBe(people);
	});

	it("replaces the body with the regenerated notes only when asked, in one revision-checked write", async () => {
		const { api, content, generated } = await edited();
		const read = value(await api.releaseNotes({ scope, ref: "0.12.0" }));
		const writes = content.releaseWrites.length;
		const done = value(
			await api.editRelease({
				scope,
				ref: "0.12.0",
				regenerate_notes: true,
				expected_revision: read.release.revision as string,
			}),
		);
		expect(done.change).toBe("replaced");
		expect(done.changes).toStrictEqual([{ field: "body", previous: read.notes, value: generated }]);
		expect(done.release.body).toBe(generated);
		expect(content.releaseWrites).toHaveLength(writes + 1);
		const again = value(
			await api.editRelease({
				scope,
				ref: "0.12.0",
				regenerate_notes: true,
				expected_revision: done.release.revision as string,
			}),
		);
		expect(again.change).toBe("unchanged");
		expect(content.releaseWrites).toHaveLength(writes + 1);
	});

	it("refuses a new body or a regenerate without the revision read, writing nothing (ADR 0035)", async () => {
		const { api, content } = await edited();
		const writes = content.releaseWrites.length;
		for (const asked of [{ body: "\nBlind.\n" }, { regenerate_notes: true }]) {
			expect(error(await api.editRelease({ scope, ref: "0.12.0", ...asked }))).toMatchObject({
				code: "invalid_input",
				details: { field: "expected_revision", reason: "revision_required" },
				hint: "Run `shipfr release show 0.12.0` and send its revision as expected_revision (--expected-revision in the CLI).",
			});
		}
		expect(content.releaseWrites).toHaveLength(writes);
		// Another field stays open without one.
		value(await api.editRelease({ scope, ref: "0.12.0", title: "Trips" }));
	});

	it("refuses a stale revision, a planned release, and a body or status with it, writing nothing", async () => {
		const { api, content } = await edited();
		const writes = content.releaseWrites.length;
		const read = value(await api.releaseNotes({ scope, ref: "0.12.0" }));
		value(await api.editRelease({ scope, ref: "0.12.0", title: "Trips" }));
		expect(
			error(
				await api.editRelease({
					scope,
					ref: "0.12.0",
					regenerate_notes: true,
					expected_revision: read.release.revision as string,
				}),
			).code,
		).toBe("conflict.stale_revision");
		expect(
			error(await api.editRelease({ scope, ref: "0.12.0", regenerate_notes: true, body: "x" })),
		).toMatchObject({ code: "invalid_input", details: { fields: ["regenerate_notes", "body"] } });
		expect(
			error(
				await api.editRelease({
					scope,
					ref: "0.12.0",
					regenerate_notes: true,
					status: "rolled_back",
					reason: "No",
				}),
			),
		).toMatchObject({ code: "invalid_input", details: { fields: ["regenerate_notes", "status"] } });
		expect(content.releaseWrites).toHaveLength(writes + 1);

		const planned = atlas(
			{ "ATL-1-one.md": typed(1, "feature") },
			{ "release-1-0-12-0.md": releaseText("release-1", R1_UID, "0.12.0") },
		);
		expect(
			error(
				await planned.api.editRelease({
					scope,
					ref: "0.12.0",
					regenerate_notes: true,
					expected_revision: await readAt(planned.api),
				}),
			),
		).toMatchObject({ code: "release.wrong_status", details: { status: "planned" } });
		expect(planned.content.releaseWrites).toHaveLength(0);
	});

	it("replays a keyed regenerate resent after a lost answer, read again at the revision it left", async () => {
		const { api, content, generated } = await edited();
		const read = value(await api.releaseNotes({ scope, ref: "0.12.0" }));
		const first = await api.editRelease({
			scope,
			ref: "0.12.0",
			regenerate_notes: true,
			expected_revision: read.release.revision as string,
			idempotency_key: "regen-1",
		});
		// The answer is lost: the caller reads the notes again, now at the revision the first write left, and resends.
		const writes = content.releaseWrites.length;
		const again = value(await api.releaseNotes({ scope, ref: "0.12.0" }));
		expect(again.release.revision).not.toBe(read.release.revision);
		const resent = await api.editRelease({
			scope,
			ref: "0.12.0",
			regenerate_notes: true,
			expected_revision: again.release.revision as string,
			idempotency_key: "regen-1",
		});
		expect(warned(resent)).toContain("idempotency.replayed");
		expect(value(resent)).toStrictEqual(value(first));
		expect(value(resent).release.body).toBe(generated);
		expect(content.releaseWrites).toHaveLength(writes);
		// Another request under the key is still refused.
		expect(
			error(
				await api.editRelease({
					scope,
					ref: "0.12.0",
					title: "Trips",
					expected_revision: again.release.revision as string,
					idempotency_key: "regen-1",
				}),
			).code,
		).toBe("conflict.idempotency_reused");
		// A first run still checks the revision its diff was read at.
		expect(
			error(
				await api.editRelease({
					scope,
					ref: "0.12.0",
					regenerate_notes: true,
					expected_revision: read.release.revision as string,
					idempotency_key: "regen-2",
				}),
			).code,
		).toBe("conflict.stale_revision");
	});

	it("keeps people's text on a release that shipped no issue: nothing to regenerate", async () => {
		const { api, content } = atlas(
			{ "ATL-1-one.md": typed(1, "bug", "canceled") },
			{ "release-1-0-12-0.md": releaseText("release-1", R1_UID, "0.12.0") },
		);
		value(await api.editRelease({ scope, ref: "0.12.0", status: "released" }));
		value(
			await api.editRelease({
				scope,
				ref: "0.12.0",
				body: "\nBy hand.\n",
				expected_revision: await readAt(api),
			}),
		);
		const read = value(await api.releaseNotes({ scope, ref: "0.12.0" }));
		expect(read).toMatchObject({ notes: "\nBy hand.\n", generated: null, diff: [] });
		const writes = content.releaseWrites.length;
		expect(
			error(
				await api.editRelease({
					scope,
					ref: "0.12.0",
					regenerate_notes: true,
					expected_revision: read.release.revision as string,
				}),
			),
		).toMatchObject({ code: "invalid_input", details: { field: "regenerate_notes" } });
		expect(content.releaseWrites).toHaveLength(writes);
		expect(value(await api.showRelease({ scope, ref: "0.12.0" })).release.body).toBe(
			"\nBy hand.\n",
		);
	});

	it("regenerates from what shipped as it is now, naming an issue no longer there by its UID", async () => {
		const { api, content } = await edited();
		// ATL-1 is now a bug, retitled; ATL-2 is gone.
		content.issue(
			ROOT,
			"ATL-1-one.md",
			typed(1, "bug").replace('title: "Issue 1"', 'title: "Shared trips"'),
		);
		content.issues.get(ROOT)?.delete("ATL-2-two.md");
		const read = value(await api.releaseNotes({ scope, ref: "0.12.0" }));
		expect(read.generated).toBe(
			`\n### Fixed\n\n- Shared trips (ATL-1)\n\n### Changed\n\n- ${shippedUid(read.release.shipped, 1)}\n`,
		);
	});
});

/** The shipped UID at index `at`. */
function shippedUid(shipped: readonly string[], at: number): string {
	return shipped[at] as string;
}

describe("release changelog (ADR 0031, call 7)", () => {
	const MARKER = "<!-- shipfr release changelog -->";

	it("is the marker and the heading alone when nothing shipped", async () => {
		const { api } = shippable();
		const changelog = value(await api.releaseChangelog({ scope }));
		expect(changelog.markdown).toBe(`${MARKER}\n\n# Changelog\n`);
		expect(changelog.releases).toStrictEqual([]);
	});

	it("lists released and rolled-back releases newest first, planned ones left out", async () => {
		const at = (time: string) => `"${time}"`;
		const R4_UID = "019b3fa1-2ce8-7000-8000-0000000000f4";
		const R5_UID = "019b3fa1-2ce8-7000-8000-0000000000f5";
		const { api, content } = atlas(
			{},
			{
				"release-1-0-10-0.md": releaseText(
					"release-1",
					R1_UID,
					"0.10.0",
					{ status: "released" },
					"\nBy hand, no date.\n",
				),
				"release-2-0-11-0.md": releaseText(
					"release-2",
					R2_UID,
					"0.11.0",
					{
						status: "rolled_back",
						released_at: at("2026-11-01T09:00:00Z"),
						rolled_back_at: at("2026-11-02T09:00:00Z"),
						rollback_reason: '"Broke sign-in"',
					},
					"\n\n### Fixed\n\n- Sign-in code email arrives once (ATL-42)\n\n\n",
				),
				"release-3-0-12-0.md": releaseText("release-3", R3_UID, "0.12.0", {
					status: "released",
					released_at: at("2026-11-21T04:30:00Z"),
				}),
				"release-4-0-12-1.md": releaseText(
					"release-4",
					R4_UID,
					"0.12.1",
					{ status: "released", released_at: at("2026-11-21T04:30:00Z") },
					"\n### Added\n\n- Open a shared trip in the web app (ATL-46)\n",
				),
				"release-5-0-13-0.md": releaseText("release-5", R5_UID, "0.13.0", {}, "\nPlanned.\n"),
			},
		);
		const writes = content.releaseWrites.length;
		const changelog = value(await api.releaseChangelog({ scope }));
		expect(changelog.markdown).toBe(
			[
				MARKER,
				"",
				"# Changelog",
				"",
				"## 0.12.1 (2026-11-21)",
				"",
				"### Added",
				"",
				"- Open a shared trip in the web app (ATL-46)",
				"",
				"## 0.12.0 (2026-11-21)",
				"",
				"## 0.11.0 (2026-11-01) (rolled back)",
				"",
				"### Fixed",
				"",
				"- Sign-in code email arrives once (ATL-42)",
				"",
				"## 0.10.0 (no date)",
				"",
				"By hand, no date.",
				"",
			].join("\n"),
		);
		expect(changelog.releases.map((r) => [r.version, r.status])).toStrictEqual([
			["0.12.1", "released"],
			["0.12.0", "released"],
			["0.11.0", "rolled_back"],
			["0.10.0", "released"],
		]);
		expect(content.releaseWrites).toHaveLength(writes);
	});
});

describe("release rollback (AC-6)", () => {
	it("records its reason and time, and touches no issue", async () => {
		const { api, content, issue } = shippable();
		value(await api.editRelease({ scope, ref: "0.12.0", status: "released" }));
		const before = ISSUE_NAMES.map(issue);
		expect(error(await api.editRelease({ scope, ref: "0.12.0", status: "rolled_back" })).code).toBe(
			"invalid_input",
		);
		expect(
			error(await api.editRelease({ scope, ref: "0.13.0", status: "rolled_back", reason: "x" }))
				.code,
		).toBe("release.wrong_status");
		const rolled = value(
			await api.editRelease({
				scope,
				ref: "0.12.0",
				status: "rolled-back",
				reason: "Sign-in broke on Safari",
			}),
		);
		expect(rolled.changes.map((c) => [c.field, c.value])).toStrictEqual([
			["status", "rolled_back"],
			["rolled_back_at", "2026-11-29T12:34:56Z"],
			["rollback_reason", "Sign-in broke on Safari"],
		]);
		const text = content.releaseText(ROOT, "release-1-0-12-0.md");
		expect(text).toContain("\nstatus: rolled_back\n");
		expect(text).toContain(
			'rolled_back_at: "2026-11-29T12:34:56Z"\nrollback_reason: "Sign-in broke on Safari"\n---\n',
		);
		expect(ISSUE_NAMES.map(issue)).toStrictEqual(before);
		expect(
			error(await api.editRelease({ scope, ref: "0.12.0", status: "rolled_back", reason: "again" }))
				.code,
		).toBe("release.wrong_status");
	});
});

describe("issues and their release (AC-3, AC-4)", () => {
	it("plans an issue for a planned release by version, and takes it out", async () => {
		const { api, issue } = shippable();
		const put = value(await api.editIssue({ scope, ref: "ATL-4", release: "0.13.0" }));
		expect(put.changes).toStrictEqual([{ field: "release_uid", previous: null, value: R2_UID }]);
		expect(issue("ATL-4-four.md")).toContain(`release_uid: "${R2_UID}"`);
		const shown = value(await api.showIssue({ scope, ref: "ATL-4" }));
		expect(shown.release).toStrictEqual({
			uid: R2_UID,
			resolved: true,
			id: "release-2",
			version: "0.13.0",
			title: null,
			status: "planned",
		});
		value(await api.editIssue({ scope, ref: "ATL-4", release: null }));
		expect(issue("ATL-4-four.md")).toContain("\nrelease_uid: null\n");
		expect(value(await api.showIssue({ scope, ref: "ATL-4" }))).not.toHaveProperty("release");
		const created = value(await api.createIssue({ scope, title: "New", release: "release-2" }));
		expect(created.issue.release_uid).toBe(R2_UID);
	});

	it("refuses a release that shipped, or none, writing nothing", async () => {
		const { api, issue } = shippable();
		value(await api.editRelease({ scope, ref: "0.12.0", status: "released" }));
		const before = issue("ATL-4-four.md");
		const wrong = error(await api.editIssue({ scope, ref: "ATL-4", release: "0.12.0" }));
		expect(wrong.code).toBe("release.wrong_status");
		expect(error(await api.editIssue({ scope, ref: "ATL-4", release: "9.9.9" })).code).toBe(
			"not_found.release",
		);
		expect(issue("ATL-4-four.md")).toBe(before);
	});

	it("keeps a reopened shipped issue in the release and shows both facts (AC-3)", async () => {
		const { api, content } = shippable();
		value(await api.editRelease({ scope, ref: "0.12.0", status: "released" }));
		const released = content.releaseText(ROOT, "release-1-0-12-0.md");
		const moved = value(
			await api.editIssue({
				scope,
				ref: "ATL-1",
				status: "todo",
				reopen: { reason: "Safari still fails" },
				actor: "dana",
			}),
		);
		expect(moved.reopen?.consequences).toContain("It shipped in 0.12.0; the release keeps it");
		const shown = value(await api.showIssue({ scope, ref: "ATL-1" }));
		expect(shown.issue.status).toBe("todo");
		expect(shown.release).toMatchObject({ version: "0.12.0", status: "released" });
		expect(shown.shipped_in).toStrictEqual([
			{
				uid: R1_UID,
				id: "release-1",
				version: "0.12.0",
				status: "released",
				released_at: "2026-11-29T12:34:56Z",
			},
		]);
		expect(content.releaseText(ROOT, "release-1-0-12-0.md")).toBe(released);
	});

	it("files a reopened issue into a later release and leaves the earlier one unchanged (AC-4)", async () => {
		const { api, content, issue } = shippable();
		value(await api.editRelease({ scope, ref: "0.12.0", status: "released" }));
		const released = content.releaseText(ROOT, "release-1-0-12-0.md");
		value(
			await api.editIssue({
				scope,
				ref: "ATL-1",
				status: "todo",
				reopen: { reason: "Safari still fails" },
				actor: "dana",
			}),
		);
		value(await api.editIssue({ scope, ref: "ATL-1", release: "0.13.0" }));
		expect(issue("ATL-1-one.md")).toContain(`release_uid: "${R2_UID}"`);
		expect(content.releaseText(ROOT, "release-1-0-12-0.md")).toBe(released);
		const shown = value(await api.showIssue({ scope, ref: "ATL-1" }));
		expect(shown.release?.version).toBe("0.13.0");
		expect(shown.shipped_in?.map((r) => r.version)).toStrictEqual(["0.12.0"]);
		expect(content.releaseWrites.map((w) => w.name)).toStrictEqual(["release-1-0-12-0.md"]);
	});

	it("issue list --release keeps its issues, none keeps those in no release, and both are named", async () => {
		const { api } = shippable();
		const only = value(await api.listIssues({ scope, release: "0.12.0" }));
		expect(only.issues.map((i) => i.id)).toStrictEqual(["ATL-1", "ATL-2", "ATL-3"]);
		expect(only.release_filter).toStrictEqual({ uid: R1_UID, id: "release-1" });
		expect(only.issues[0]?.release_uid).toBe(R1_UID);
		const none = value(await api.listIssues({ scope, release: "none" }));
		expect(none.issues.map((i) => i.id)).toStrictEqual(["ATL-4"]);
		expect(none.release_filter).toBe("none");
		expect(none.issues[0]).not.toHaveProperty("release_uid");
	});

	it("warns of a release_uid that names no release, and a non-UID makes the issue invalid", async () => {
		const { api } = atlas({
			"ATL-1-one.md": filed(1, "todo", R3_UID),
			"ATL-2-two.md": issueText(2, { release_uid: "soon" }),
		});
		const listed = value(await api.listIssues({ scope }));
		expect(listed.issues.map((i) => [i.id, i.diagnostics.map((d) => d.code)])).toStrictEqual([
			["ATL-1", ["link.release_unresolved"]],
			["ATL-2", ["validation.bad_value"]],
		]);
		const shown = value(await api.showIssue({ scope, ref: "ATL-1" }));
		expect(shown.release).toMatchObject({ uid: R3_UID, resolved: false });
		expect(warned(await api.showIssue({ scope, ref: "ATL-1" }))).toStrictEqual([]);
	});
});
