import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The agent profiles example (docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md).
const example = fileURLToPath(
	new URL("./fixtures/format-v1-executions/agents.json", import.meta.url),
);
const adr = fileURLToPath(
	new URL(
		"../../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md",
		import.meta.url,
	),
);

/** The example the ADR shows after `<!-- fixture: <name> -->`, inside a four-backtick fence. */
function inlineExample(name: string): string {
	const lines = readFileSync(adr, "utf8").split("\n");
	const marker = lines.indexOf(`<!-- fixture: ${name} -->`);
	expect(marker, `the ADR has no example marked ${name}`).toBeGreaterThan(-1);
	expect(lines[marker + 1]).toMatch(/^````\w*$/);
	const end = lines.indexOf("````", marker + 2);
	expect(end).toBeGreaterThan(marker);
	return `${lines.slice(marker + 2, end).join("\n")}\n`;
}

/** The ADR's profile name rule; the task that builds profiles puts the real rule in core. */
const NAME = /^[a-z][a-z0-9-]{0,31}$/;

describe("ADR 0014's profiles example", () => {
	it("is byte-equal to the fixture", () => {
		expect(
			Buffer.from(inlineExample("format-v1-executions/agents.json"), "utf8").equals(
				readFileSync(example),
			),
		).toBe(true);
	});

	it("parses as two profiles with valid, unique names", () => {
		const parsed = JSON.parse(readFileSync(example, "utf8")) as {
			schema_version: number;
			agents: { name: string; client?: string; notes?: string; added_at: string }[];
		};
		expect(parsed.schema_version).toBe(1);
		expect(parsed.agents.map((agent) => agent.name)).toStrictEqual(["ship-cl", "ship-cx"]);
		for (const agent of parsed.agents) {
			expect(agent.name).toMatch(NAME);
			expect(agent.added_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
		}
		expect(parsed.agents[1]).not.toHaveProperty("notes");
	});

	it("is the bytes ShipFR writes for those profiles", () => {
		const parsed: unknown = JSON.parse(readFileSync(example, "utf8"));
		expect(`${JSON.stringify(parsed, null, 2)}\n`).toBe(readFileSync(example, "utf8"));
	});

	it.each(["Ship-cl", "1ship", "-ship", "ship_cl", "a".repeat(33), ""])(
		"refuses the name %j",
		(name) => {
			expect(NAME.test(name)).toBe(false);
		},
	);
});
