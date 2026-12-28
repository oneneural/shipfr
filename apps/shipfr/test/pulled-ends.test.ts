import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
	Envelope,
	ExecutionList,
	ExecutionPost,
	ExecutionResume,
	ExecutionShow,
	IssueContext,
	IssueShow,
	IssueSubmit,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { machine } from "./harness.ts";
import { shareWith } from "./pulled-controls.ts";
import { shipfr } from "./service-harness.ts";

// SHIP-747, ADR 0014's amendment: a real `git pull` brings an end into the file of an attempt that runs here. It runs
// on, for its holder and in every list, until it is ended here; the file is a warning.

type M = ReturnType<typeof machine>;

const FILE = "executions/ATL-43-e1.md";
const PULLED = "2026-12-01T08:00:00Z";

/** A command of dana's at the terminal, with no service running. */
function dana<T>(m: M, cwd: string, ...args: string[]): Envelope<T> {
	const ran = shipfr([...args, "--json"], cwd, m, { SHIPFR_ACTOR: "dana" });
	return JSON.parse(ran.code === 0 ? ran.stdout : ran.stdout || ran.stderr) as Envelope<T>;
}

function data<T>(envelope: Envelope<T>): T {
	if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
	return envelope.data;
}

/** Dana's attempt at ATL-43, with `lines` pulled into the frontmatter of its file. */
function pulled(...lines: string[]) {
	const m = machine();
	const atlas = m.project("atlas");
	data(dana(m, atlas, "project", "add"));
	data(dana(m, atlas, "execution", "start", "ATL-43"));
	const theirs = shareWith(m, atlas);
	theirs.put(FILE, theirs.read(FILE).replace(/\n---\n/, `\n${lines.join("\n")}\n---\n`));
	theirs.pull();
	return { m, atlas, run: <T>(...args: string[]) => data(dana<T>(m, atlas, ...args)) };
}

const isMismatch = (one: { readonly code: string }) => one.code === "execution.state_mismatch";

describe("a pull that ends a running attempt in its file", () => {
	it.each([
		["with both keys", [`ended_at: "${PULLED}"`, "outcome: released"]],
		["with `outcome` alone", ["outcome: submitted"]],
		["with `ended_at` alone", [`ended_at: "${PULLED}"`]],
	])("%s, leaves it running, and its holder reports, resumes and submits", (_, lines) => {
		const { m, atlas, run } = pulled(...lines);

		const listed = run<ExecutionList>("execution", "list", "--live").executions;
		expect(listed).toMatchObject([{ id: "ATL-43-e1", state: "running", ended_at: null }]);
		expect(listed[0]?.diagnostics.filter(isMismatch)).toHaveLength(1);
		const issue = dana<IssueShow>(m, atlas, "issue", "show", "ATL-43");
		expect(data(issue).execution).toMatchObject({ id: "ATL-43-e1", state: "running" });
		expect(issue.ok && issue.meta.warnings.filter(isMismatch)).toHaveLength(1);
		// What a person reads says so too.
		const read = shipfr(["execution", "list", "--live"], atlas, m, { SHIPFR_ACTOR: "dana" });
		expect(read.stdout).toContain("ATL-43-e1");
		expect(`${read.stdout}${read.stderr}`).toContain("execution.state_mismatch");

		expect(run<ExecutionResume>("execution", "resume", "ATL-43-e1").change).toBe("unchanged");
		expect(
			run<ExecutionPost>("execution", "progress", "ATL-43", "--summary", "Half done."),
		).toMatchObject({ opened: false, execution: { id: "ATL-43-e1", state: "running" } });
		const handoff = join(m.folder("texts"), "handoff.md");
		writeFileSync(
			handoff,
			"### Done\n\nHalf.\n\n### Remaining\n\nHalf.\n\n### Next step\n\nGo on.\n",
		);
		run("execution", "handoff", "ATL-43", "--body-file", handoff);
		expect(run<IssueContext>("issue", "context", "ATL-43").markdown).toContain(
			"- Execution: ATL-43-e1, running, dana (cli)",
		);

		const submit = ["issue", "submit", "ATL-43", "--summary", "Done.", "--revision", "abc"];
		expect(run<IssueSubmit>(...submit)).toMatchObject({
			opened: false,
			issue: { status: "review" },
			execution: { id: "ATL-43-e1", state: "submitted" },
			claim: null,
		});
		const shown = run<ExecutionShow>("execution", "show", "ATL-43-e1").execution;
		expect(shown.state).toBe("submitted");
		expect(shown.ended_at).not.toBe(PULLED);
		expect(shown.diagnostics.filter(isMismatch)).toStrictEqual([]);
	});
});
