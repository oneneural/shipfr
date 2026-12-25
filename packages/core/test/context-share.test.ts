import type { IssueContext, IssueContextInput, Outcome } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { createShipfr } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
	uid,
} from "./memory-ports.ts";
import { PLANTED, planted } from "./secret-values.ts";

// SHIP-419: the context pack that may leave this machine (`share`). Every secret ShipFR recognizes is masked before the
// budget cuts anything, ShipFR adds no path of this machine to its text, and a page on another machine isn't given
// AGENTS.md. Every planted value is made at run time (secret-values.ts).

const ROOT = "/home/dana/dev/atlas";
const CODE = "/home/dana/dev/code";
const TOKEN = planted.serviceToken();
/** Lines of a private key, which a mask that knew only its first line would leave. */
const KEY_LINES = planted.privateKeyBlock().split("\n").slice(1, -1);

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

/** Atlas, bound to a code repository, with a secret in each text a pack takes in. */
function atlas(body: string) {
	const content = new MemoryContent()
		.descriptor(
			ROOT,
			descriptorText(ATLAS_UID, "ATL", "Atlas", [
				"documentation:",
				"  - key: docs",
				"    path: docs",
				"repositories:",
				"  - key: code",
				"    remote: github.com/example/code",
			]),
		)
		.issue(
			ROOT,
			"ATL-1-one.md",
			issueText(1, {
				title: `"Rotate ${PLANTED.github_token}"`,
				blocked_by: `["${uid(2)}"]`,
				documents: '["docs/keys.md"]',
			}).replace("Body of 1.\n", () => body),
		)
		.issue(ROOT, "ATL-2-two.md", issueText(2, { title: `"Revoke ${PLANTED.aws_access_key}"` }))
		.document(ROOT, "docs/keys.md", `# Keys\n\n${PLANTED.stripe_key}\n`)
		.document(ROOT, "AGENTS.md", `# Atlas\n\nWrite tests first. ${PLANTED.npm_token}\n`)
		.comment(
			ROOT,
			"ATL-1-c1.md",
			[
				"---",
				"schema_version: 1",
				`uid: "${uid(901)}"`,
				'id: "ATL-1-c1"',
				`project_uid: "${ATLAS_UID}"`,
				`issue_uid: "${uid(1)}"`,
				'actor: "asha"',
				'via: "cli"',
				'created_at: "2026-11-30T10:00:00Z"',
				"---",
				`Try ${PLANTED.slack_token}.`,
				"",
			].join("\n"),
		);
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({
			uid: ATLAS_UID,
			path: ROOT,
			added_at: "2026-11-01T09:00:00Z",
			bindings: [{ key: "code", common_dir: `${CODE}/.git`, path: CODE }],
		}),
	);
	const api = createShipfr({ ...ports, credentials: { live: () => [TOKEN] } });
	const pack = async (ask: Omit<IssueContextInput, "scope" | "ref"> = {}): Promise<IssueContext> =>
		value(await api.issueContext({ scope: { cwd: ROOT }, ref: "ATL-1", ...ask }));
	return { api, pack };
}

const BODY = [
	`The service's token is ${TOKEN}.`,
	"",
	planted.privateKeyBlock(),
	"",
	"After the key.",
	"",
	"## Acceptance criteria",
	"",
	`- [ ] AC-1 ${PLANTED.openai_key} no longer works`,
	"",
].join("\n");

const SECRETS = [
	TOKEN,
	...KEY_LINES,
	PLANTED.github_token,
	PLANTED.aws_access_key,
	PLANTED.stripe_key,
	PLANTED.npm_token,
	PLANTED.slack_token,
	PLANTED.openai_key,
];

const held = (pack: IssueContext): string[] =>
	SECRETS.filter((secret) => JSON.stringify(pack).includes(secret));

describe("a pack to share", () => {
	it("masks a planted secret in every part, in both forms, and names its kind", async () => {
		const { pack } = atlas(BODY);
		// The plain pack holds every one of them, so the check below can fail.
		expect(held(await pack())).toStrictEqual(SECRETS);
		for (const share of ["here", "network"] as const) {
			for (const format of ["markdown", "json"] as const) {
				expect(held(await pack({ share, format })), `${share} ${format}`).toStrictEqual([]);
			}
		}
		const shared = await pack({ share: "here" });
		expect(shared.shared).toStrictEqual({ title: "Rotate [redacted:github_token]" });
		expect(shared.markdown).toContain("# Context for ATL-1: Rotate [redacted:github_token]\n");
		expect(shared.markdown).toContain("The service's token is [redacted:shipfr_credential].\n");
		expect(shared.markdown).toContain("\n[redacted:private_key]\n\nAfter the key.\n");
		expect(shared.markdown).toContain("AC-1 [redacted:openai_key] no longer works");
		expect(shared.markdown).toContain("### ATL-2: Revoke [redacted:aws_access_key]\n");
	});

	it("never shows a part of a secret the budget cuts through, at any budget", async () => {
		// The key's END line is past every cut: masked after the cut, its lines would show.
		const lines = Array.from({ length: 200 }, (_, i) => `${KEY_LINES[i % 2]}`);
		const [first = "", ...rest] = planted.privateKeyBlock().split("\n");
		const block = [first, ...lines, rest.at(-1)].join("\n");
		const { pack } = atlas(`${"Before the key.\n".repeat(60)}\n${block}\n\nAfter.\n`);
		const shown: number[] = [];
		for (let budget = 1_400; budget < 6_000; budget += 200) {
			const cut = await pack({ share: "here", budget_bytes: budget });
			// Masked after the cut, a key without its END line would take the rest of the pack with it.
			const whole = cut.markdown?.includes("\n## Completion\n") === true;
			if (held(cut).length > 0 || !whole) shown.push(budget);
		}
		expect(shown).toStrictEqual([]);
	});

	it("masks a private key with no END line to the end of its text, and only there", async () => {
		const { pack } = atlas(`Before.\n\n${planted.privateKeyHeader()}\n${KEY_LINES.join("\n")}\n`);
		const shared = await pack({ share: "here" });
		expect(held(shared)).toStrictEqual([]);
		expect(shared.markdown).toContain("Before.\n\n[redacted:private_key]\n```\n");
		expect(shared.markdown).toContain("## Documents\n");
	});

	it("says a repository is bound here without its path", async () => {
		const { pack } = atlas(BODY);
		expect((await pack()).markdown).toContain(`whole repository, bound here at ${CODE}\n`);
		const shared = await pack({ share: "here" });
		expect(shared.markdown).toContain("whole repository, bound on this machine\n");
		// The pack's text has no path; the answer beside it names the project's folder, for the page on this machine.
		expect(shared.markdown).not.toContain("/home/dana");
		expect(shared.project.path).toBe(ROOT);
		const { sections } = await pack({ share: "here", format: "json" });
		expect(sections?.repositories?.[0]?.local_path).toBe("");
	});

	it("keeps AGENTS.md from a page on another machine, and names it as left out", async () => {
		const { pack } = atlas(BODY);
		const here = await pack({ share: "here" });
		expect(here.instructions).toStrictEqual({ path: "AGENTS.md", state: "whole" });
		expect(here.markdown).toContain("Write tests first. [redacted:npm_token]");
		const network = await pack({ share: "network" });
		expect(network.instructions).toStrictEqual({ path: "AGENTS.md", state: "not_shared" });
		expect(network.omitted).toStrictEqual([
			{
				section: "instructions",
				ref: "AGENTS.md",
				reason: "not_shared",
				detail: null,
				bytes: null,
				cut: null,
				read_with: null,
			},
		]);
		expect(network.markdown).toContain(
			"- Project instructions: AGENTS.md, left out: shown only on the machine ShipFR runs on\n",
		);
		expect(network.markdown).not.toContain("Write tests first");
		expect(network.sources.some((source) => source.kind === "instructions")).toBe(false);
	});

	it("is the plain pack, byte for byte, where there is nothing to mask or leave out", async () => {
		const content = new MemoryContent()
			.descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas"))
			.issue(ROOT, "ATL-1-one.md", issueText(1));
		const api = createShipfr(
			memoryPorts(
				content,
				new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
			),
		);
		const ask = { scope: { cwd: ROOT }, ref: "ATL-1" };
		const plain = value(await api.issueContext(ask));
		const { shared, ...rest } = value(await api.issueContext({ ...ask, share: "network" }));
		expect(shared).toStrictEqual({ title: "Issue 1" });
		expect(rest).toStrictEqual(plain);
		expect(plain).not.toHaveProperty("shared");
	});
});
