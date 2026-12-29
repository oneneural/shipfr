import type { Outcome, SecretDetails, ShipfrError } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { createShipfr } from "../src/index.ts";
import { fieldAt, secretsOfFile, suspectedInText } from "../src/secret-writes.ts";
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

/** ATL-1's revision as shown now: a whole body, or a section set, replaces only the text read (ADR 0035). */
async function issueRevision(api: Api): Promise<string> {
	const shown = await api.showIssue({ scope, ref: "ATL-1" });
	return shown.ok ? (shown.value.issue.revision ?? "") : "";
}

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
		write: async (api, text, allow) =>
			api.editIssue({
				scope,
				ref: "ATL-1",
				body: `Context:\n\n${text}\n`,
				expected_revision: await issueRevision(api),
				...allowed(allow),
			}),
	},
	{
		name: "issue edit (title)",
		oneLine: true,
		write: (api, text, allow) =>
			api.editIssue({ scope, ref: "ATL-1", title: `Key ${text}`, ...allowed(allow) }),
	},
	{
		name: "issue note",
		write: async (api, text, allow) =>
			api.editIssue({
				scope,
				ref: "ATL-1",
				section: { name: "notes", mode: "set", text },
				expected_revision: await issueRevision(api),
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
			await api.editIssue({
				scope,
				ref: "ATL-1",
				body: `One.\n\n${PLANTED.github_token}\n`,
				expected_revision: await issueRevision(api),
			}),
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

// SHIP-550: YAML writes a tab as `\\t` and a line break as `\\n`, whose letter stands right before the token.
describe("a secret after a tab or a line break", () => {
	const HIDDEN = [
		["a tab", "Key:\t"],
		["a line break", "Key:\n"],
		["a letter YAML escapes", "Clé"],
	] as const;
	const author = { actor: "dana", via: "cli" };
	/** Every input that ends as a value of a frontmatter, beside the paths whose text is a body. */
	const VALUES: typeof PATHS = [
		{
			name: "issue evidence (source)",
			write: (api, text, allow) =>
				api.addEvidence({
					scope,
					ref: "ATL-1",
					criteria: ["AC-1"],
					outcome: "passed",
					source: text,
					author,
					...allowed(allow),
				}),
		},
		{
			name: "issue ask (option label)",
			write: (api, text, allow) =>
				api.askRequest({
					scope,
					ref: "ATL-1",
					kind: "decision",
					title: "Which?",
					options: [
						{ key: "a", label: text },
						{ key: "b", label: "Other" },
					],
					author,
					...allowed(allow),
				}),
		},
		{
			name: "issue label",
			write: (api, text, allow) =>
				api.editIssue({ scope, ref: "ATL-1", add_labels: [text], ...allowed(allow) }),
		},
		{
			name: "milestone title",
			write: (api, text, allow) => api.createMilestone({ scope, title: text, ...allowed(allow) }),
		},
		{
			name: "project description",
			write: (api, text, allow) =>
				api.createProject({ key: "LEAK", description: text, ...allowed(allow) }),
		},
		{
			name: "release title",
			write: (api, text, allow) =>
				api.createRelease({ scope, version: "1.0.0", title: text, ...allowed(allow) }),
		},
	];
	const secret = PLANTED.github_token;

	for (const path of [...PATHS, ...VALUES]) {
		for (const [what, before] of HIDDEN) {
			it(`${path.name}: is refused after ${what}, and nothing is written`, async () => {
				const { api, content, events } = atlas();
				content.issue(
					ROOT,
					"ATL-1-one.md",
					`${issueText(1)}## Acceptance criteria\n\n- [ ] AC-1 Works\n`,
				);
				const held = files(content);
				const error = refused(await path.write(api, `${before}${secret}`));
				// A value that must be one line is refused for that.
				expect(["content.secret", "invalid_input"]).toContain(error.code);
				if (error.code === "content.secret") {
					expect(error.details).toMatchObject({ pattern: "github_token" });
				}
				expect(JSON.stringify(error)).not.toContain(secret);
				expect(files(content)).toBe(held);
				expect(events.changes).toStrictEqual([]);
			});
		}
	}

	it("names the field and the line, and allow_secret writes it with a warning", async () => {
		const { api, content } = atlas();
		content.issue(
			ROOT,
			"ATL-1-one.md",
			`${issueText(1)}## Acceptance criteria\n\n- [ ] AC-1 Works\n`,
		);
		const [evidence] = VALUES;
		if (evidence === undefined) throw new Error("no path");
		const error = refused(await evidence.write(api, `CI\t${secret}`));
		const { line } = error.details as unknown as SecretDetails;
		expect(error.message).toBe(
			`The source of .shipfr/evidence/ATL-1-ev1.md would hold a secret (github_token, line ${line}), so nothing was written.`,
		);
		const written = await evidence.write(api, `CI\t${secret}`, true);
		if (!written.ok) throw new Error(JSON.stringify(written.error));
		expect(written.warnings).toMatchObject([
			{ code: "content.secret_allowed", line, details: { field: "source", line } },
		]);
	});

	const file = (...lines: string[]): string => ["---", ...lines, "---", "", "Body.", ""].join("\n");

	it("is found in a value, a list, a nested mapping and a key, each where it is", () => {
		const text = file(
			'title: "One"',
			`source: "CI\\t${secret}"`,
			"labels:",
			'  - "plain"',
			`  - "x\\n${PLANTED.npm_token}"`,
			"extra:",
			`  inner: { "k\\t${PLANTED.stripe_key}": 1 }`,
			`"n\\t${PLANTED.aws_access_key}": 1`,
		);
		expect(
			secretsOfFile(text).map(({ pattern, field, line }) => [pattern, field, line]),
		).toStrictEqual([
			["github_token", "source", 3],
			["npm_token", "labels", 6],
			["stripe_key", "extra", 8],
			["aws_access_key", "frontmatter", 9],
		]);
		expect(suspectedInText("docs/a.md", text)).toHaveLength(4);
	});

	it("is one secret when the text and the value both show it", () => {
		expect(secretsOfFile(file(`a: "x\\ty ${secret}"`))).toHaveLength(1);
		const key = JSON.stringify(planted.privateKeyBlock());
		expect(secretsOfFile(file(`a: ${key}`))).toHaveLength(1);
	});

	it("is not new when the file held it, however it was written", async () => {
		const { api, content } = atlas();
		const held = issueText(1).replace("\n---\n", `\nnotes_x: "a\\t${secret}"\n---\n`);
		content.issue(ROOT, "ATL-1-one.md", held);
		value(await api.editIssue({ scope, ref: "ATL-1", title: "Renamed" }));
		const moved = await api.editIssue({
			scope,
			ref: "ATL-1",
			body: `Now here: ${secret}\n`,
			expected_revision: await issueRevision(api),
		});
		expect(moved.ok).toBe(true);
	});

	it("is no alarm for text that only looks escaped, or for frontmatter that can't be read", () => {
		expect(secretsOfFile(file(`a: 'C:\\t${secret}'`))).toStrictEqual([]);
		expect(secretsOfFile(file(`a: "x\\t${secret}`))).toStrictEqual([]);
		expect(secretsOfFile(`Body only: \\t${secret}\n`)).toStrictEqual([]);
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

describe("the other files a write makes (ADR 0033)", () => {
	it("project add --init: refuses a name that holds a secret before the descriptor is made", async () => {
		const { api, content } = atlas();
		content.folder("/dev/new");
		const error = refused(
			await api.addProject({ cwd: "/dev/new", init: { key: "NEW", name: `New ${TOKEN}` } }),
		);
		expect(error).toMatchObject({
			code: "content.secret",
			details: { path: ".shipfr/project.md", field: "name", pattern: "shipfr_credential" },
		});
		expect(JSON.stringify(error)).not.toContain(TOKEN);
		expect(content.descriptors.has("/dev/new")).toBe(false);
		const added = value(
			await api.addProject({
				cwd: "/dev/new",
				init: { key: "NEW", name: `New ${TOKEN}` },
				allow_secret: true,
			}),
		);
		expect(added.project.key).toBe("NEW");
		expect(content.descriptors.has("/dev/new")).toBe(true);
	});

	it("a writer that can't say allow_secret refuses with a hint that doesn't offer it", async () => {
		const { api, content } = atlas();
		content.folder(`${ROOT}/${PLANTED.npm_token}`);
		const before = files(content);
		const error = refused(await api.mountDocs({ scope, path: PLANTED.npm_token }));
		expect(error.code).toBe("content.secret");
		expect(error.hint).not.toContain("allow_secret");
		expect(files(content)).toBe(before);
	});
});

describe("a project file other than an issue that holds a secret (ADR 0033)", () => {
	const holder = { token: "h".repeat(43), actor: "agent-a", via: "mcp claude-code" };

	it("is warned by the comment, document, execution and request reads, without the value", async () => {
		const { api } = atlas();
		const secret = PLANTED.github_token;
		const warned = (diagnostics: readonly { code: string; details?: unknown }[]) =>
			diagnostics.filter((each) => each.code === "content.secret_suspected");
		const only = { allow_secret: true } as const;

		value(
			await api.addComment({
				scope,
				ref: "ATL-1",
				body: `Key ${secret}\n`,
				author: { actor: "dana", via: "cli" },
				...only,
			}),
		);
		const [comment] = value(await api.listComments({ scope, ref: "ATL-1" })).comments;
		expect(warned(comment?.diagnostics ?? [])).toMatchObject([
			{ details: { path: ".shipfr/comments/ATL-1-c1.md", field: "body", pattern: "github_token" } },
		]);

		value(await api.createDoc({ scope, path: "docs/keys.md", body: `Key ${secret}\n`, ...only }));
		const doc = value(await api.showDoc({ scope, path: "docs/keys.md" })).document;
		expect(warned(doc.diagnostics)).toMatchObject([
			{ details: { path: "docs/keys.md", field: "body", pattern: "github_token" } },
		]);

		value(await api.startExecution({ scope, ref: "ATL-1", holder }));
		value(
			await api.submitIssue({ scope, ref: "ATL-1", holder, summary: `Used ${secret}.`, ...only }),
		);
		const execution = value(await api.showExecution({ scope, ref: "ATL-1-e1" })).execution;
		expect(warned(execution.diagnostics)).toMatchObject([
			{
				details: { path: ".shipfr/executions/ATL-1-e1.md", field: "body", pattern: "github_token" },
			},
		]);

		const asked = value(
			await api.askRequest({
				scope,
				ref: "ATL-1",
				kind: "question",
				title: "Which key?",
				body: `This one: ${secret}\n`,
				author: { actor: "dana", via: "cli" },
				...only,
			}),
		);
		const request = value(await api.showRequest({ scope, id: asked.request.id ?? "" })).request;
		expect(warned(request.diagnostics)).toMatchObject([
			{ details: { field: "body", pattern: "github_token" } },
		]);
		for (const each of [
			comment?.diagnostics,
			doc.diagnostics,
			execution.diagnostics,
			request.diagnostics,
		]) {
			expect(JSON.stringify(each)).not.toContain(secret);
		}
	});

	it("names a frontmatter key that is itself a secret generically, never by the key", async () => {
		const { api, content } = atlas();
		content.issue(
			ROOT,
			"ATL-1-one.md",
			issueText(1).replace("\n---\n", `\n${PLANTED.github_token}: yes\n---\n`),
		);
		const warnings = value(await api.showIssue({ scope, ref: "ATL-1" })).issue.diagnostics.filter(
			(each) => each.code === "content.secret_suspected",
		);
		expect(warnings.map((each) => each.details)).toMatchObject([
			{ field: "frontmatter", pattern: "github_token" },
		]);
		expect(JSON.stringify(warnings)).not.toContain(PLANTED.github_token);
		expect(fieldAt(`---\n${PLANTED.github_token}: yes\n---\n`, 2)).toBe("frontmatter");
		expect(fieldAt(`---\n${TOKEN}: yes\n---\n`, 2, [TOKEN])).toBe("frontmatter");
	});

	it("warns of ShipFR's own live credential written outside it, by issue show and project show", async () => {
		const { api, content } = atlas();
		content.issue(ROOT, "ATL-1-one.md", `${issueText(1)}Token: ${TOKEN}\n`);
		content.descriptor(ROOT, `${descriptorText(ATLAS_UID, "ATL", "Atlas")}Token: ${TOKEN}\n`);
		const suspected = (diagnostics: readonly { code: string; details?: unknown }[]) =>
			diagnostics
				.filter((each) => each.code === "content.secret_suspected")
				.map((each) => each.details);
		const issue = value(await api.showIssue({ scope, ref: "ATL-1" })).issue;
		expect(suspected(issue.diagnostics)).toMatchObject([
			{ path: ".shipfr/issues/ATL-1-one.md", field: "body", pattern: "shipfr_credential" },
		]);
		const project = value(await api.showProject(scope));
		expect(suspected(project.diagnostics)).toMatchObject([
			{ path: ".shipfr/project.md", field: "body", pattern: "shipfr_credential" },
		]);
		expect(JSON.stringify([issue.diagnostics, project.diagnostics])).not.toContain(TOKEN);
	});

	it("looks for the live credential in the show's own read of each file, never a second one", async () => {
		const reads = async (live: readonly string[]): Promise<Record<string, number>> => {
			const content = new MemoryContent().descriptor(
				ROOT,
				`${descriptorText(ATLAS_UID, "ATL", "Atlas")}Token: ${TOKEN}\n`,
			);
			content.issue(ROOT, "ATL-1-one.md", `${issueText(1)}Token: ${TOKEN}\n`);
			const count: Record<string, number> = { descriptor: 0, issue: 0 };
			const readDescriptor = content.readDescriptor.bind(content);
			const readIssueFile = content.readIssueFile.bind(content);
			content.readDescriptor = (root) => {
				count.descriptor = (count.descriptor ?? 0) + 1;
				return readDescriptor(root);
			};
			content.readIssueFile = (root, name) => {
				count.issue = (count.issue ?? 0) + 1;
				return readIssueFile(root, name);
			};
			const ports = memoryPorts(
				content,
				new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
			);
			const api = createShipfr({ ...ports, credentials: { live: () => live } });
			const warned = (diagnostics: readonly { code: string }[]) =>
				diagnostics.filter((each) => each.code === "content.secret_suspected").length;
			const issue = value(await api.showIssue({ scope, ref: "ATL-1" })).issue;
			const project = value(await api.showProject(scope));
			expect([warned(issue.diagnostics), warned(project.diagnostics)]).toStrictEqual(
				live.length === 0 ? [0, 0] : [1, 1],
			);
			return count;
		};
		const withLive = await reads([TOKEN]);
		expect(withLive.issue).toBeGreaterThan(0);
		expect(withLive.descriptor).toBeGreaterThan(0);
		expect(withLive).toStrictEqual(await reads([]));
	});
});
