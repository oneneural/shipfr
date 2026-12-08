import type { Outcome, SecretDetails, ShipfrError } from "@shipfr/contracts";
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
import { PLANTED, planted } from "./secret-values.ts";

// SHIP-346.4, ADR 0033: a write that would add a secret to a project file is refused with `content.secret` and
// writes nothing; `allow_secret` writes it, warns `content.secret_allowed` and marks the change for activity.

const ROOT = "/dev/atlas";
const scope = { cwd: ROOT };
const TOKEN = planted.serviceToken();

/** The three planted secrets: a GitHub token, a private key block, and the running service's own token. */
const SECRETS = [
	["github_token", PLANTED.github_token],
	["private_key", planted.privateKeyBlock()],
	["shipfr_credential", TOKEN],
] as const;

function atlas() {
	const content = new MemoryContent().descriptor(
		ROOT,
		descriptorText(ATLAS_UID, "ATL", "Atlas", [
			"documentation:",
			"  - key: docs",
			"    path: docs",
		]),
	);
	content.folder(`${ROOT}/docs`);
	content.issue(ROOT, "ATL-1-one.md", issueText(1));
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	let n = 0;
	const api = createShipfr({
		...ports,
		// The service's token, as the data folder's record holds it while it runs.
		credentials: { live: () => [TOKEN] },
		ids: {
			uuid: () => {
				n += 1;
				return `019b3fa1-2ce8-7000-8000-0000000d${String(n).padStart(4, "0")}`;
			},
		},
	});
	return { api, content, events: ports.events };
}

/** Every file the store holds, as bytes in hex: what "nothing was written" compares. */
function files(content: MemoryContent): string {
	const all: Record<string, string> = {};
	const add = (prefix: string, map: ReadonlyMap<string, unknown>): void => {
		for (const [key, value] of map) {
			if (value instanceof Map) add(`${prefix}${key}/`, value);
			else if (value instanceof Uint8Array)
				all[`${prefix}${key}`] = Buffer.from(value).toString("hex");
			else all[`${prefix}${key}`] = String(value);
		}
	};
	for (const name of [
		"descriptors",
		"issues",
		"documents",
		"executions",
		"comments",
		"milestones",
		"epics",
		"cycles",
		"releases",
		"views",
		"requests",
		"evidence",
	] as const) {
		add(`${name}:`, content[name] as ReadonlyMap<string, unknown>);
	}
	return JSON.stringify(all);
}

function refused<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected a refusal, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

type Api = ReturnType<typeof atlas>["api"];

/** Each write path the API has over the store here, given the text to write and whether to allow a secret. */
const PATHS: readonly {
	readonly name: string;
	/** A path whose text is one line takes only a secret's first line. */
	readonly oneLine?: boolean;
	readonly write: (api: Api, text: string, allow?: boolean) => Promise<Outcome<unknown>>;
}[] = [
	{
		name: "issue create",
		write: (api, text, allow) =>
			api.createIssue({ scope, title: "Leak", body: text, ...allowed(allow) }),
	},
	{
		name: "issue edit (body)",
		write: (api, text, allow) =>
			api.editIssue({ scope, ref: "ATL-1", body: `Context:\n\n${text}\n`, ...allowed(allow) }),
	},
	{
		name: "issue edit (title)",
		oneLine: true,
		write: (api, text, allow) =>
			api.editIssue({ scope, ref: "ATL-1", title: `Key ${text}`, ...allowed(allow) }),
	},
	{
		name: "issue note",
		write: (api, text, allow) =>
			api.editIssue({
				scope,
				ref: "ATL-1",
				section: { name: "notes", mode: "set", text },
				...allowed(allow),
			}),
	},
	{
		name: "issue comment",
		write: (api, text, allow) =>
			api.addComment({
				scope,
				ref: "ATL-1",
				body: text,
				author: { actor: "dana", via: "cli" },
				...allowed(allow),
			}),
	},
	{
		name: "doc create",
		write: (api, text, allow) =>
			api.createDoc({ scope, path: "docs/leak.md", body: `${text}\n`, ...allowed(allow) }),
	},
	{
		name: "milestone create",
		write: (api, text, allow) =>
			api.createMilestone({ scope, title: "Beta", body: `${text}\n`, ...allowed(allow) }),
	},
	{
		name: "epic create",
		write: (api, text, allow) =>
			api.createEpic({ scope, title: "Sign-in", body: `${text}\n`, ...allowed(allow) }),
	},
	{
		name: "view save",
		write: (api, text, allow) =>
			api.saveView({ scope, name: "Mine", body: `${text}\n`, ...allowed(allow) }),
	},
];

function allowed(allow: boolean | undefined): { allow_secret?: boolean } {
	return allow === undefined ? {} : { allow_secret: allow };
}

describe("a write that would add a secret", () => {
	for (const path of PATHS) {
		for (const [pattern, secret] of SECRETS) {
			const text = path.oneLine === true ? (secret.split("\n")[0] ?? secret) : secret;
			it(`${path.name}: refuses ${pattern} and writes nothing; allow_secret writes it`, async () => {
				const { api, content, events } = atlas();
				const before = files(content);
				const error = refused(await path.write(api, text));
				expect(error.code).toBe("content.secret");
				expect(error.details).toMatchObject({ pattern });
				expect(error.hint).toContain("allow_secret");
				expect(JSON.stringify(error)).not.toContain(text.split("\n")[0]);
				expect(files(content)).toBe(before);
				expect(events.changes).toStrictEqual([]);
				// `allow_secret: false` is the same as leaving it out.
				expect(refused(await path.write(api, text, false)).code).toBe("content.secret");

				const written = await path.write(api, text, true);
				if (!written.ok) throw new Error(JSON.stringify(written.error));
				const warning = written.warnings.find((each) => each.code === "content.secret_allowed");
				expect(warning?.details).toMatchObject({ pattern });
				expect(JSON.stringify(written.warnings)).not.toContain(text.split("\n")[0]);
				expect(files(content)).not.toBe(before);
				expect(events.changes.length).toBeGreaterThan(0);
				expect(events.changes.every((change) => change.allow_secret === true)).toBe(true);
			});
		}
	}

	it("names the file, the part and the line, never the value", async () => {
		const { api } = atlas();
		const error = refused(
			await api.editIssue({ scope, ref: "ATL-1", body: `One.\n\n${PLANTED.github_token}\n` }),
		);
		const details = error.details as unknown as SecretDetails;
		expect(details).toMatchObject({
			path: ".shipfr/issues/ATL-1-one.md",
			field: "body",
			pattern: "github_token",
		});
		expect(error.message).toBe(
			`ATL-1's body would hold a secret (github_token, line ${details.line}), so nothing was written.`,
		);
	});

	it("names another file by its path", async () => {
		const { api } = atlas();
		const error = refused(
			await api.addComment({
				scope,
				ref: "ATL-1",
				body: `Key:\n${PLANTED.github_token}\n`,
				author: { actor: "dana", via: "cli" },
			}),
		);
		expect(error.message).toMatch(
			/^The body of \.shipfr\/comments\/ATL-1-c1\.md would hold a secret \(github_token, line \d+\), so nothing was written\.$/,
		);
	});

	it("doesn't block an edit to a file that already held a secret added outside ShipFR", async () => {
		const { api, content } = atlas();
		content.issue(ROOT, "ATL-1-one.md", `${issueText(1)}Old key: ${PLANTED.npm_token}\n`);
		const edited = value(await api.editIssue({ scope, ref: "ATL-1", title: "Renamed" }));
		expect(edited.issue.title).toBe("Renamed");
	});

	it("refuses an allow_secret that isn't true or false", async () => {
		const { api } = atlas();
		const error = refused(
			await api.createIssue({
				scope,
				title: "x",
				allow_secret: "yes" as unknown as boolean,
			}),
		);
		expect(error).toMatchObject({ code: "invalid_input", details: { field: "allow_secret" } });
	});

	it("says nothing extra on a write with allow_secret that adds no secret, and marks no change", async () => {
		const { api, events } = atlas();
		const made = await api.createIssue({ scope, title: "Plain", allow_secret: true });
		expect(made.ok && made.warnings.map((each) => each.code)).not.toContain(
			"content.secret_allowed",
		);
		expect(events.changes.some((change) => change.allow_secret === true)).toBe(false);
	});

	it("refuses a project whose name or description holds a secret before anything is made", async () => {
		const { api } = atlas();
		const error = refused(
			await api.createProject({ key: "LEAK", description: `Uses ${PLANTED.github_token}` }),
		);
		expect(error).toMatchObject({
			code: "content.secret",
			details: { path: ".shipfr/project.md", field: "description", pattern: "github_token" },
		});
	});
});

describe("a file that holds a secret", () => {
	it("is warned content.secret_suspected where it is, without its value, by issue show and project show", async () => {
		const { api, content } = atlas();
		content.issue(
			ROOT,
			"ATL-1-one.md",
			`${issueText(1, { title: `"Key ${PLANTED.aws_access_key}"` })}Deploy with:\n\n${PLANTED.github_token}\n`,
		);
		const shown = value(await api.showIssue({ scope, ref: "ATL-1" }));
		const warnings = shown.issue.diagnostics.filter(
			(each) => each.code === "content.secret_suspected",
		);
		expect(warnings.map((each) => [each.severity, each.details])).toMatchObject([
			[
				"warning",
				{ path: ".shipfr/issues/ATL-1-one.md", field: "title", pattern: "aws_access_key" },
			],
			["warning", { path: ".shipfr/issues/ATL-1-one.md", field: "body", pattern: "github_token" }],
		]);
		expect(JSON.stringify(warnings)).not.toContain(PLANTED.github_token);
		expect(JSON.stringify(warnings)).not.toContain(PLANTED.aws_access_key);
		expect(shown.issue.valid).toBe(true);

		content.descriptor(
			ROOT,
			`${descriptorText(ATLAS_UID, "ATL", "Atlas")}Overview with ${PLANTED.slack_token}.\n`,
		);
		const project = value(await api.showProject(scope));
		expect(
			project.diagnostics
				.filter((each) => each.code === "content.secret_suspected")
				.map((each) => each.details),
		).toMatchObject([{ path: ".shipfr/project.md", field: "body", pattern: "slack_token" }]);
	});
});
