import type {
	ClaimHolder,
	EditIssueInput,
	IssueEdit,
	Outcome,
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

// SHIP-271.8: setting one task-list box in an issue's body by its file line, the browser's checklist write. Criteria
// boxes keep ADR 0012's fence; other task items are open, under the revision check.

const ROOT = "/dev/atlas";
const FILE = "ATL-1-one.md";
const decoder = new TextDecoder();
const A: ClaimHolder = { token: "a".repeat(43), actor: "agent-a", via: "mcp claude-code" };

function withBody(body: string): string {
	return issueText(1).replace("\nBody of 1.\n", `\n${body}`);
}

// The body starts on file line 11: AC-1 is line 17, "Ask Dana" line 23.
const BODY = [
	"## Goal",
	"",
	"Share it.",
	"",
	"## Acceptance criteria",
	"",
	"- [x] AC-1 Opens without signing in.",
	"- [ ] AC-2 A revoked link says so.",
	"- [ ] AC-3 ~~Expires after seven days.~~",
	"",
	"## Notes",
	"",
	"- [ ] Ask Dana",
	"  1) [X] Nested and ordered",
	"> * [ ] Quoted",
	"",
	"```",
	"- [ ] In code",
	"```",
	"",
].join("\n");
const LINE = {
	goal: 11,
	ac1: 17,
	ac2: 18,
	ac3: 19,
	dana: 23,
	nested: 24,
	quoted: 25,
	code: 28,
} as const;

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
		api,
		text: (): string => decoder.decode(content.issueBytes(ROOT, FILE)),
		tick: (
			line: number,
			checked: boolean,
			extra: Omit<EditIssueInput, "scope" | "ref" | "task_item"> = {},
		): Promise<Outcome<IssueEdit>> =>
			api.editIssue({ scope: { cwd: ROOT }, ref: "ATL-1", task_item: { line, checked }, ...extra }),
	};
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected an error, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

describe("setting a task item's box", () => {
	it("changes only the one character, for criteria and any other task item", async () => {
		const t = atlas();
		const before = t.text();
		const cases: [number, boolean, string, string][] = [
			[LINE.ac2, true, "- [ ] AC-2", "- [x] AC-2"],
			[LINE.ac1, false, "- [x] AC-1", "- [ ] AC-1"],
			[LINE.dana, true, "- [ ] Ask Dana", "- [x] Ask Dana"],
			[LINE.nested, false, "  1) [X] Nested", "  1) [ ] Nested"],
			[LINE.quoted, true, "> * [ ] Quoted", "> * [x] Quoted"],
		];
		let expected = before;
		for (const [line, checked, from, to] of cases) {
			const edited = value(await t.tick(line, checked));
			expected = expected.replace(from, to);
			expect(t.text()).toBe(expected);
			expect(edited.change).toBe("replaced");
			expect(edited.changes.map((change) => change.field)).toStrictEqual(["body"]);
		}
		expect(t.text().length).toBe(before.length);
	});

	it("writes nothing when the box already says so", async () => {
		const t = atlas();
		const before = t.text();
		const edited = value(await t.tick(LINE.ac1, true));
		expect(edited.change).toBe("unchanged");
		expect(t.text()).toBe(before);
		expect(t.ports.events.changes).toHaveLength(0);
	});

	it("refuses a line that is no task item, one in fenced code, and a removed criterion", async () => {
		const t = atlas();
		const before = t.text();
		for (const line of [LINE.goal, LINE.code, LINE.code - 1, 1, 400]) {
			expect(error(await t.tick(line, true))).toMatchObject({
				code: "invalid_input",
				details: { field: "task_item.line", value: line },
			});
		}
		expect(error(await t.tick(LINE.ac3, true))).toMatchObject({
			code: "not_found.criterion",
			details: { id: "AC-3", section: "acceptance_criteria", reason: "removed" },
		});
		for (const bad of [0, 1.5, "17"]) {
			expect(
				error(
					await t.api.editIssue({
						scope: { cwd: ROOT },
						ref: "ATL-1",
						task_item: { line: bad as number, checked: true },
					}),
				).code,
			).toBe("invalid_input");
		}
		expect(error(await t.tick(LINE.dana, true, { body: "x" }))).toMatchObject({
			code: "invalid_input",
			details: { field: "task_item" },
		});
		expect(t.text()).toBe(before);
	});

	it("keeps CRLF line breaks", async () => {
		const t = atlas(withBody(BODY).replace(/\n/g, "\r\n"));
		const before = t.text();
		value(await t.tick(LINE.dana, true));
		expect(t.text()).toBe(before.replace("- [ ] Ask Dana", "- [x] Ask Dana"));
	});

	it("checks the revision before the line, so a stale caller hears it changed", async () => {
		const t = atlas();
		const before = t.text();
		const stale = error(
			await t.tick(LINE.goal, true, { expected_revision: `sha256:${"0".repeat(64)}` }),
		);
		expect(stale.code).toBe("conflict.stale_revision");
		expect(t.text()).toBe(before);
	});

	it("names who made it in the change event: the holder, else the edit's actor", async () => {
		const t = atlas();
		value(await t.tick(LINE.dana, true, { actor: "dana" }));
		value(await t.api.claimIssue({ scope: { cwd: ROOT }, ref: "ATL-1", holder: A }));
		value(await t.tick(LINE.ac2, true, { holder: A }));
		value(await t.tick(LINE.dana, false));
		const edits = t.ports.events.changes.filter((change) => change.kind === "issue.edited");
		expect(edits.map((change) => ("actor" in change ? change.actor : undefined))).toStrictEqual([
			"dana",
			"agent-a",
			undefined,
		]);
	});
});

describe("the fence on a task item's box", () => {
	it("on a claimed issue, refuses a criteria box to anyone but the holder, and leaves other items open", async () => {
		const t = atlas();
		value(await t.api.claimIssue({ scope: { cwd: ROOT }, ref: "ATL-1", holder: A }));
		const before = t.text();
		const held = error(await t.tick(LINE.ac2, true, { actor: "dana" }));
		expect(held).toMatchObject({
			code: "conflict.claim_held",
			details: { actor: "agent-a", via: "mcp claude-code", fields: ["acceptance_criteria"] },
		});
		expect(t.text()).toBe(before);
		value(await t.tick(LINE.dana, true, { actor: "dana" }));
		expect(t.text()).toBe(before.replace("- [ ] Ask Dana", "- [x] Ask Dana"));
		value(await t.tick(LINE.ac2, true, { holder: A }));
		expect(t.text()).toContain("- [x] AC-2");
	});
});
