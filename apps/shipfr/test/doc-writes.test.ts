import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmdirSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { DocList, DocShow, DocWriteResult, Envelope } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { failed, machine, success } from "./harness.ts";
import { startService } from "./service-harness.ts";
import { mcpCall } from "./web-harness.ts";

// ADR 0017, SHIP-282.7: documents and decision records written from the CLI and MCP, inside writable mounts only,
// guarded by the revision read, the same in a project of its own (a notes folder shaped as a home project: `docs`
// and `decisions` mounts) and in a project beside its code.

type M = ReturnType<typeof machine>;

/** A project of its own with ADR 0016's two mounts; `decisions` has no folder yet. */
async function notes(m: M): Promise<string> {
	const root = m.folder("ShipFR/notes");
	expect((await m.run(["project", "add", "--init", "--key", "NOTE"], root)).code).toBe(0);
	mkdirSync(join(root, "docs"));
	mkdirSync(join(root, "decisions"));
	expect((await m.run(["doc", "mount", "docs"], root)).code).toBe(0);
	expect((await m.run(["doc", "mount", "decisions"], root)).code).toBe(0);
	rmdirSync(join(root, "decisions"));
	return root;
}

describe("writing documents from the CLI", () => {
	it("creates, numbers, shows by ID, filters and updates records, in a project of its own", async () => {
		const m = machine();
		const root = await notes(m);

		const guide = success<DocWriteResult>(
			await m.run(
				["doc", "create", "docs/guides/setup.md", "--body-file", "-", "--json"],
				root,
				undefined,
				"# Setup\n\nRun it.\n",
			),
		);
		expect(guide.data).toMatchObject({
			change: "created",
			document: { path: "docs/guides/setup.md", mount: "docs", title: "Setup" },
		});
		expect(readFileSync(join(root, "docs", "guides", "setup.md"), "utf8")).toBe(
			"# Setup\n\nRun it.\n",
		);

		const first = success<DocWriteResult>(
			await m.run(
				[
					"doc",
					"create",
					"decisions",
					"--series",
					"decision",
					"--title",
					"Keep notes in Markdown",
					"--json",
				],
				root,
			),
		);
		const path = "decisions/decision-1-keep-notes-in-markdown.md";
		expect(first.data.document).toMatchObject({ path, id: "decision-1", status: "proposed" });
		const text = readFileSync(join(root, path), "utf8");
		expect(text).toMatch(
			/^---\nid: decision-1\ntitle: "Keep notes in Markdown"\ndate: "\d{4}-\d{2}-\d{2}"\nstatus: proposed\n---\n$/,
		);
		const second = success<DocWriteResult>(
			await m.run(
				[
					"doc",
					"create",
					"decisions",
					"--series",
					"decision",
					"--title",
					"Back up nightly",
					"--json",
				],
				root,
			),
		);
		expect(second.data.document.id).toBe("decision-2");

		const shown = success<DocShow>(await m.run(["doc", "show", "decision-1", "--json"], root));
		expect(shown.data.document.path).toBe(path);
		const human = await m.run(["doc", "show", "decision-2"], root);
		expect(human.stdout).toMatch(/ID\s+decision-2/);

		const accepted = await m.run(["doc", "update", "decision-1", "--status", "accepted"], root);
		expect(accepted).toMatchObject({ code: 0, stderr: "" });
		expect(accepted.stdout).toContain(`Updated ${path}.`);
		expect(readFileSync(join(root, path), "utf8")).toBe(
			text.replace("status: proposed", "status: accepted"),
		);

		const proposed = success<DocList>(
			await m.run(["doc", "list", "--series", "decision", "--status", "proposed", "--json"], root),
		);
		expect(proposed.data.documents.map((d) => [d.id, d.status])).toStrictEqual([
			["decision-2", "proposed"],
		]);
		const listed = await m.run(["doc", "list", "--series", "decision"], root);
		expect(listed.stdout).toMatch(/decision-1\s+accepted\s+Keep notes in Markdown/);
	});

	it("refuses unsafe paths and stale revisions, writing nothing", async () => {
		const m = machine();
		const root = await notes(m);
		const outside = m.folder("elsewhere");
		symlinkSync(outside, join(root, "docs", "away"));
		const refusals: [string[], string][] = [
			[["doc", "create", "../x.md"], "path_form"],
			[["doc", "create", "notes/x.md"], "outside_mount"],
			[["doc", "create", "docs/.private/x.md"], "excluded"],
			[["doc", "create", ".shipfr/issues/x.md"], "excluded"],
			[["doc", "create", "docs/away/x.md"], "outside_mount"],
		];
		for (const [args, reason] of refusals) {
			const run = await m.run([...args, "--json"], root);
			expect(run.code, args.join(" ")).toBe(2);
			expect(failed(run).error.details?.reason, args.join(" ")).toBe(reason);
		}
		expect(readdirSync(outside)).toStrictEqual([]);
		expect(existsSync(join(root, "notes"))).toBe(false);

		writeFileSync(join(root, "docs", "plan.md"), "# Plan\n\nFirst.\n");
		const exists = await m.run(["doc", "create", "docs/plan.md", "--json"], root);
		expect(exists.code).toBe(4);
		expect(failed(exists).error.code).toBe("conflict.document_exists");

		const read = success<DocShow>(await m.run(["doc", "show", "docs/plan.md", "--json"], root));
		writeFileSync(join(root, "docs", "plan.md"), "# Plan\n\nChanged in an editor.\n");
		const stale = await m.run(
			[
				"doc",
				"update",
				"docs/plan.md",
				"--expected-revision",
				read.data.document.revision,
				"--body-file",
				"-",
				"--json",
			],
			root,
			undefined,
			"# Plan\n\nMine.\n",
		);
		expect(stale.code).toBe(4);
		expect(failed(stale).error.code).toBe("conflict.stale_revision");
		expect(readFileSync(join(root, "docs", "plan.md"), "utf8")).toBe(
			"# Plan\n\nChanged in an editor.\n",
		);
	});

	it("reports a duplicate record ID with both paths", async () => {
		const m = machine();
		const root = await notes(m);
		expect(
			(await m.run(["doc", "create", "decisions", "--series", "decision", "--title", "One"], root))
				.code,
		).toBe(0);
		const [name] = readdirSync(join(root, "decisions"));
		writeFileSync(
			join(root, "docs", "copy.md"),
			readFileSync(join(root, "decisions", name as string)),
		);
		const run = await m.run(["doc", "show", "decision-1", "--json"], root);
		expect(run.code).toBe(3);
		expect(failed(run).error.details).toStrictEqual({
			id: "decision-1",
			reason: "duplicate",
			paths: [`decisions/${name}`, "docs/copy.md"],
		});
	});
});

describe("writing documents over MCP", () => {
	it("creates, lists and updates records beside the code, with the revision required", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect((await m.run(["project", "add"], atlas)).code).toBe(0);
		mkdirSync(join(atlas, "docs"));
		expect((await m.run(["doc", "mount", "docs"], atlas)).code).toBe(0);
		await startService(m);
		type Result = { structuredContent: Envelope<DocWriteResult>; isError?: boolean };

		const created = (await mcpCall(m, atlas, "doc_create", {
			path: "docs/decisions",
			series: "decision",
			title: "Plan trips offline",
			body: "## Context\n\nTravellers lose signal.\n",
		})) as Result;
		if (!created.structuredContent.ok) throw new Error(JSON.stringify(created));
		const document = created.structuredContent.data.document;
		expect(document).toMatchObject({
			path: "docs/decisions/decision-1-plan-trips-offline.md",
			id: "decision-1",
			status: "proposed",
		});

		const listed = (await mcpCall(m, atlas, "doc_list", {
			series: "decision",
			status: "proposed",
		})) as {
			structuredContent: Envelope<DocList>;
		};
		if (!listed.structuredContent.ok) throw new Error(JSON.stringify(listed));
		expect(listed.structuredContent.data.documents.map((d) => d.id)).toStrictEqual(["decision-1"]);

		const missing = (await mcpCall(m, atlas, "doc_update", {
			path: "decision-1",
			status: "accepted",
		})) as Result;
		expect(missing.isError).toBe(true);

		const updated = (await mcpCall(m, atlas, "doc_update", {
			path: "decision-1",
			expected_revision: document.revision,
			status: "accepted",
		})) as Result;
		if (!updated.structuredContent.ok) throw new Error(JSON.stringify(updated));
		expect(updated.structuredContent.data.document.status).toBe("accepted");

		const stale = (await mcpCall(m, atlas, "doc_update", {
			path: "decision-1",
			expected_revision: document.revision,
			body: "Mine.\n",
		})) as Result;
		expect(stale.structuredContent.ok).toBe(false);
		if (!stale.structuredContent.ok) {
			expect(stale.structuredContent.error.code).toBe("conflict.stale_revision");
		}
		expect(readFileSync(join(atlas, document.path), "utf8")).toContain("Travellers lose signal.");
	});
});
