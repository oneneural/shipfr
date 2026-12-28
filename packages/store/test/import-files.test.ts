import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { WritePlan } from "@shipfr/core";
import { revisionOf } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { createFileContentStore } from "../src/index.ts";
import { tempFolder } from "./temp.ts";

// SHIP-282.10: the files the Backlog.md import writes with their exact bytes, the descriptor it replaces, the
// modification times it sets, and undoing a run that failed half-way.

const encoder = new TextEncoder();
const DESCRIPTOR = "---\nschema_version: 1\nkey: SHIP\n---\n";
const bytes = (text: string): Uint8Array => encoder.encode(text);

function project(): string {
	const root = tempFolder();
	mkdirSync(join(root, ".shipfr"));
	writeFileSync(join(root, ".shipfr", "project.md"), DESCRIPTOR);
	return root;
}

describe("the import's files on disk", () => {
	it("creates issue, milestone, workflow and document files with the bytes given, never over one", async () => {
		const root = project();
		mkdirSync(join(root, "docs"));
		const store = createFileContentStore();
		const plans: WritePlan[] = [];
		const journal = {
			begin: async (plan: WritePlan) => {
				plans.push(plan);
			},
		};
		const text = "---\nid: x\n---\n\nBody, kept as given.  \n";
		const given = { bytes: bytes(text) };
		const created = { kind: "created", revision: revisionOf(given.bytes) };
		expect(await store.createIssueFile(root, "SHIP-1-a.md", given, journal)).toStrictEqual(created);
		expect(await store.createMilestoneFile(root, "m-0-a.md", given, journal)).toStrictEqual(
			created,
		);
		expect(await store.createWorkflowFile(root, "ship.md", given, journal)).toStrictEqual(created);
		expect(
			await store.createDocument(
				root,
				{ mount: "docs", path: "docs/guides/doc-4-a.md" },
				given,
				journal,
			),
		).toStrictEqual(created);
		for (const path of [
			".shipfr/issues/SHIP-1-a.md",
			".shipfr/milestones/m-0-a.md",
			".shipfr/workflows/ship.md",
			"docs/guides/doc-4-a.md",
		]) {
			expect(readFileSync(join(root, path), "utf8")).toBe(text);
		}
		expect(plans.map((p) => [p.file, p.edited])).toStrictEqual([
			["SHIP-1-a.md", []],
			["m-0-a.md", []],
			["ship.md", []],
			["docs/guides/doc-4-a.md", []],
		]);
		expect(await store.createWorkflowFile(root, "ship.md", given)).toStrictEqual({
			kind: "exists",
		});
		expect(await store.readDescriptorBytes(root)).toStrictEqual(bytes(DESCRIPTOR));
		expect(await store.readDescriptorBytes(join(root, "nowhere"))).toBeNull();
	});

	it("replaces the descriptor only while it has the revision given", async () => {
		const root = project();
		const store = createFileContentStore();
		const next = bytes(`${DESCRIPTOR}\nAn overview.\n`);
		const plans: WritePlan[] = [];
		expect(
			await store.replaceDescriptor(
				root,
				{ bytes: next, expectedRevision: revisionOf(bytes(DESCRIPTOR)) },
				{
					begin: async (plan) => {
						plans.push(plan);
					},
				},
			),
		).toStrictEqual({ kind: "written", revision: revisionOf(next) });
		expect(plans.map((p) => p.file)).toStrictEqual(["project.md"]);
		expect(readFileSync(join(root, ".shipfr", "project.md"), "utf8")).toBe(
			`${DESCRIPTOR}\nAn overview.\n`,
		);
		expect(
			await store.replaceDescriptor(root, {
				bytes: bytes(DESCRIPTOR),
				expectedRevision: revisionOf(bytes(DESCRIPTOR)),
			}),
		).toStrictEqual({ kind: "stale", currentRevision: revisionOf(next) });
		expect(
			await store.replaceDescriptor(join(root, "nowhere"), {
				bytes: next,
				expectedRevision: revisionOf(next),
			}),
		).toStrictEqual({ kind: "missing" });
	});

	it("creates an import config file once, and replaces it only at the revision given (SHIP-293.5)", async () => {
		const root = project();
		const store = createFileContentStore();
		const text = "---\nschema_version: 1\nsource: bundle\n# kept\n---\nNotes.\n";
		const plans: WritePlan[] = [];
		const journal = {
			begin: async (plan: WritePlan) => {
				plans.push(plan);
			},
		};
		expect(await store.readImportConfig(root, "ops.md")).toStrictEqual({ kind: "missing" });
		expect(
			await store.createImportConfig(root, "ops.md", { bytes: bytes(text) }, journal),
		).toStrictEqual({
			kind: "created",
			revision: revisionOf(bytes(text)),
		});
		const path = join(root, ".shipfr", "imports", "ops.md");
		expect(readFileSync(path, "utf8")).toBe(text);
		expect(await store.createImportConfig(root, "ops.md", { bytes: bytes("other") })).toStrictEqual(
			{
				kind: "exists",
			},
		);
		expect(readFileSync(path, "utf8")).toBe(text);
		const read = await store.readImportConfig(root, "ops.md");
		expect(read.kind === "read" && read.source.revision).toBe(revisionOf(bytes(text)));
		expect(await store.readImportConfigBytes(root, "ops.md")).toStrictEqual(bytes(text));

		const next = bytes(text.replace("---\nNotes", "origin:\n  issues: 1\n---\nNotes"));
		expect(
			await store.replaceImportConfig(
				root,
				"ops.md",
				{ bytes: next, expectedRevision: revisionOf(bytes(text)) },
				journal,
			),
		).toStrictEqual({ kind: "written", revision: revisionOf(next) });
		expect(
			await store.replaceImportConfig(root, "ops.md", {
				bytes: bytes(text),
				expectedRevision: revisionOf(bytes(text)),
			}),
		).toStrictEqual({ kind: "stale", currentRevision: revisionOf(next) });
		expect(readFileSync(path, "utf8")).toBe(new TextDecoder().decode(next));
		expect(plans.map((p) => p.file)).toStrictEqual(["ops.md", "ops.md"]);
		// Only a plain file name inside `.shipfr/imports/`.
		for (const name of ["../project.md", ".hidden.md", "ops.txt"]) {
			expect((await store.readImportConfig(root, name)).kind).toBe("unreadable");
			expect(await store.readImportConfigBytes(root, name)).toBeNull();
		}
	});

	it("sets modification times, skipping files that are gone", async () => {
		const root = project();
		const store = createFileContentStore();
		await store.createIssueFile(root, "SHIP-1-a.md", { bytes: bytes("---\nid: a\n---\n") });
		await store.setModifiedTimes(root, [
			{ path: ".shipfr/issues/SHIP-1-a.md", at: "2026-12-02T20:38:48Z" },
			{ path: ".shipfr/issues/SHIP-2-gone.md", at: "2026-12-02T20:38:48Z" },
		]);
		expect(statSync(join(root, ".shipfr", "issues", "SHIP-1-a.md")).mtime.toISOString()).toBe(
			"2026-12-02T20:38:48.000Z",
		);
		await expect(
			store.setModifiedTimes(root, [{ path: "../outside.md", at: "2026-12-02T20:38:48Z" }]),
		).rejects.toThrow();
	});

	it("removes what a failed run wrote and the folders it made, and keeps a file changed since", async () => {
		const root = project();
		mkdirSync(join(root, "docs"));
		const store = createFileContentStore();
		const one = bytes("---\nid: one\n---\n");
		const two = bytes("---\nid: two\n---\n");
		await store.createIssueFile(root, "SHIP-1-a.md", { bytes: one });
		await store.createIssueFile(root, "SHIP-2-b.md", { bytes: two });
		await store.createDocument(
			root,
			{ mount: "docs", path: "docs/guides/doc-4-a.md" },
			{ bytes: one },
		);
		writeFileSync(join(root, ".shipfr", "issues", "SHIP-2-b.md"), "---\nid: changed\n---\n");
		const kept = await store.discardFiles(
			root,
			[
				{ path: ".shipfr/issues/SHIP-1-a.md", revision: revisionOf(one) },
				{ path: ".shipfr/issues/SHIP-2-b.md", revision: revisionOf(two) },
				{ path: "docs/guides/doc-4-a.md", revision: revisionOf(one) },
				{ path: "docs/guides/doc-5-never-written.md", revision: revisionOf(one) },
			],
			[".shipfr/issues", "docs/guides"],
		);
		expect(kept).toStrictEqual([".shipfr/issues/SHIP-2-b.md", ".shipfr/issues"]);
		expect(existsSync(join(root, ".shipfr", "issues", "SHIP-1-a.md"))).toBe(false);
		expect(readFileSync(join(root, ".shipfr", "issues", "SHIP-2-b.md"), "utf8")).toBe(
			"---\nid: changed\n---\n",
		);
		expect(existsSync(join(root, "docs", "guides"))).toBe(false);
		expect(existsSync(join(root, "docs"))).toBe(true);
	});

	it("goes on past a path it can't take back, and names it", async () => {
		const root = project();
		mkdirSync(join(root, "docs"));
		const store = createFileContentStore();
		const one = bytes("---\nid: one\n---\n");
		await store.createIssueFile(root, "SHIP-1-a.md", { bytes: one });
		await store.createDocument(root, { mount: "docs", path: "docs/a.md" }, { bytes: one });
		const revision = revisionOf(one);
		const kept = await store.discardFiles(
			root,
			[
				{ path: ".shipfr/issues/SHIP-1-a.md", revision },
				{ path: "docs/x\\y.md", revision },
				{ path: "../outside.md", revision },
				{ path: "docs/a.md", revision },
			],
			[".shipfr/issues"],
		);
		expect(kept).toStrictEqual([]);
		expect(existsSync(join(root, ".shipfr", "issues", "SHIP-1-a.md"))).toBe(false);
		expect(existsSync(join(root, "docs", "a.md"))).toBe(false);
	});

	it("says why no document can be made in a folder as making one does, and makes nothing", async () => {
		const root = project();
		mkdirSync(join(root, "docs"));
		writeFileSync(join(root, "docs", "file"), "x");
		const store = createFileContentStore();
		const body = { bytes: bytes("x\n") };
		for (const [path, reason] of [
			["docs/file/a.md", "not_folder"],
			["docs/file/deep/a.md", "not_folder"],
			["docs/new/deep/a.md", null],
			["docs/a.md", null],
		] as const) {
			const target = { mount: "docs", path };
			expect(await store.documentFolder(root, target), path).toBe(reason);
			expect(existsSync(join(root, "docs", "new")), path).toBe(false);
			if (reason !== null) {
				expect(await store.createDocument(root, target, body)).toStrictEqual({
					kind: "refused",
					reason,
				});
			}
		}
	});
});
