import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SiteAllowedSecretAt, SiteExport } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { failed, machine, success } from "./harness.ts";
import { GITHUB_TOKEN, SLACK_TOKEN } from "./secret-values.ts";
import { filesUnder } from "./site-fixture.ts";

// SHIP-585, ADR 0034's amendment of 2026-12-28: `export site` names every secret its pages would show, by file, kind
// and line, however the Markdown writes it, in the refusal and, with --allow-secret, in the warnings and the
// answer; the published manifest has the page and kind alone; and no output holds a value.

type M = ReturnType<typeof machine>;

const P = ["--project", "ATL"];
const NPM_TOKEN = ["np", "m_", "Ab3".repeat(12)].join("");
const OTHER_TOKEN = ["gh", "p_", "Qw7".repeat(12)].join("");
const VALUES = [GITHUB_TOKEN, SLACK_TOKEN, NPM_TOKEN, OTHER_TOKEN];

/** ATL with one issue, whose file and first comment's file hold `body` and `said` as they are. */
async function project(
	m: M,
	body: string,
	said?: string,
): Promise<{ issue: string; comment: string }> {
	const run = async (args: readonly string[], stdin?: string): Promise<void> => {
		const done = await m.run([...args, ...P], m.home, undefined, stdin);
		expect(done.code, done.stderr).toBe(0);
	};
	const made = await m.run(["project", "create", "ATL", "--name", "Atlas"]);
	expect(made.code, made.stderr).toBe(0);
	await run(["issue", "create", "--title", "One", "--allow-secret", "--body-file", "-"], body);
	if (said !== undefined) {
		await run(
			["issue", "comment", "ATL-1", "--allow-secret", "--actor", "dana", "--body-file", "-"],
			said,
		);
	}
	const root = join(m.home, "ShipFR", "atlas");
	const only = (folder: string): string =>
		filesUnder(root).find((path) => path.startsWith(`.shipfr/${folder}/`)) ?? "";
	return { issue: only("issues"), comment: only("comments") };
}

/** The 1-based line of a project file that holds `text`. */
function lineOf(m: M, path: string, text: string): number {
	const lines = readFileSync(join(m.home, "ShipFR", "atlas", path), "utf8").split("\n");
	return lines.findIndex((line) => line.includes(text)) + 1;
}

const site = (m: M, ...more: string[]): readonly string[] => [
	"export",
	"site",
	...P,
	"--all-issues",
	"--comments",
	"--output",
	join(m.root, "site"),
	...more,
];

function sayNoValue(run: { readonly stdout: string; readonly stderr: string }): void {
	for (const value of VALUES) expect(`${run.stdout}${run.stderr}`.includes(value)).toBe(false);
}

describe("shipfr export site and secrets", () => {
	it("names every secret in the refusal, the warnings and allowed_secrets, and prints none (AC-1)", async () => {
		const m = machine();
		const { issue, comment } = await project(
			m,
			`First ${SLACK_TOKEN}\n\n${GITHUB_TOKEN} and ${OTHER_TOKEN}, ${NPM_TOKEN}\n`,
			`Again ${SLACK_TOKEN}\n`,
		);
		const one = lineOf(m, issue, SLACK_TOKEN);
		const two = lineOf(m, issue, GITHUB_TOKEN);
		const said = lineOf(m, comment, SLACK_TOKEN);

		const refused = await m.run(site(m));
		sayNoValue(refused);
		expect(refused.code).not.toBe(0);
		expect(existsSync(join(m.root, "site"))).toBe(false);
		expect(refused.stderr).toContain(
			`The site would hold 5 secrets, so none was written: ${issue} (slack_token, line ${one}; 2 of github_token, line ${two}; npm_token, line ${two}), ${comment} (slack_token, line ${said}). (content.secret)`,
		);
		const details = failed(await m.run(site(m, "--json"))).error.details as Record<string, unknown>;
		const page = "issues/ATL-1.html";
		expect(details).toEqual({
			path: issue,
			field: "body",
			pattern: "slack_token",
			line: one,
			secrets: [
				{ path: issue, field: "body", pattern: "slack_token", line: one, page },
				{ path: issue, field: "body", pattern: "github_token", line: two, page, count: 2 },
				{ path: issue, field: "body", pattern: "npm_token", line: two, page },
				{ path: comment, field: "body", pattern: "slack_token", line: said, page },
			],
		});

		const run = await m.run(site(m, "--allow-secret", "--json"));
		sayNoValue(run);
		const allowed = success<SiteExport>(run);
		const entry = (
			path: string,
			pattern: string,
			source: string,
			line: number,
			count?: number,
		) => ({
			path,
			pattern,
			field: "body",
			line,
			source,
			...(count === undefined ? {} : { count }),
		});
		// The index holds each page's text for its search.
		const expected = [
			entry("index.html", "github_token", issue, two, 2),
			entry("index.html", "npm_token", issue, two),
			entry("index.html", "slack_token", issue, one),
			entry(page, "github_token", issue, two, 2),
			entry(page, "npm_token", issue, two),
			entry(page, "slack_token", comment, said),
			entry(page, "slack_token", issue, one),
		] as SiteAllowedSecretAt[];
		expect(allowed.data.allowed_secrets).toEqual(expected);
		const manifest = readFileSync(join(m.root, "site", "shipfr-site.json"), "utf8");
		// The manifest is published with the site: each page's kinds, and no line or file.
		expect(JSON.parse(manifest).allowed_secrets).toEqual(
			["index.html", page].flatMap((path) =>
				["github_token", "npm_token", "slack_token"].map((pattern) => ({ path, pattern })),
			),
		);
		expect(manifest).not.toContain(comment);
		for (const value of VALUES) expect(manifest.includes(value)).toBe(false);
		const messages = allowed.meta.warnings.map((warning) => warning.message);
		expect(messages).toHaveLength(expected.length);
		expect(messages).toContain(
			`${page} holds a secret from ${issue} (npm_token, line ${two}), written because of --allow-secret.`,
		);
	});

	it("finds a token its Markdown escapes, in a comment and past the first 32 KiB of a body (AC-2)", async () => {
		const m = machine();
		const long = "word ".repeat(200);
		const { issue, comment } = await project(
			m,
			`${`${long}\n`.repeat(40)}\nToken ${GITHUB_TOKEN.replace("_", "\\_")} here.\n`,
			`Use ${NPM_TOKEN.replace("_", "\\_")} now.\n`,
		);
		expect(lineOf(m, issue, "Token gh")).toBeGreaterThan(40);
		const refused = await m.run(site(m, "--json"));
		sayNoValue(refused);
		const { secrets } = failed(refused).error.details as { secrets: unknown[] };
		const page = "issues/ATL-1.html";
		expect(secrets).toEqual([
			{
				path: issue,
				field: "body",
				pattern: "github_token",
				line: lineOf(m, issue, "Token gh"),
				page,
			},
			{
				path: comment,
				field: "body",
				pattern: "npm_token",
				line: lineOf(m, comment, "Use np"),
				page,
			},
		]);
	});

	it.each([
		["an escape", (t: string) => t.replace("_", "\\_")],
		["a named entity", (t: string) => t.replace("_", "&lowbar;")],
		["a numbered entity", (t: string) => t.replace("g", "&#103;")],
		["emphasis inside it", (t: string) => `x**${t.slice(0, 9)}**${t.slice(9)}`.slice(1)],
		["code inside it", (t: string) => `\`${t.slice(0, 9)}\`${t.slice(9)}`],
		["a link inside it", (t: string) => `[${t.slice(0, 9)}](https://example.com)${t.slice(9)}`],
		["a table's cell", (t: string) => `| a | b |\n| - | - |\n| ${t.replace("_", "\\_")} | c |`],
		["an image's text", (t: string) => `![${t.replace("_", "\\_")}](gone.png)`],
	])("finds one written with %s", async (_, write) => {
		const m = machine();
		await project(m, "Nothing.\n", `Before.\n\n${write(GITHUB_TOKEN)}\n`);
		const refused = await m.run(site(m, "--json"));
		sayNoValue(refused);
		const { error } = failed(refused);
		expect(error.code).toBe("content.secret");
		expect((error.details as { secrets: unknown[] }).secrets).toHaveLength(1);
		expect(existsSync(join(m.root, "site"))).toBe(false);
	});

	it("stays readable with many: the text says how many more, and --json has each", async () => {
		const m = machine();
		await project(m, "Nothing.\n");
		const token = (n: number): string => ["gh", "p_", String(n).padStart(36, "Z")].join("");
		const lines = Array.from({ length: 30 }, (_, n) => token(n));
		writeFileSync(
			join(m.home, "ShipFR", "atlas", "docs", "many.md"),
			`# Many\n\n${lines.join("\n")}\n`,
		);
		const docs = ["export", "site", ...P, "--docs", "docs", "--output", join(m.root, "site")];
		const refused = await m.run(docs);
		expect(refused.stderr).toContain("The site would hold 30 secrets");
		expect(refused.stderr).toContain("and 20 more, which --json lists");
		const all = failed(await m.run([...docs, "--json"])).error.details as { secrets: unknown[] };
		expect(all.secrets).toHaveLength(30);
		const allowed = await m.run([...docs, "--allow-secret"]);
		expect(allowed.code, allowed.stderr).toBe(0);
		expect(allowed.stdout).toContain("and 40 more: --json lists each");
		expect(allowed.stderr.match(/content\.secret_allowed/g)).toHaveLength(21);
		for (const line of lines)
			expect(`${allowed.stdout}${allowed.stderr}`.includes(line)).toBe(false);
	});
});
