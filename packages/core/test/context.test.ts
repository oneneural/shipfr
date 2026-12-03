import { readFileSync } from "node:fs";
import type { ClaimHolder, IssueContext, Outcome, ShipfrApi, ShipfrError } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { createShipfr } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
} from "./memory-ports.ts";

// ADR 0015, SHIP-278.3: the context pack. Its two examples are the goldens, byte for byte; then the budget's edges,
// what is left out and why, and the same bytes for the same inputs.

const ROOT = "/dev/atlas";
const fixtures = new URL("../../markdown/test/fixtures/", import.meta.url);
const read = (name: string): string => readFileSync(new URL(name, fixtures), "utf8");

const ATL51 = "format-v1-context/ATL-51-email-the-owner-when-a-shared-trip-is-opened.md";
const ATL50 = "format-v1-context/ATL-50-send-email-through-the-chosen-provider.md";
const ATL51_UID = "019b3fa1-2ce8-7000-8000-000000000051";
const EXECUTION_UID = "019b3fa1-2ce8-7000-8000-000000000511";

const HOLDER: ClaimHolder = {
	token: "a".repeat(43),
	actor: "dana",
	via: "mcp claude-code",
	agent: "ship-cl",
	session: "019b3fa1-2ce8-7000-8000-000000000a03",
};

interface Setup {
	readonly issues?: Readonly<Record<string, string>>;
	readonly executions?: Readonly<Record<string, string>>;
	readonly documents?: Readonly<Record<string, string>>;
	readonly claim?: boolean;
	readonly unreadableClaims?: boolean;
}

/** ADR 0015's Atlas: the delivery workflow, `docs` mounted, ATL-51 waiting on ATL-50 under ship-cl's claim. */
function atlas(setup: Setup = {}) {
	const content = new MemoryContent()
		.descriptor(
			ROOT,
			descriptorText(ATLAS_UID, "ATL", "Atlas", [
				"workflow: delivery.md",
				"documentation:",
				"  - key: docs",
				"    path: docs",
			]),
		)
		.workflow(ROOT, "delivery.md", read("format-v1-workflows/delivery.md"));
	const issues = setup.issues ?? {
		"ATL-51-email-the-owner-when-a-shared-trip-is-opened.md": read(ATL51),
		"ATL-50-send-email-through-the-chosen-provider.md": read(ATL50),
	};
	for (const [name, text] of Object.entries(issues)) content.issue(ROOT, name, text);
	const executions = setup.executions ?? { "ATL-51-e1.md": read("format-v1-context/ATL-51-e1.md") };
	for (const [name, text] of Object.entries(executions)) content.execution(ROOT, name, text);
	const documents = setup.documents ?? { "docs/sharing.md": read("format-v1-context/sharing.md") };
	for (const [path, text] of Object.entries(documents)) content.document(ROOT, path, text);
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	if (setup.claim !== false) {
		ports.runtime.claims.set(`${ATLAS_UID} ${ATL51_UID}`, {
			record: {
				generation: 1,
				epoch: 1,
				state: "held",
				actor: "dana",
				via: "mcp claude-code",
				agent: "ship-cl",
				session: HOLDER.session ?? null,
				leaseMs: 3_600_000,
				claimedAt: "2026-12-03T12:10:00.000Z",
				renewedAt: "2026-12-03T13:00:00.000Z",
				expiresAt: "2026-12-03T14:00:00Z",
				endedAt: null,
				endedBy: null,
			},
			holder: HOLDER.token,
		});
		ports.runtime.executions.set(EXECUTION_UID, {
			uid: EXECUTION_UID,
			issueUid: ATL51_UID,
			id: "ATL-51-e1",
			file: ".shipfr/executions/ATL-51-e1.md",
			generation: 1,
			agent: "ship-cl",
			session: HOLDER.session ?? null,
			startedAt: "2026-12-03T12:10:00Z",
			lastSeenAt: "2026-12-03T13:05:00Z",
			endedAt: null,
			outcome: null,
			projectUid: ATLAS_UID,
		});
	}
	if (setup.unreadableClaims === true) ports.runtime.unreadable = "the file is damaged";
	const clock = { now: () => new Date("2026-12-03T13:30:00.000Z") };
	const api: ShipfrApi = createShipfr({ ...ports, clock });
	return { api, ports, content, scope: { cwd: ROOT } };
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected an error, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

const bytes = (text: string): number => Buffer.byteLength(text, "utf8");

/** The content of a pack: from its first section heading to the end. */
function content(pack: IssueContext): string {
	const markdown = pack.markdown ?? "";
	return markdown.slice(markdown.indexOf("\n## Issue\n") + 1);
}

describe("ADR 0015's examples", () => {
	it("builds the default pack byte for byte", async () => {
		const t = atlas();
		const pack = value(await t.api.issueContext({ scope: t.scope, ref: "ATL-51", holder: HOLDER }));
		expect(pack.markdown).toBe(read("format-v1-context/ATL-51.context.md"));
		expect(pack).toMatchObject({
			project: { uid: ATLAS_UID, key: "ATL", name: "Atlas", path: ROOT },
			issue: { id: "ATL-51", uid: ATL51_UID },
			format: "markdown",
			budget_bytes: 49152,
			bytes: 3651,
			estimated_tokens: 913,
			token_estimate: "bytes/4",
			pack_revision: "sha256:6a99d2e0fb1a3d863c62f4ce92ab8cf4cf3186fd71ec623f9a814e3b5c8e0afb",
			omitted: [
				{
					section: "documents",
					ref: "docs/email-style.md",
					reason: "unresolved",
					detail: "missing",
					bytes: null,
					cut: null,
					read_with: null,
				},
			],
		});
		expect(pack.sources.map((s) => [s.kind, s.path, s.included])).toStrictEqual([
			["issue", ".shipfr/issues/ATL-51-email-the-owner-when-a-shared-trip-is-opened.md", "whole"],
			["workflow", ".shipfr/workflows/delivery.md", "whole"],
			["execution", ".shipfr/executions/ATL-51-e1.md", "whole"],
			["issue", ".shipfr/issues/ATL-50-send-email-through-the-chosen-provider.md", "whole"],
			["document", "docs/sharing.md", "whole"],
		]);
	});

	it("builds the 2048-byte pack byte for byte", async () => {
		const t = atlas();
		const pack = value(
			await t.api.issueContext({
				scope: t.scope,
				ref: "ATL-51",
				holder: HOLDER,
				budget_bytes: 2048,
			}),
		);
		expect(pack.markdown).toBe(read("format-v1-context/ATL-51.context-2048.md"));
		expect(pack.omitted.map((o) => [o.section, o.ref, o.reason, o.bytes])).toStrictEqual([
			["issue", "ATL-51", "budget", 487],
			["handoff", "ATL-51-e1 Handoff 1", "budget", 705],
			["documents", "docs/sharing.md", "budget", 515],
			["documents", "docs/email-style.md", "unresolved", null],
		]);
		expect(pack.sources.map((s) => s.included)).toStrictEqual([
			"omitted",
			"whole",
			"omitted",
			"whole",
			"omitted",
		]);
	});

	it("gives the same content as structured sections with format json", async () => {
		const t = atlas();
		const markdown = value(
			await t.api.issueContext({ scope: t.scope, ref: "ATL-51", holder: HOLDER }),
		);
		const json = value(
			await t.api.issueContext({ scope: t.scope, ref: "ATL-51", holder: HOLDER, format: "json" }),
		);
		expect(json.markdown).toBeUndefined();
		expect(json.pack_revision).toBe(markdown.pack_revision);
		expect(json.bytes).toBe(markdown.bytes);
		const sections = json.sections;
		expect(sections?.issue).toMatchObject({
			title: "Email the owner when a shared trip is opened",
			status: "in_progress",
			status_label: "In Progress",
			category: "started",
			priority: "medium",
			blocked: false,
			claim: {
				yours: true,
				agent: "ship-cl",
				actor: "dana",
				via: "mcp claude-code",
				generation: 1,
			},
		});
		expect(sections?.issue.body).toBe(read(ATL51).split("---\n").at(-1)?.trim());
		expect(sections?.criteria.acceptance_criteria).toMatchObject({ checked: 1, total: 3 });
		expect(sections?.completion).toMatchObject({
			workflow: "Atlas delivery",
			state: "in_progress",
			submit: { to: "review", allowed: false },
			route_to_done: [
				{ state: "review", requires: ["acceptance_criteria", "definition_of_done"] },
				{ state: "done", requires: [] },
			],
		});
		expect(sections?.completion.moves.map((m) => [m.to, m.allowed])).toStrictEqual([
			["review", false],
			["ready", true],
			["canceled", true],
		]);
		expect(sections?.handoff).toMatchObject({
			execution: "ATL-51-e1",
			entry: "Handoff 1",
			state: "running",
			agent: "ship-cl",
		});
		expect(sections?.prerequisites).toMatchObject([
			{ id: "ATL-50", done: true, last_handoff: null },
		]);
		expect(sections?.documents).toMatchObject([
			{ path: "docs/sharing.md", mount: "docs", title: "Sharing a trip", cut: null },
		]);
		// Each text is the one the Markdown form holds inside its fence.
		expect(content(markdown)).toContain(`\`\`\`markdown\n${sections?.handoff?.text}\n\`\`\`\n`);
		expect(content(markdown)).toContain(
			`\`\`\`markdown\n${sections?.documents[0]?.text}\n\`\`\`\n`,
		);
	});
});

describe("the claim", () => {
	it("is someone else's without the holder's token, and submit then needs your claim", async () => {
		const t = atlas();
		const pack = value(await t.api.issueContext({ scope: t.scope, ref: "ATL-51" }));
		const markdown = pack.markdown ?? "";
		expect(markdown).toContain(
			"- Claim: ship-cl (dana, mcp claude-code), generation 1, until 2026-12-03T14:00:00Z\n",
		);
		expect(markdown).toContain(
			"- Submit: to review (Review), refused now: it needs your live claim; AC-2, AC-3 and DOD-2 are not checked\n",
		);
		const other = value(
			await t.api.issueContext({
				scope: t.scope,
				ref: "ATL-51",
				holder: { ...HOLDER, token: "b".repeat(43) },
			}),
		);
		expect(other.pack_revision).toBe(pack.pack_revision);
	});

	it("submits an issue already in review to its own state, as issue submit does, with no gate to pass", async () => {
		const inReview = read(ATL51).replace("status: in_progress\n", "status: review\n");
		const t = atlas({
			issues: {
				"ATL-51-email-the-owner-when-a-shared-trip-is-opened.md": inReview,
				"ATL-50-send-email-through-the-chosen-provider.md": read(ATL50),
			},
		});
		const pack = value(
			await t.api.issueContext({ scope: t.scope, ref: "ATL-51", holder: HOLDER, format: "json" }),
		);
		expect(pack.sections?.completion.submit).toStrictEqual({
			to: "review",
			label: "Review",
			allowed: true,
			reasons: [],
		});
		const theirs = value(
			await t.api.issueContext({ scope: t.scope, ref: "ATL-51", format: "json" }),
		);
		expect(theirs.sections?.completion.submit?.reasons.map((reason) => reason.code)).toStrictEqual([
			"claim",
		]);
	});

	it("is none when no one holds it", async () => {
		const t = atlas({ claim: false });
		const pack = value(await t.api.issueContext({ scope: t.scope, ref: "ATL-51", holder: HOLDER }));
		expect(pack.markdown).toContain("- Claim: none\n");
		// The execution file has no record on this machine.
		expect(pack.markdown).toContain(
			"- Execution: ATL-51-e1, orphaned, ship-cl (dana, mcp claude-code)\n",
		);
	});

	it("is unknown, with claims.unavailable, when the runtime store can't be read", async () => {
		const t = atlas({ unreadableClaims: true });
		const outcome = await t.api.issueContext({ scope: t.scope, ref: "ATL-51", holder: HOLDER });
		const pack = value(outcome);
		expect(pack.markdown).toContain("- Claim: unknown (claims can't be read)\n");
		expect(outcome.ok && outcome.warnings.map((w) => w.code)).toStrictEqual([
			"claims.unavailable",
			"context.omitted",
		]);
	});
});

describe("the budget", () => {
	it("is refused outside 1024 to 1048576, and a wrong format is refused", async () => {
		const t = atlas();
		for (const budget_bytes of [1023, 1_048_577, 2048.5]) {
			expect(
				error(await t.api.issueContext({ scope: t.scope, ref: "ATL-51", budget_bytes })).details,
			).toStrictEqual({ field: "budget_bytes", value: budget_bytes });
		}
		expect(
			error(
				await t.api.issueContext({
					scope: t.scope,
					ref: "ATL-51",
					format: "yaml" as unknown as "json",
				}),
			).code,
		).toBe("invalid_input");
	});

	it("is context.budget_too_small when the required parts don't fit, with the bytes they need", async () => {
		const t = atlas();
		const refused = error(
			await t.api.issueContext({
				scope: t.scope,
				ref: "ATL-51",
				holder: HOLDER,
				budget_bytes: 1593,
			}),
		);
		expect(refused.code).toBe("context.budget_too_small");
		expect(refused.details).toStrictEqual({ required_bytes: 1594, budget_bytes: 1593 });
		const exact = value(
			await t.api.issueContext({
				scope: t.scope,
				ref: "ATL-51",
				holder: HOLDER,
				budget_bytes: 1594,
			}),
		);
		expect(exact.bytes).toBe(1594);
	});

	it("keeps a part that fits exactly", async () => {
		const t = atlas();
		const full = value(await t.api.issueContext({ scope: t.scope, ref: "ATL-51", holder: HOLDER }));
		const exact = value(
			await t.api.issueContext({
				scope: t.scope,
				ref: "ATL-51",
				holder: HOLDER,
				budget_bytes: full.bytes,
			}),
		);
		expect(exact.bytes).toBe(full.bytes);
		expect(content(exact)).toBe(content(full));
		const less = value(
			await t.api.issueContext({
				scope: t.scope,
				ref: "ATL-51",
				holder: HOLDER,
				budget_bytes: full.bytes - 1,
			}),
		);
		expect(less.bytes).toBeLessThanOrEqual(full.bytes - 1);
		expect(less.omitted.length).toBeGreaterThan(full.omitted.length);
	});

	it("cuts a long document at a line, keeping at least 512 bytes, and says how to read the rest", async () => {
		const lines = Array.from(
			{ length: 400 },
			(_, i) => `Line ${i + 1} of the guide, with some words.`,
		);
		const t = atlas({
			documents: { "docs/sharing.md": `# Sharing a trip\n\n${lines.join("\n")}\n` },
		});
		const pack = value(
			await t.api.issueContext({
				scope: t.scope,
				ref: "ATL-51",
				holder: HOLDER,
				budget_bytes: 8192,
			}),
		);
		expect(pack.bytes).toBeLessThanOrEqual(8192);
		const cut = pack.omitted.find((o) => o.ref === "docs/sharing.md");
		expect(cut?.reason).toBe("budget");
		expect(cut?.cut?.total_lines).toBe(402);
		expect(cut?.cut?.kept_bytes).toBeGreaterThanOrEqual(512);
		const k = cut?.cut?.kept_lines ?? 0;
		expect(content(pack)).toContain(
			`\`\`\`\n\nCut to fit the budget: lines 1 to ${k} of 402. Read the rest with doc_show docs/sharing.md.\n`,
		);
		expect(pack.markdown).toContain(
			`- docs/sharing.md (document): cut, ${cut?.cut?.kept_bytes} bytes kept, ${cut?.bytes} bytes left; read it with doc_show docs/sharing.md\n`,
		);
		// The longest run of whole lines that fits: one more line would not.
		expect(pack.bytes + bytes(`${lines[k - 2]}\n`)).toBeGreaterThan(8192);
		expect(pack.sources.find((s) => s.path === "docs/sharing.md")?.included).toBe("cut");
	});

	it("leaves a text out when fewer than 512 bytes of it would fit", async () => {
		const lines = Array.from(
			{ length: 40 },
			(_, i) => `Line ${i + 1} of the guide, with some words.`,
		);
		const t = atlas({
			documents: { "docs/sharing.md": `# Sharing a trip\n\n${lines.join("\n")}\n` },
		});
		const full = value(await t.api.issueContext({ scope: t.scope, ref: "ATL-51", holder: HOLDER }));
		// Room for the row and about 300 bytes of the text, after everything else.
		const doc = full.omitted.length;
		const pack = value(
			await t.api.issueContext({
				scope: t.scope,
				ref: "ATL-51",
				holder: HOLDER,
				budget_bytes: full.bytes - bytes(lines.join("\n")) + 300,
			}),
		);
		const left = pack.omitted.find((o) => o.ref === "docs/sharing.md");
		expect(left).toMatchObject({ reason: "budget", cut: null });
		expect(pack.omitted.length).toBe(doc + 1);
		expect(content(pack)).toContain("### docs/sharing.md: Sharing a trip\n");
		expect(content(pack)).not.toContain("Line 1 of the guide");
	});
});

describe("what is left out, and why", () => {
	it("tells a too large document, an unreadable prerequisite and the rows past 50", async () => {
		const big = `# Big\n\n${"x".repeat(1_048_577)}\n`;
		const links = Array.from({ length: 52 }, (_, i) => `docs/n${i}.md`);
		const issue = read(ATL51)
			.replace(
				"documents:\n  - docs/sharing.md\n  - docs/email-style.md\n",
				`documents:\n  - docs/big.md\n${links.map((l) => `  - ${l}\n`).join("")}`,
			)
			.replace(
				'blocked_by:\n  - "019b3fa1-2ce8-7000-8000-000000000050"\n',
				'blocked_by:\n  - "019b3fa1-2ce8-7000-8000-000000000050"\n  - "019b3fa1-2ce8-7000-8000-000000000099"\n',
			);
		const documents: Record<string, string> = { "docs/big.md": big };
		for (const [i, path] of links.entries()) documents[path] = `# Note ${i}\n\nShort.\n`;
		const t = atlas({
			issues: {
				"ATL-51-email-the-owner-when-a-shared-trip-is-opened.md": issue,
				"ATL-50-send-email-through-the-chosen-provider.md": read(ATL50),
			},
			documents,
		});
		const pack = value(await t.api.issueContext({ scope: t.scope, ref: "ATL-51", holder: HOLDER }));
		const reasons = pack.omitted.map((o) => [o.section, o.ref, o.reason, o.detail]);
		expect(reasons).toStrictEqual([
			["prerequisites", "019b3fa1-2ce8-7000-8000-000000000099", "unreadable", "missing"],
			["documents", "docs/big.md", "too_large", null],
			["documents", "ATL-51", "limit", "3 more"],
		]);
		expect(pack.markdown).toContain(
			"- ATL-51 (documents): limit, 3 more; read them with issue_show ATL-51\n",
		);
		expect(content(pack)).toContain("### docs/n48.md: Note 48\n");
		expect(content(pack)).not.toContain("### docs/n49.md");
	});

	it("shows a prerequisite's last handoff summary, cut at 1000 bytes", async () => {
		const long = Array.from({ length: 60 }, (_, i) => `Point ${i + 1}: the provider sends mail.`);
		const execution = [
			"---",
			"schema_version: 1",
			'uid: "019b3fa1-2ce8-7000-8000-000000000501"',
			'id: "ATL-50-e1"',
			'project_uid: "019b3fa1-2ce8-7000-8000-000000000001"',
			'issue_uid: "019b3fa1-2ce8-7000-8000-000000000050"',
			'actor: "dana"',
			'via: "cli"',
			"generation: 1",
			'started_at: "2026-12-03T09:40:00Z"',
			"---",
			"",
			"## Handoff 1",
			"",
			"- At: 2026-12-03T10:00:00Z",
			"",
			long.join("\n"),
			"",
			"### Next step",
			"",
			"Nothing: done.",
			"",
		].join("\n");
		const t = atlas({
			executions: {
				"ATL-51-e1.md": read("format-v1-context/ATL-51-e1.md"),
				"ATL-50-e1.md": execution,
			},
		});
		const pack = value(
			await t.api.issueContext({ scope: t.scope, ref: "ATL-51", holder: HOLDER, format: "json" }),
		);
		const handoff = pack.sections?.prerequisites[0]?.last_handoff;
		expect(handoff?.cut).toBe(true);
		expect(bytes(handoff?.summary ?? "")).toBeLessThanOrEqual(1000);
		expect(handoff?.summary.startsWith("Point 1: the provider sends mail.")).toBe(true);
		expect(handoff?.summary.endsWith("sends mail.")).toBe(true);
		expect(handoff?.source).toMatchObject({
			kind: "execution",
			path: ".shipfr/executions/ATL-50-e1.md",
			included: "cut",
		});
		const markdown = value(
			await t.api.issueContext({ scope: t.scope, ref: "ATL-51", holder: HOLDER }),
		).markdown;
		expect(markdown).toContain(
			"- Last handoff: .shipfr/executions/ATL-50-e1.md, Handoff 1, sha256:",
		);
		expect(markdown).toContain("sends mail.\n```\n\n(cut)\n");
	});

	it("fences a text so that no line of it can close the fence", async () => {
		const t = atlas({
			documents: {
				"docs/sharing.md": "# Sharing a trip\n\n````js\nconst a = 1;\n````\n\n```\nplain\n```\n",
			},
		});
		const pack = value(await t.api.issueContext({ scope: t.scope, ref: "ATL-51", holder: HOLDER }));
		expect(content(pack)).toContain(
			"`````markdown\n# Sharing a trip\n\n````js\nconst a = 1;\n````\n\n```\nplain\n```\n`````\n",
		);
	});
});

describe("reading", () => {
	it("gives the same bytes for the same inputs, and reads no other issue file", async () => {
		const t = atlas();
		const first = value(
			await t.api.issueContext({ scope: t.scope, ref: "atl-051", holder: HOLDER }),
		);
		const second = value(
			await t.api.issueContext({ scope: t.scope, ref: "ATL-51", holder: HOLDER }),
		);
		expect(second).toStrictEqual(first);
		expect(t.content.writes).toBe(0);
	});

	it("writes nothing to the runtime store", async () => {
		const t = atlas();
		const before = JSON.stringify([...t.ports.runtime.claims]);
		value(await t.api.issueContext({ scope: t.scope, ref: "ATL-51", holder: HOLDER }));
		expect(JSON.stringify([...t.ports.runtime.claims])).toBe(before);
	});

	it("finds an issue by UID, and answers not_found.issue for one that isn't there", async () => {
		const t = atlas();
		const byUid = value(
			await t.api.issueContext({ scope: t.scope, ref: ATL51_UID, holder: HOLDER }),
		);
		expect(byUid.markdown).toBe(read("format-v1-context/ATL-51.context.md"));
		expect(error(await t.api.issueContext({ scope: t.scope, ref: "ATL-77" })).code).toBe(
			"not_found.issue",
		);
	});
});
