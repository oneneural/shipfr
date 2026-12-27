import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { machine } from "./harness.ts";
import { inJson } from "./tilde.ts";

// ADR 0031 ("Without planning records, offline"): a project without epics reads and writes as before. Each command's
// `--json` on the Atlas fixture is compared with what ShipFR printed before epics existed (recorded from main at
// 3b6cf50), parsed and printed again: a key added to an issue without an epic, a changed value or a changed order shows
// here, a change of whitespace doesn't. Only the machine's folder and the files' modification times differ from run to
// run, and are replaced. The CLI only: MCP and HTTP answer from the same core results. SHIPFR_GOLDEN_UPDATE=1 records
// them again. Since then, by decision: a sub-issue's `issue list` row carries its `parent_uid` (SHIP-337.11, call 4-A),
// so the web can filter by parent as `issue list --parent` does; and the row of an issue that waits on others names them
// in `waits_on` (SHIP-433.3).

const GOLDEN = fileURLToPath(new URL("./fixtures/golden/no-epics/", import.meta.url));

/** The commands, in order, with the name of their golden file; later ones see what earlier ones wrote. */
const COMMANDS: readonly (readonly [string, readonly string[]])[] = [
	["project-show", ["project", "show"]],
	["issue-list", ["issue", "list"]],
	["issue-show", ["issue", "show", "ATL-42"]],
	["issue-ready", ["issue", "ready"]],
	["context", ["context", "ATL-42"]],
	["milestone-list", ["milestone", "list"]],
	["issue-create-child", ["issue", "create", "--title", "Send the code", "--parent", "ATL-42"]],
	["issue-show-child", ["issue", "show", "ATL-42.1"]],
	["issue-edit", ["issue", "edit", "ATL-9", "--priority", "low"]],
	["issue-list-after", ["issue", "list"]],
];

/**
 * The output with the machine's folder and every modification time replaced, pretty-printed for review. A path under that
 * folder is written with `/`, as the golden files have it, on Windows too.
 */
function normalized(stdout: string, root: string): string {
	const text = stdout
		.replaceAll(inJson(root), "<root>")
		.replace(/<root>[^"]*/g, (path) => path.replaceAll(inJson(sep), "/"));
	const value = JSON.parse(text) as unknown;
	const walk = (node: unknown): unknown => {
		if (Array.isArray(node)) return node.map(walk);
		if (node === null || typeof node !== "object") return node;
		return Object.fromEntries(
			Object.entries(node).map(([key, child]) => [
				key,
				key === "updated_at" && typeof child === "string" ? "<mtime>" : walk(child),
			]),
		);
	};
	return `${JSON.stringify(walk(value), null, "\t")}\n`;
}

describe("a project without epics (ADR 0031)", () => {
	it("prints the same --json as before epics", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect((await m.run(["project", "add"], atlas)).code).toBe(0);
		const update = process.env.SHIPFR_GOLDEN_UPDATE === "1";
		if (update) mkdirSync(GOLDEN, { recursive: true });
		for (const [name, args] of COMMANDS) {
			const run = await m.run([...args, "--json"], atlas);
			expect(run.code, `${args.join(" ")}: ${run.stderr}`).toBe(0);
			const got = normalized(run.stdout, m.root);
			const file = join(GOLDEN, `${name}.json`);
			if (update) writeFileSync(file, got);
			else expect(got, `shipfr ${args.join(" ")} --json`).toBe(readFileSync(file, "utf8"));
		}
		// The bundle, too: an issue without an epic carries no new slot.
		const bundle = join(m.root, "atlas.jsonl");
		expect((await m.run(["export", "bundle", "--output", bundle], atlas)).code).toBe(0);
		const lines = `${readFileSync(bundle, "utf8")
			.split("\n")
			.filter((line) => line !== "")
			.map((line) => normalized(line, m.root).replace(/\n\t*/g, "").replace(/\t/g, ""))
			.join("\n")}\n`;
		const file = join(GOLDEN, "export-bundle.jsonl");
		if (update) writeFileSync(file, lines);
		else expect(lines).toBe(readFileSync(file, "utf8"));
	});
});
