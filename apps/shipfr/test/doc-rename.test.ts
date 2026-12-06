import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DocLinks, DocRenameResult, Envelope } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { failed, machine, success } from "./harness.ts";
import { startService } from "./service-harness.ts";
import { mcpCall } from "./web-harness.ts";

// ADR 0027, rename with link updates (SHIP-330.6): from the CLI and MCP, every link following, every other byte kept.

type M = ReturnType<typeof machine>;

const SETUP = "# Setup\r\n\r\nSee [intro](intro.md) and [spec](../spec.md).\r\n";
const SPEC =
	"---\ntitle: Spec\nsuperseded_by: docs/guide/setup.md\n---\n\nRead [setup](guide/setup.md#run) first.\nAlso [[setup]] and [[docs/guide/setup.md|the guide]].\n";
const OLD = "Old [setup](../docs/guide/setup.md).\n";

/** A project with `docs` and a read-only `archive` mounted, and an issue linking the guide. */
async function atlas(m: M): Promise<string> {
	const root = m.project("atlas");
	expect((await m.run(["project", "add"], root)).code).toBe(0);
	mkdirSync(join(root, "docs", "guide"), { recursive: true });
	mkdirSync(join(root, "archive"));
	writeFileSync(join(root, "docs", "guide", "setup.md"), SETUP);
	writeFileSync(join(root, "docs", "guide", "intro.md"), "# Intro\n");
	writeFileSync(join(root, "docs", "spec.md"), SPEC);
	writeFileSync(join(root, "archive", "old.md"), OLD);
	expect((await m.run(["doc", "mount", "docs"], root)).code).toBe(0);
	expect((await m.run(["doc", "mount", "archive"], root)).code).toBe(0);
	const descriptor = join(root, ".shipfr", "project.md");
	writeFileSync(
		descriptor,
		readFileSync(descriptor, "utf8").replace(
			"    path: archive\n",
			"    path: archive\n    editable: false\n",
		),
	);
	const created = await m.run(
		[
			"issue",
			"create",
			"--title",
			"Install it",
			"--add-doc",
			"docs/guide/setup.md",
			"--body-file",
			"-",
		],
		root,
		undefined,
		"Follow [setup](docs/guide/setup.md) and [[setup]].\n",
	);
	expect(created.code).toBe(0);
	return root;
}

const file = (root: string, path: string): string => readFileSync(join(root, path), "utf8");

describe("renaming a document", () => {
	it("from the CLI: plans every file and changed line, refuses a stale plan or breaking links, then renames", async () => {
		const m = machine();
		const root = await atlas(m);
		const from = "docs/guide/setup.md";
		const to = "docs/install.md";
		const planned = success<DocRenameResult>(
			await m.run(["doc", "rename", from, to, "--dry-run", "--json"], root),
		);
		const { plan } = planned.data;
		expect(planned.data.change).toBe("planned");
		expect(plan.files.map((entry) => [entry.kind, entry.action])).toStrictEqual([
			["document", "move"],
			["issue", "edit"],
			["document", "edit"],
		]);
		const issuePath = plan.files[1]?.path ?? "";
		expect(issuePath).toMatch(/^\.shipfr\/issues\/ATL-\d+-install-it\.md$/);
		expect(plan.files.map((entry) => entry.path)).toStrictEqual([from, issuePath, "docs/spec.md"]);
		expect(plan.will_break).toStrictEqual([
			{
				path: "archive/old.md",
				line: 1,
				why: "it is in mount `archive`, which says `editable: false`",
			},
		]);
		const human = await m.run(["doc", "rename", from, to, "--dry-run"], root);
		expect(human.code).toBe(0);
		expect(human.stdout).toContain("move  docs/guide/setup.md -> docs/install.md");
		expect(human.stdout).toContain("- Read [setup](guide/setup.md#run) first.");
		expect(human.stdout).toContain("+ Read [setup](install.md#run) first.");
		expect(human.stdout).toContain(`--plan ${plan.digest} --allow-broken`);

		const breaking = failed(
			await m.run(["doc", "rename", from, to, "--plan", plan.digest, "--json"], root),
		);
		expect(breaking.error).toMatchObject({
			code: "invalid_input",
			details: { reason: "will_break" },
		});
		writeFileSync(join(root, "docs", "spec.md"), `${SPEC}More.\n`);
		const stale = failed(
			await m.run(
				["doc", "rename", from, to, "--plan", plan.digest, "--allow-broken", "--json"],
				root,
			),
		);
		expect(stale.error.code).toBe("conflict.stale_revision");
		expect(existsSync(join(root, to))).toBe(false);
		expect(file(root, from)).toBe(SETUP);

		const again = success<DocRenameResult>(
			await m.run(["doc", "rename", from, to, "--dry-run", "--json"], root),
		);
		const renamed = success<DocRenameResult>(
			await m.run(
				["doc", "rename", from, to, "--plan", again.data.plan.digest, "--allow-broken", "--json"],
				root,
			),
		);
		expect(renamed.data).toMatchObject({ change: "renamed", document: { path: to } });
		expect(existsSync(join(root, from))).toBe(false);
		expect(file(root, to)).toBe(
			"# Setup\r\n\r\nSee [intro](guide/intro.md) and [spec](spec.md).\r\n",
		);
		expect(file(root, "docs/spec.md")).toBe(
			`${SPEC}More.\n`
				.replace("superseded_by: docs/guide/setup.md", "superseded_by: docs/install.md")
				.replace("(guide/setup.md#run)", "(install.md#run)")
				.replace("[[setup]]", "[[install]]")
				.replace("[[docs/guide/setup.md|", "[[docs/install.md|"),
		);
		const issue = file(root, issuePath);
		expect(issue).toContain("documents:\n  - docs/install.md\n");
		expect(issue).toContain("Follow [setup](docs/install.md) and [[install]].");
		expect(file(root, "archive/old.md")).toBe(OLD);
		const links = success<DocLinks>(await m.run(["doc", "links", "--problems", "--json"], root));
		expect(links.data.links.map((link) => [link.file, link.target])).toStrictEqual([
			["archive/old.md", "docs/guide/setup.md"],
		]);
	});

	it("from MCP, through the service: a dry run without plan, then applied with its digest", async () => {
		const m = machine();
		const root = await atlas(m);
		await startService(m);
		type Result = { structuredContent: Envelope<DocRenameResult>; isError?: boolean };
		const planned = (await mcpCall(m, root, "doc_rename", {
			from: "docs/guide/setup.md",
			to: "docs/install.md",
		})) as Result;
		if (!planned.structuredContent.ok) throw new Error(JSON.stringify(planned));
		expect(planned.structuredContent.data.change).toBe("planned");
		expect(existsSync(join(root, "docs", "install.md"))).toBe(false);
		const applied = (await mcpCall(m, root, "doc_rename", {
			from: "docs/guide/setup.md",
			to: "docs/install.md",
			plan: planned.structuredContent.data.plan.digest,
			allow_broken: true,
		})) as Result;
		if (!applied.structuredContent.ok) throw new Error(JSON.stringify(applied));
		expect(applied.structuredContent.data.change).toBe("renamed");
		expect(existsSync(join(root, "docs", "guide", "setup.md"))).toBe(false);
		expect(file(root, "docs/spec.md")).toContain("Also [[install]]");
	});
});
