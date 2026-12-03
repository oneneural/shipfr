import { mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { revisionOf } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { createFileContentStore } from "../src/index.ts";
import { snapshot, tempFolder } from "./temp.ts";

// SHIP-271.4, ADR 0012: workflow files are read as data, never through a link, and `workflow use` changes only the
// descriptor's `workflow` value.

const DESCRIPTOR =
	'---\nschema_version: 1\nuid: "019b3fa1-2ce8-7000-8000-000000000001"\nkey: "ATL"\nname: "Atlas" # ours\n---\n\nOverview.\n';
const WORKFLOW = "---\nschema_version: 1\nname: Delivery\nhooks:\n  after: rm -rf /\n---\n";

function project(): string {
	const root = tempFolder();
	mkdirSync(join(root, ".shipfr", "workflows"), { recursive: true });
	writeFileSync(join(root, ".shipfr", "project.md"), DESCRIPTOR);
	writeFileSync(join(root, ".shipfr", "workflows", "delivery.md"), WORKFLOW);
	return root;
}

const revision = (text: string): string => revisionOf(new TextEncoder().encode(text));

describe("readWorkflowFile", () => {
	it("reads the file with its revision and changes nothing", async () => {
		const root = project();
		const before = snapshot(root);
		const read = await createFileContentStore().readWorkflowFile(root, "delivery.md");
		expect(read.kind).toBe("read");
		if (read.kind !== "read" || !read.source.ok) throw new Error("expected a parsed file");
		expect(read.source.revision).toBe(revision(WORKFLOW));
		expect(read.source.data.name).toBe("Delivery");
		expect(snapshot(root)).toStrictEqual(before);
	});

	it("is missing when absent, and unreadable for a link, a folder or a name that isn't <name>.md", async () => {
		const root = project();
		const folder = join(root, ".shipfr", "workflows");
		symlinkSync(join(folder, "delivery.md"), join(folder, "linked.md"));
		mkdirSync(join(folder, "dir.md"));
		const store = createFileContentStore();
		expect(await store.readWorkflowFile(root, "gone.md")).toStrictEqual({ kind: "missing" });
		expect((await store.readWorkflowFile(root, "linked.md")).kind).toBe("unreadable");
		expect((await store.readWorkflowFile(root, "dir.md")).kind).toBe("unreadable");
		expect((await store.readWorkflowFile(root, "../project.md")).kind).toBe("unreadable");
		expect((await store.readWorkflowFile(root, ".hidden.md")).kind).toBe("unreadable");
	});
});

describe("editDescriptorFields", () => {
	it("inserts a missing workflow key before the closing ---, then replaces only its value", async () => {
		const root = project();
		const path = join(root, ".shipfr", "project.md");
		const store = createFileContentStore();
		const inserted = await store.editDescriptorFields(root, {
			fields: [{ key: "workflow", value: "software" }],
			expectedRevision: revision(DESCRIPTOR),
		});
		const after = readFileSync(path, "utf8");
		expect(after).toBe(DESCRIPTOR.replace("\n---\n", "\nworkflow: software\n---\n"));
		expect(inserted).toStrictEqual({ kind: "written", revision: revision(after) });
		const replaced = await store.editDescriptorFields(root, {
			fields: [{ key: "workflow", value: "delivery.md" }],
			expectedRevision: revision(after),
		});
		expect(replaced.kind).toBe("written");
		expect(readFileSync(path, "utf8")).toBe(
			DESCRIPTOR.replace("\n---\n", "\nworkflow: delivery.md\n---\n"),
		);
		expect(readdirSync(join(root, ".shipfr")).sort()).toStrictEqual(["project.md", "workflows"]);
	});

	it("writes nothing when the value is already there, or when the descriptor changed", async () => {
		const root = project();
		const path = join(root, ".shipfr", "project.md");
		const text = DESCRIPTOR.replace("\n---\n", "\nworkflow: software\n---\n");
		writeFileSync(path, text);
		const before = snapshot(root);
		const store = createFileContentStore();
		expect(
			await store.editDescriptorFields(root, {
				fields: [{ key: "workflow", value: "software" }],
				expectedRevision: revision(text),
			}),
		).toStrictEqual({ kind: "unchanged" });
		expect(
			await store.editDescriptorFields(root, {
				fields: [{ key: "workflow", value: "simple" }],
				expectedRevision: "sha256:0000",
			}),
		).toMatchObject({ kind: "stale" });
		expect(snapshot(root)).toStrictEqual(before);
		expect(
			await store.editDescriptorFields(tempFolder(), {
				fields: [{ key: "workflow", value: "simple" }],
				expectedRevision: "x",
			}),
		).toStrictEqual({ kind: "missing" });
	});
});
