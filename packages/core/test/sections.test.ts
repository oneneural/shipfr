import { createHash } from "node:crypto";
import type {
	ClaimHolder,
	EditIssueInput,
	IssueEdit,
	Outcome,
	SectionEditInput,
	ShipfrError,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { createShipfr } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
} from "./memory-ports.ts";

// SHIP-282.8, ADR 0017 (Issue body sections): plans, notes and summaries as `##` sections of the body.

const ROOT = "/dev/atlas";
const FILE = "ATL-1-one.md";
const decoder = new TextDecoder();
const AGENT: ClaimHolder = {
	token: "a".repeat(43),
	actor: "agent-a",
	via: "mcp claude-code",
	agent: "ship-cl",
};

const BODY = [
	"## Description",
	"",
	"Share it.",
	"",
	"## Acceptance criteria",
	"",
	"- [ ] AC-1 Opens.",
	"",
	"## Implementation Plan",
	"",
	"Old plan.",
	"",
	"### Open points",
	"",
	"None.",
	"",
	"## Implementation Notes",
	"",
	"2026-11-28 dana: Started.",
	"",
	"## Tail",
	"",
	"Last.",
	"",
].join("\n");

function withBody(body: string): string {
	return issueText(1).replace("\nBody of 1.\n", `\n${body}`);
}

function atlas(text = withBody(BODY)) {
	const content = new MemoryContent()
		.descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas"))
		.issue(ROOT, FILE, text);
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	const api = createShipfr(ports);
	return {
		ports,
		claim: (holder: ClaimHolder) => api.claimIssue({ scope: { cwd: ROOT }, ref: "ATL-1", holder }),
		text: (): string => decoder.decode(content.issueBytes(ROOT, FILE)),
		show: () => api.showIssue({ scope: { cwd: ROOT }, ref: "ATL-1" }),
		edit: (input: Omit<EditIssueInput, "scope" | "ref">): Promise<Outcome<IssueEdit>> =>
			api.editIssue({ scope: { cwd: ROOT }, ref: "ATL-1", ...input }),
		/** A set names the revision it read (ADR 0035): the issue's as it is now, unless `more` gives one. */
		section: async (
			section: SectionEditInput,
			more: Omit<EditIssueInput, "scope" | "ref" | "section"> = { actor: "dana" },
		): Promise<Outcome<IssueEdit>> => {
			const shown =
				section.mode === "set" && more.expected_revision === undefined
					? await api.showIssue({ scope: { cwd: ROOT }, ref: "ATL-1" })
					: null;
			const read =
				shown?.ok === true && shown.value.issue.revision !== null
					? shown.value.issue.revision
					: null;
			return api.editIssue({
				scope: { cwd: ROOT },
				ref: "ATL-1",
				section,
				...(read === null ? {} : { expected_revision: read }),
				...more,
			});
		},
		/** The edit as sent, with no revision added. */
		blind: (section: SectionEditInput): Promise<Outcome<IssueEdit>> =>
			api.editIssue({ scope: { cwd: ROOT }, ref: "ATL-1", section, actor: "dana" }),
	};
}

/** A plan text's revision by ADR 0026's rule, worked out here independently of the code under test. */
function sha(text: string): string {
	return `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
}

function ok<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(`${outcome.error.code}: ${outcome.error.message}`);
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error("expected a failure");
	return outcome.error;
}

describe("issue sections: append", () => {
	it("appends a dated, attributed entry to Backlog.md's notes by the short name, and no other byte changes", async () => {
		const shipfr = atlas();
		const before = shipfr.text();
		const result = ok(
			await shipfr.section({ name: "notes", mode: "append", text: "Built it.\n\nAll green.\n\n" }),
		);
		const entry = "2026-11-29 dana: Built it.\n\nAll green.";
		expect(shipfr.text()).toBe(
			before.replace("2026-11-28 dana: Started.\n", `2026-11-28 dana: Started.\n\n${entry}\n`),
		);
		expect(result.change).toBe("replaced");
		expect(result.changes.map((change) => change.field)).toEqual(["body"]);
		expect(result.section).toEqual({
			section: "Implementation Notes",
			mode: "append",
			created: false,
			entry,
			line: 27,
			plan_revision: sha("Old plan.\n\n### Open points\n\nNone."),
		});
		expect(shipfr.text().split("\n")[26]).toBe("## Implementation Notes");
	});

	it("trims blank lines before the text, so the entry starts on its date line", async () => {
		const shipfr = atlas();
		ok(await shipfr.section({ name: "Tail", mode: "append", text: "\n  \nFirst.\n" }));
		expect(shipfr.text()).toContain("Last.\n\n2026-11-29 dana: First.\n");
	});

	it("names the session's agent profile, else the holder's actor", async () => {
		const shipfr = atlas();
		ok(await shipfr.section({ name: "Tail", mode: "append", text: "x" }, { holder: AGENT }));
		expect(shipfr.text()).toContain("Last.\n\n2026-11-29 ship-cl: x\n");
		const { agent: _agent, ...plain } = AGENT;
		ok(await shipfr.section({ name: "Tail", mode: "append", text: "y" }, { holder: plain }));
		expect(shipfr.text()).toContain("2026-11-29 ship-cl: x\n\n2026-11-29 agent-a: y\n");
	});

	it("creates a missing section at the end of the body", async () => {
		const shipfr = atlas(withBody("Intro.\n"));
		const result = ok(await shipfr.section({ name: "summary", mode: "append", text: "Done." }));
		expect(shipfr.text().endsWith("\nIntro.\n\n## Summary\n\n2026-11-29 dana: Done.\n")).toBe(true);
		expect(result.section).toMatchObject({ section: "Summary", created: true });
	});

	it("writes an inherited name as a section of its own: only the table's names are short (ADR 0037 C7)", async () => {
		for (const name of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
			const shipfr = atlas(withBody("Intro.\n"));
			const result = ok(await shipfr.section({ name, mode: "append", text: "Kept." }));
			expect(shipfr.text().endsWith(`\nIntro.\n\n## ${name}\n\n2026-11-29 dana: Kept.\n`)).toBe(
				true,
			);
			expect(result.section).toMatchObject({ section: name, created: true });
		}
	});

	it("applies to the file as it is without a revision, and checks one when given", async () => {
		const shipfr = atlas();
		const stale = error(
			await shipfr.section(
				{ name: "notes", mode: "append", text: "x" },
				{ actor: "dana", expected_revision: `sha256:${"0".repeat(64)}` },
			),
		);
		expect(stale.code).toBe("conflict.stale_revision");
		ok(await shipfr.section({ name: "notes", mode: "append", text: "x" }));
	});

	it("needs someone to name", async () => {
		const shipfr = atlas();
		const refused = error(await shipfr.section({ name: "notes", mode: "append", text: "x" }, {}));
		expect(refused).toMatchObject({ code: "invalid_input", details: { field: "actor" } });
	});

	it("is written once with an idempotency key", async () => {
		const shipfr = atlas();
		const ask = { name: "notes", mode: "append", text: "Once." } as const;
		const first = ok(await shipfr.section(ask, { actor: "dana", idempotency_key: "note-1" }));
		const again = await shipfr.section(ask, { actor: "dana", idempotency_key: "note-1" });
		expect(ok(again)).toEqual(first);
		expect(again.ok && again.warnings.map((w) => w.code)).toContain("idempotency.replayed");
		expect(shipfr.text().match(/Once\./g)).toHaveLength(1);
	});
});

describe("issue sections: set", () => {
	it("replaces only the section's lines, keeping the heading and every other byte", async () => {
		const shipfr = atlas();
		const before = shipfr.text();
		const result = ok(
			await shipfr.section({
				name: "plan",
				mode: "set",
				text: "New plan.\n\n### Steps\n\n1. One\n",
			}),
		);
		expect(shipfr.text()).toBe(
			before.replace(
				"Old plan.\n\n### Open points\n\nNone.\n",
				"New plan.\n\n### Steps\n\n1. One\n",
			),
		);
		expect(result.section).toMatchObject({
			section: "Implementation Plan",
			mode: "set",
			entry: null,
		});
	});

	it("writes nothing when the section already has the text", async () => {
		const shipfr = atlas();
		const result = ok(
			await shipfr.section({ name: "Tail", mode: "set", text: "Last." }, { actor: "dana" }),
		);
		expect(result.change).toBe("unchanged");
	});

	it("keeps CRLF line breaks", async () => {
		const shipfr = atlas(withBody(BODY).replace(/\n/g, "\r\n"));
		ok(await shipfr.section({ name: "Tail", mode: "set", text: "One\nTwo" }));
		expect(shipfr.text().endsWith("## Tail\r\n\r\nOne\r\nTwo\r\n")).toBe(true);
		expect(shipfr.text().includes("\n") && !/[^\r]\n/.test(shipfr.text())).toBe(true);
	});

	it("leaves every line it doesn't change as it was, ending and all (SHIP-429)", async () => {
		const mixed = withBody(BODY)
			.replace("Old plan.\n\n### Open", "Old plan.\r\n\n### Open")
			.replace("None.\n\n## Impl", "None.\n\n\t\n\n## Impl");
		const shipfr = atlas(mixed);
		ok(
			await shipfr.section({
				name: "plan",
				mode: "set",
				text: "Old plan.\n\n### Open points\n\nOne.\n",
			}),
		);
		expect(shipfr.text()).toBe(mixed.replace("None.", "One."));
	});

	it("is open on an issue someone holds", async () => {
		const shipfr = atlas();
		ok(await shipfr.claim(AGENT));
		ok(await shipfr.section({ name: "Tail", mode: "set", text: "Anyone." }, { actor: "bob" }));
		expect(shipfr.text()).toContain("## Tail\n\nAnyone.\n");
	});
});

describe("issue sections: refusals", () => {
	const cases: readonly [string, SectionEditInput, Record<string, unknown>][] = [
		[
			"the acceptance criteria",
			{ name: "Acceptance Criteria", mode: "set", text: "x" },
			{ reason: "criteria_section" },
		],
		[
			"the Definition of Done",
			{ name: "definition of done", mode: "append", text: "x" },
			{ reason: "criteria_section" },
		],
		[
			"a name with a line break",
			{ name: "a\nb", mode: "set", text: "x" },
			{ field: "section.name" },
		],
		["a name with #", { name: "#notes", mode: "set", text: "x" }, { field: "section.name" }],
		["an empty name", { name: "  ", mode: "set", text: "x" }, { field: "section.name" }],
		["empty text", { name: "notes", mode: "append", text: "\n\n" }, { reason: "empty" }],
		[
			"a heading after blank lines, by its line in the text as given",
			{ name: "plan", mode: "set", text: "\n \r\na\n## B\n" },
			{ field: "section.text", reason: "heading_in_text", line: 4 },
		],
		[
			"a level-2 heading in the text",
			{ name: "plan", mode: "set", text: "a\n## B\n" },
			{ reason: "heading_in_text", line: 2 },
		],
		[
			"a fence left open",
			{ name: "plan", mode: "set", text: "```\ncode\n" },
			{ reason: "unclosed_fence", line: 1 },
		],
		[
			"another mode",
			{ name: "plan", mode: "prepend" as "set", text: "x" },
			{ field: "section.mode" },
		],
	];
	for (const [what, ask, details] of cases) {
		it(`refuses ${what}, writing nothing`, async () => {
			const shipfr = atlas();
			const before = shipfr.text();
			const refused = error(await shipfr.section(ask));
			expect(refused.code).toBe("invalid_input");
			expect(refused.details).toMatchObject(details);
			expect(shipfr.text()).toBe(before);
		});
	}

	it("refuses a set without the revision read, writing nothing, and lets an append through (ADR 0035)", async () => {
		const shipfr = atlas();
		const before = shipfr.text();
		const refused = error(await shipfr.blind({ name: "plan", mode: "set", text: "Blind." }));
		expect(refused).toMatchObject({
			code: "invalid_input",
			details: { field: "expected_revision", reason: "revision_required" },
			hint: "Run `shipfr issue show ATL-1` and send its revision as expected_revision (--expected-revision in the CLI).",
		});
		expect(shipfr.text()).toBe(before);
		ok(await shipfr.blind({ name: "notes", mode: "append", text: "Seen." }));
	});

	it("refuses a section write with a new body", async () => {
		const shipfr = atlas();
		const refused = error(
			await shipfr.section({ name: "plan", mode: "set", text: "x" }, { actor: "dana", body: "y" }),
		);
		expect(refused).toMatchObject({ code: "invalid_input", details: { field: "section" } });
	});
});

describe("the plan's revision (ADR 0026, SHIP-329.1)", () => {
	const OLD = sha("Old plan.\n\n### Open points\n\nNone.");

	it("issue show gives the plan's revision, its heading and its file line", async () => {
		const shipfr = atlas();
		const { issue } = ok(await shipfr.show());
		const line = shipfr.text().split("\n").indexOf("## Implementation Plan") + 1;
		expect(issue.plan).toEqual({ revision: OLD, section: "Implementation Plan", line });
	});

	it("a plan write returns the new revision, which issue show then agrees with", async () => {
		const shipfr = atlas();
		const { issue } = ok(await shipfr.show());
		const result = ok(
			await shipfr.section(
				{ name: "plan", mode: "set", text: "New plan.\n" },
				{ actor: "dana", expected_revision: issue.revision ?? "" },
			),
		);
		expect(result.section?.plan_revision).toBe(sha("New plan."));
		expect(ok(await shipfr.show()).issue.plan?.revision).toBe(sha("New plan."));
		const appended = ok(await shipfr.section({ name: "plan", mode: "append", text: "Step two." }));
		expect(appended.section?.plan_revision).toBe(sha("New plan.\n\n2026-11-29 dana: Step two."));
	});

	it("a write to another section returns the plan's revision unchanged", async () => {
		const shipfr = atlas();
		const result = ok(await shipfr.section({ name: "Tail", mode: "append", text: "More." }));
		expect(result.section?.plan_revision).toBe(OLD);
	});

	it("is null with no plan, and a first plan write creates one", async () => {
		const shipfr = atlas(withBody("## Description\n\nShare it.\n"));
		expect(ok(await shipfr.show()).issue.plan).toBeNull();
		const notes = ok(await shipfr.section({ name: "notes", mode: "append", text: "Hi." }));
		expect(notes.section?.plan_revision).toBeNull();
		const result = ok(await shipfr.section({ name: "plan", mode: "append", text: "Do it." }));
		expect(result.section?.plan_revision).toBe(sha("2026-11-29 dana: Do it."));
		expect(ok(await shipfr.show()).issue.plan?.section).toBe("Plan");
	});

	it("keeps the revision when the file's line endings are CRLF", async () => {
		const shipfr = atlas(withBody(BODY).replaceAll("\n", "\r\n"));
		expect(ok(await shipfr.show()).issue.plan?.revision).toBe(OLD);
	});
});

// SHIP-541: an entry's text keeps its block, whatever its first line is.
describe("issue sections: an entry whose text starts with a block", () => {
	const NOTES_ABOVE = [
		"## Notes",
		"",
		"## Acceptance criteria",
		"",
		"- [ ] AC-1 The export keeps every row",
		"- [ ] AC-2 The import works",
		"",
		"## Summary",
		"",
		"Kept.",
		"",
	].join("\n");
	const texts: readonly [string, string][] = [
		["a fence", "```bash\npnpm test\n```"],
		["a tilde fence", "~~~\npnpm test\n~~~"],
		["a heading", "### Result\n\nGreen."],
		["a list", "- one\n- two"],
		["a numbered list", "1. one\n2. two"],
		["a quote", "> said\n> so"],
		["a table", "| a | b |\n| --- | --- |\n| 1 | 2 |"],
		["indented code", "    pnpm test\n    pnpm build"],
	];
	for (const [what, text] of texts) {
		it(`puts the date on a line of its own before ${what}, and hides nothing`, async () => {
			const shipfr = atlas(withBody(NOTES_ABOVE));
			const before = shipfr.text();
			const result = ok(await shipfr.section({ name: "notes", mode: "append", text: `${text}\n` }));
			const entry = `2026-11-29 dana:\n\n${text}`;
			expect(result.section).toMatchObject({ section: "Notes", created: false, entry });
			expect(shipfr.text()).toBe(before.replace("## Notes\n\n", `## Notes\n\n${entry}\n\n`));
			const { issue } = ok(await shipfr.show());
			expect(issue.criteria?.acceptance_criteria).toMatchObject({ checked: 0, total: 2 });
		});
	}

	it("keeps CRLF line breaks", async () => {
		const shipfr = atlas(withBody(NOTES_ABOVE).replaceAll("\n", "\r\n"));
		ok(await shipfr.section({ name: "notes", mode: "append", text: "```\nx\n```" }));
		expect(shipfr.text()).toContain(
			"## Notes\r\n\r\n2026-11-29 dana:\r\n\r\n```\r\nx\r\n```\r\n\r\n## Acc",
		);
		expect(/[^\r]\n/.test(shipfr.text())).toBe(false);
	});

	it("is written once with an idempotency key", async () => {
		const shipfr = atlas(withBody(NOTES_ABOVE));
		const ask = { name: "notes", mode: "append", text: "```\nonce\n```" } as const;
		const first = ok(await shipfr.section(ask, { actor: "dana", idempotency_key: "note-1" }));
		expect(ok(await shipfr.section(ask, { actor: "dana", idempotency_key: "note-1" }))).toEqual(
			first,
		);
		expect(shipfr.text().match(/once/g)).toHaveLength(1);
	});

	it("writes other text as before: the date in front of it, a later fence as it is", async () => {
		const shipfr = atlas(withBody(NOTES_ABOVE));
		const text = "Ran:\n```bash\npnpm test\n```";
		const before = shipfr.text();
		ok(await shipfr.section({ name: "notes", mode: "append", text }));
		expect(shipfr.text()).toBe(
			before.replace("## Notes\n\n", `## Notes\n\n2026-11-29 dana: ${text}\n\n`),
		);
	});

	it("sets a text as it is, with no date", async () => {
		const shipfr = atlas(withBody(NOTES_ABOVE));
		ok(await shipfr.section({ name: "notes", mode: "set", text: "```\nx\n```" }));
		expect(shipfr.text()).toContain("## Notes\n\n```\nx\n```\n\n## Acceptance criteria\n");
	});

	it("checks the lines as they will be written, and names the line of the text given", async () => {
		const shipfr = atlas(withBody(NOTES_ABOVE));
		const before = shipfr.text();
		const append = async (text: string) =>
			error(await shipfr.section({ name: "notes", mode: "append", text })).details;
		expect(await append("```\ncode")).toMatchObject({ reason: "unclosed_fence", line: 1 });
		expect(await append("- one\n\n## Two")).toMatchObject({ reason: "heading_in_text", line: 3 });
		// Code in a line opens no block behind the date, so the ``` that follows it does.
		expect(await append("```sh `x`\ncode\n```")).toMatchObject({
			reason: "unclosed_fence",
			line: 3,
		});
		expect(shipfr.text()).toBe(before);
		ok(await shipfr.section({ name: "notes", mode: "append", text: "```pnpm test``` passes" }));
		expect(ok(await shipfr.show()).issue.criteria?.acceptance_criteria.total).toBe(2);
	});
});

// SHIP-541: a section that holds a code block that never closes runs to the end of the file.
describe("issue sections: a code block that is never closed", () => {
	const OPEN = [
		"## Implementation Plan",
		"",
		"2026-11-28 dana: ```",
		"npm test",
		"```",
		"",
		"## Implementation Notes",
		"",
		"The token cache is the risky part.",
		"",
	].join("\n");
	/** The file line of the fence left open: the body's fifth line. */
	const lineIn = (text: string): number => text.split("\n").lastIndexOf("```") + 1;

	for (const mode of ["append", "set"] as const) {
		for (const name of ["plan", "notes", "summary"]) {
			it(`refuses to ${mode} ${name} into or behind it, naming its line, and writes nothing`, async () => {
				const shipfr = atlas(withBody(OPEN));
				const before = shipfr.text();
				const refused = error(await shipfr.section({ name, mode, text: "New." }));
				const line = lineIn(before);
				expect(refused).toMatchObject({
					code: "invalid_input",
					details: {
						reason: "unclosed_fence",
						where: "issue",
						file: `.shipfr/issues/${FILE}`,
						line,
					},
				});
				expect(refused.message).toContain(`line ${line}`);
				expect(refused.hint).toContain("```");
				expect(shipfr.text()).toBe(before);
			});
		}
	}

	it("writes a section that ends before it as usual", async () => {
		const body = `## Notes\n\nOne.\n\n${OPEN}`;
		const shipfr = atlas(withBody(body));
		const before = shipfr.text();
		ok(await shipfr.section({ name: "notes", mode: "append", text: "Two." }));
		expect(shipfr.text()).toBe(before.replace("One.\n", "One.\n\n2026-11-29 dana: Two.\n"));
	});

	it("takes the write once the block is closed", async () => {
		const shipfr = atlas(withBody(OPEN.replace("dana: ```\n", "dana:\n\n```\n")));
		ok(await shipfr.section({ name: "plan", mode: "set", text: "New." }));
		expect(shipfr.text()).toContain("## Implementation Plan\n\nNew.\n\n## Implementation Notes\n");
		expect(shipfr.text()).toContain("The token cache is the risky part.");
	});

	it("names a stale revision first", async () => {
		const shipfr = atlas(withBody(OPEN));
		const stale = error(
			await shipfr.section(
				{ name: "plan", mode: "set", text: "New." },
				{ actor: "dana", expected_revision: `sha256:${"0".repeat(64)}` },
			),
		);
		expect(stale.code).toBe("conflict.stale_revision");
	});
});
