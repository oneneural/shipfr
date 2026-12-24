import {
	chmodSync,
	existsSync,
	linkSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { WritePlan } from "@shipfr/core";
import { revisionOf } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { expectMode } from "../../../test/private.ts";
import { createFileContentStore } from "../src/index.ts";
import { tempFolder } from "./temp.ts";

// SHIP-345.6: the files `project upgrade` replaces (ADR 0032): one ShipFR file at a time, named relative to `.shipfr/`,
// replaced whole by one rename only while it has the revision given, its journal entry and temporary file named
// relative to `.shipfr/`, and settled after a stop.

const encoder = new TextEncoder();
const bytes = (text: string): Uint8Array => encoder.encode(text);
const ISSUE = "---\r\nschema_version: 1\r\nid: ATL-1\r\n---\r\nBody.\r\n";
const UPGRADED = "---\r\nschema_version: 2\r\nid: ATL-1\r\n---\r\nBody.\r\n";

function project(): string {
	const root = tempFolder();
	mkdirSync(join(root, ".shipfr", "issues"), { recursive: true });
	writeFileSync(join(root, ".shipfr", "project.md"), "---\nschema_version: 1\n---\n");
	writeFileSync(join(root, ".shipfr", "issues", "ATL-1-a.md"), ISSUE);
	chmodSync(join(root, ".shipfr", "issues", "ATL-1-a.md"), 0o640);
	return root;
}

describe("the files an upgrade replaces", () => {
	it("replaces a record file only at the revision given, keeping its mode, and journals it relative to .shipfr/", async () => {
		const root = project();
		const store = createFileContentStore();
		const plans: WritePlan[] = [];
		const journal = {
			begin: async (plan: WritePlan) => {
				plans.push(plan);
			},
		};
		const path = join(root, ".shipfr", "issues", "ATL-1-a.md");
		expect(
			await store.replaceShipfrFile(
				root,
				"issues/ATL-1-a.md",
				{ bytes: bytes(UPGRADED), expectedRevision: revisionOf(bytes(ISSUE)) },
				journal,
			),
		).toStrictEqual({ kind: "written", revision: revisionOf(bytes(UPGRADED)) });
		expect(readFileSync(path, "utf8")).toBe(UPGRADED);
		expectMode(path, 0o640);
		expect(plans).toHaveLength(1);
		expect(plans[0]?.file).toBe("issues/ATL-1-a.md");
		expect(plans[0]?.temps).toHaveLength(1);
		expect(plans[0]?.temps[0]).toMatch(/^issues\/\.ATL-1-a\.md\.\d+\.[0-9a-f]{8}\.tmp$/);
		expect(plans[0]?.text.path).toBe(".shipfr/issues/ATL-1-a.md");
		// No temporary file is left.
		expect(readdirSync(join(root, ".shipfr", "issues"))).toStrictEqual(["ATL-1-a.md"]);

		// Stale: nothing written.
		expect(
			await store.replaceShipfrFile(root, "issues/ATL-1-a.md", {
				bytes: bytes(ISSUE),
				expectedRevision: revisionOf(bytes(ISSUE)),
			}),
		).toStrictEqual({ kind: "stale", currentRevision: revisionOf(bytes(UPGRADED)) });
		expect(readFileSync(path, "utf8")).toBe(UPGRADED);
		expect(await store.shipfrFileRevision(root, "issues/ATL-1-a.md")).toStrictEqual({
			kind: "read",
			revision: revisionOf(bytes(UPGRADED)),
		});
		expect(await store.shipfrFileRevision(root, "issues/ATL-9-gone.md")).toStrictEqual({
			kind: "missing",
		});
		expect(
			await store.replaceShipfrFile(root, "issues/ATL-9-gone.md", {
				bytes: bytes(ISSUE),
				expectedRevision: revisionOf(bytes(ISSUE)),
			}),
		).toStrictEqual({ kind: "missing" });

		// The descriptor by its name; its temporary file is named as the descriptor's.
		const next = bytes("---\nschema_version: 2\n---\n");
		plans.length = 0;
		expect(
			await store.replaceShipfrFile(
				root,
				"project.md",
				{ bytes: next, expectedRevision: revisionOf(bytes("---\nschema_version: 1\n---\n")) },
				journal,
			),
		).toStrictEqual({ kind: "written", revision: revisionOf(next) });
		expect(plans[0]?.file).toBe("project.md");
		expect(plans[0]?.temps[0]).toMatch(/^\.project\.md\.\d+\.[0-9a-f]{8}\.tmp$/);
	});

	it("refuses any name but the descriptor or a record folder's Markdown file, before touching the disk", async () => {
		const root = project();
		const store = createFileContentStore();
		const replace = { bytes: bytes(ISSUE), expectedRevision: revisionOf(bytes(ISSUE)) };
		for (const name of [
			"reviews/ATL-1-r1.md",
			"issues/../project.md",
			"../outside.md",
			"issues/.ATL-1-a.md",
			"issues/sub/ATL-1-a.md",
			"issues/ATL-1-a.txt",
			"config.json",
			// A request's resolution is sealed, as a review is (review r1).
			"requests/ATL-1-q1-resolution.md",
		]) {
			await expect(store.replaceShipfrFile(root, name, replace)).rejects.toMatchObject({
				error: { code: "io.failure" },
			});
			expect(await store.shipfrFileRevision(root, name)).toStrictEqual({ kind: "unreadable" });
		}
		expect(readFileSync(join(root, ".shipfr", "issues", "ATL-1-a.md"), "utf8")).toBe(ISSUE);
	});

	it("never writes through a symbolic link", async () => {
		const root = project();
		const store = createFileContentStore();
		const target = join(root, "elsewhere.md");
		writeFileSync(target, ISSUE);
		symlinkSync(target, join(root, ".shipfr", "issues", "ATL-2-link.md"));
		await expect(
			store.replaceShipfrFile(root, "issues/ATL-2-link.md", {
				bytes: bytes(UPGRADED),
				expectedRevision: revisionOf(bytes(ISSUE)),
			}),
		).rejects.toMatchObject({ error: { code: "io.failure" } });
		expect(readFileSync(target, "utf8")).toBe(ISSUE);
		expect(await store.shipfrFileRevision(root, "issues/ATL-2-link.md")).toStrictEqual({
			kind: "unreadable",
		});
	});

	it("never writes through a folder that is a link (review r1)", async () => {
		const root = project();
		const store = createFileContentStore();
		const elsewhere = join(tempFolder(), "issues");
		renameSync(join(root, ".shipfr", "issues"), elsewhere);
		symlinkSync(elsewhere, join(root, ".shipfr", "issues"));
		await expect(
			store.replaceShipfrFile(root, "issues/ATL-1-a.md", {
				bytes: bytes(UPGRADED),
				expectedRevision: revisionOf(bytes(ISSUE)),
			}),
		).rejects.toMatchObject({ error: { code: "io.failure" } });
		expect(readFileSync(join(elsewhere, "ATL-1-a.md"), "utf8")).toBe(ISSUE);
		expect(await store.shipfrFileRefusal(root, "issues/ATL-1-a.md")).toMatch(
			/^can't be written: .*issues is a symbolic link/,
		);
	});

	it("says why it would refuse a file before any write: read-only, hard links, a name it never writes (review r1)", async () => {
		const root = project();
		const store = createFileContentStore();
		const issues = join(root, ".shipfr", "issues");
		expect(await store.shipfrFileRefusal(root, "issues/ATL-1-a.md")).toBeNull();
		expect(await store.shipfrFileRefusal(root, "project.md")).toBeNull();
		// A file gone is the write's to find, as stale or missing.
		expect(await store.shipfrFileRefusal(root, "issues/ATL-9-gone.md")).toBeNull();
		expect(await store.shipfrFileRefusal(root, "reviews/ATL-1-r1.md")).toBe(
			"is not a ShipFR file an upgrade writes",
		);

		writeFileSync(join(issues, "ATL-2-b.md"), ISSUE);
		linkSync(join(issues, "ATL-2-b.md"), join(root, "elsewhere.md"));
		expect(await store.shipfrFileRefusal(root, "issues/ATL-2-b.md")).toBe(
			"has 2 hard links; replacing it would split them, so ShipFR leaves it as it is",
		);

		if (process.getuid?.() !== 0) {
			writeFileSync(join(issues, "ATL-3-c.md"), ISSUE);
			chmodSync(join(issues, "ATL-3-c.md"), 0o444);
			expect(await store.shipfrFileRefusal(root, "issues/ATL-3-c.md")).toBe(
				"is read-only for this user; ShipFR leaves it as it is",
			);
			// The write refuses it too, so what the plan leaves is what the write would refuse.
			await expect(
				store.replaceShipfrFile(root, "issues/ATL-3-c.md", {
					bytes: bytes(UPGRADED),
					expectedRevision: revisionOf(bytes(ISSUE)),
				}),
			).rejects.toMatchObject({ error: { code: "io.failure" } });
		}
	});

	it("settles a stopped replace: its own temporary files go, and nothing else", async () => {
		const root = project();
		const store = createFileContentStore();
		const issues = join(root, ".shipfr", "issues");
		writeFileSync(join(issues, ".ATL-1-a.md.123.0000abcd.tmp"), UPGRADED);
		writeFileSync(join(issues, ".ATL-2-b.md.123.0000abcd.tmp"), "another write's");
		await store.settleShipfrWrite(
			root,
			{
				file: "issues/ATL-1-a.md",
				temps: ["issues/.ATL-1-a.md.123.0000abcd.tmp", "issues/.ATL-2-b.md.123.0000abcd.tmp"],
			},
			"back",
		);
		expect(readdirSync(issues).sort()).toStrictEqual([
			".ATL-2-b.md.123.0000abcd.tmp",
			"ATL-1-a.md",
		]);
		expect(readFileSync(join(issues, "ATL-1-a.md"), "utf8")).toBe(ISSUE);
		writeFileSync(join(root, ".shipfr", ".project.md.5.0000abcd.tmp"), "half");
		await store.settleShipfrWrite(
			root,
			{ file: "project.md", temps: [".project.md.5.0000abcd.tmp"] },
			"forward",
		);
		expect(existsSync(join(root, ".shipfr", ".project.md.5.0000abcd.tmp"))).toBe(false);
	});
});
