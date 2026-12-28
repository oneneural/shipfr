import type { ClaimHolder, Outcome, ShipfrError } from "@shipfr/contracts";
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

// SHIP-335.3, ADR 0030: a dispatch key names one attempt for good, per project, in its frontmatter; a start with a key
// an attempt has returns that attempt in any state and writes nothing. `retry_of` chains an issue's attempts.

const ROOT = "/dev/atlas";
const scope = { cwd: ROOT };
const A: ClaimHolder = { token: "a".repeat(43), actor: "dana", via: "cli" };
const B: ClaimHolder = { token: "b".repeat(43), actor: "eli", via: "cli" };

function atlas(content = seeded()) {
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	ports.locks.queue = true;
	let now = Date.parse("2026-12-07T10:00:00.000Z");
	let next = 0x701;
	const api = createShipfr({
		...ports,
		clock: { now: () => new Date(now) },
		ids: { uuid: () => uid(next++) },
	});
	return {
		ports,
		api,
		content,
		tick: (ms: number) => {
			now += ms;
		},
		files: () => [...(content.executions.get(ROOT)?.keys() ?? [])].sort(),
		file: (name: string) => content.executionText(ROOT, name),
	};
}

function seeded(): MemoryContent {
	return new MemoryContent()
		.descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas"))
		.issue(ROOT, "ATL-42-login.md", issueText(42))
		.issue(ROOT, "ATL-43-other.md", issueText(43));
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected a failure, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

describe("a dispatch key starts an attempt once (SHIP-335.3)", () => {
	it("writes the key into the attempt's frontmatter, and a resend returns it and writes nothing", async () => {
		const { api, ports, content, files, file } = atlas();
		const first = value(
			await api.startExecution({
				scope,
				ref: "ATL-42",
				holder: A,
				dispatch_key: "run-7/ATL-42:a_1.0",
			}),
		);
		expect(first).toMatchObject({
			change: "started",
			execution: { id: "ATL-42-e1", dispatch_key: "run-7/ATL-42:a_1.0" },
		});
		expect(first.dispatched).toBeUndefined();
		expect(file("ATL-42-e1.md")).toContain('\ndispatch_key: "run-7/ATL-42:a_1.0"\n');
		const writes = content.executionWrites.length;
		const events = ports.events.changes.length;
		const again = value(
			await api.startExecution({
				scope,
				ref: "ATL-42",
				holder: A,
				dispatch_key: "run-7/ATL-42:a_1.0",
			}),
		);
		expect(again).toMatchObject({
			change: "unchanged",
			dispatched: true,
			claim: { actor: "dana", generation: 1 },
			execution: { id: "ATL-42-e1", state: "running" },
		});
		expect(content.executionWrites.length).toBe(writes);
		expect(ports.events.changes.length).toBe(events);
		expect(files()).toStrictEqual(["ATL-42-e1.md"]);
	});

	it("returns an ended attempt as it is, claiming nothing, from every way of starting", async () => {
		const { api, ports, files } = atlas();
		value(await api.startExecution({ scope, ref: "ATL-42", holder: A, dispatch_key: "k1" }));
		value(await api.releaseClaim({ scope, ref: "ATL-42", holder: A }));
		const events = ports.events.changes.length;
		const started = value(
			await api.startExecution({ scope, ref: "ATL-42", holder: B, dispatch_key: "k1" }),
		);
		expect(started).toMatchObject({
			change: "unchanged",
			dispatched: true,
			claim: null,
			execution: { id: "ATL-42-e1", state: "released" },
		});
		// Naming another issue still gives the key's attempt: one key, one attempt.
		const claimed = value(
			await api.claimIssue({ scope, ref: "ATL-43", holder: B, start: true, dispatch_key: "k1" }),
		);
		expect(claimed).toMatchObject({
			issue: { id: "ATL-42" },
			change: "none",
			claim: null,
			execution: { change: "unchanged", dispatched: true, execution: { id: "ATL-42-e1" } },
		});
		const next = value(
			await api.nextIssue({ scope, holder: B, claim: true, start: true, dispatch_key: "k1" }),
		);
		expect(next).toMatchObject({
			issue: { id: "ATL-42", status: "todo" },
			claim: null,
			execution: {
				change: "unchanged",
				dispatched: true,
				execution: { id: "ATL-42-e1", state: "released" },
			},
		});
		expect(ports.events.changes.length).toBe(events);
		expect(files()).toStrictEqual(["ATL-42-e1.md"]);
		expect(value(await api.showIssue({ scope, ref: "ATL-42" })).claim).toBeNull();
		expect(value(await api.showIssue({ scope, ref: "ATL-43" })).claim).toBeNull();
	});

	it("gives one attempt to two starts with one key at once", async () => {
		const { api, files } = atlas();
		const [one, two] = await Promise.all([
			api.startExecution({ scope, ref: "ATL-42", holder: A, dispatch_key: "same" }),
			api.claimIssue({ scope, ref: "ATL-42", holder: B, start: true, dispatch_key: "same" }),
		]);
		expect(value(one)).toMatchObject({ change: "started", execution: { id: "ATL-42-e1" } });
		expect(value(two)).toMatchObject({
			change: "none",
			claim: null,
			execution: { dispatched: true, execution: { id: "ATL-42-e1" } },
		});
		expect(files()).toStrictEqual(["ATL-42-e1.md"]);
	});

	it("finds the key in the files alone: a new runtime store gives the same attempt", async () => {
		const first = atlas();
		value(await first.api.startExecution({ scope, ref: "ATL-42", holder: A, dispatch_key: "k1" }));
		// The same files with an empty runtime store: runtime.sqlite moved aside, or another machine.
		const moved = atlas(first.content);
		const again = value(
			await moved.api.startExecution({ scope, ref: "ATL-42", holder: A, dispatch_key: "k1" }),
		);
		expect(again).toMatchObject({
			dispatched: true,
			claim: null,
			execution: { id: "ATL-42-e1", state: "orphaned" },
		});
		expect(moved.files()).toStrictEqual(["ATL-42-e1.md"]);
	});

	it("finds a key the file spells with a YAML escape, and not one only its body names", async () => {
		const { api, content, file, files } = atlas();
		value(await api.startExecution({ scope, ref: "ATL-42", holder: A, dispatch_key: "ci:run-7" }));
		value(await api.releaseClaim({ scope, ref: "ATL-42", holder: A }));
		// Edited by hand: the same key, its colon escaped; and a body that names another key.
		const text = file("ATL-42-e1.md").replace(
			'dispatch_key: "ci:run-7"',
			'dispatch_key: "ci\\x3arun-7"',
		);
		expect(text).toContain("ci\\x3arun-7");
		content.execution(ROOT, "ATL-42-e1.md", `${text}\nci:run-8 was never sent.\n`);
		const again = value(
			await api.startExecution({ scope, ref: "ATL-42", holder: A, dispatch_key: "ci:run-7" }),
		);
		expect(again).toMatchObject({ dispatched: true, execution: { id: "ATL-42-e1" } });
		const other = value(
			await api.startExecution({ scope, ref: "ATL-42", holder: A, dispatch_key: "ci:run-8" }),
		);
		expect(other).toMatchObject({ change: "started", execution: { id: "ATL-42-e2" } });
		expect(files()).toStrictEqual(["ATL-42-e1.md", "ATL-42-e2.md"]);
	});

	it("refuses a key of the wrong form, and a key or retry_of without a start", async () => {
		const { api, files } = atlas();
		for (const key of ["", "x".repeat(201), "has space", "naïve", "a#b", 7]) {
			expect(
				error(
					await api.startExecution({
						scope,
						ref: "ATL-42",
						holder: A,
						dispatch_key: key as string,
					}),
				),
				JSON.stringify(key),
			).toMatchObject({ code: "invalid_input", details: { field: "dispatch_key" } });
		}
		expect(
			value(
				await api.startExecution({
					scope,
					ref: "ATL-42",
					holder: A,
					dispatch_key: "x".repeat(200),
				}),
			).change,
		).toBe("started");
		expect(
			error(await api.claimIssue({ scope, ref: "ATL-43", holder: A, dispatch_key: "k" })),
		).toMatchObject({ code: "invalid_input", details: { field: "dispatch_key" } });
		expect(
			error(await api.claimIssue({ scope, ref: "ATL-43", holder: A, retry_of: "ATL-43-e1" })),
		).toMatchObject({ code: "invalid_input", details: { field: "retry_of" } });
		expect(
			error(await api.nextIssue({ scope, holder: A, claim: true, dispatch_key: "k" })),
		).toMatchObject({ code: "invalid_input", details: { field: "dispatch_key" } });
		expect(
			error(await api.startExecution({ scope, ref: "ATL-43", holder: A, retry_of: "e1" })),
		).toMatchObject({ code: "invalid_input", details: { field: "retry_of" } });
		expect(files()).toStrictEqual(["ATL-42-e1.md"]);
	});

	it("refuses a keyed start over the caller's live attempt started without the key", async () => {
		const { api, files } = atlas();
		value(await api.startExecution({ scope, ref: "ATL-42", holder: A }));
		const refused = error(
			await api.startExecution({ scope, ref: "ATL-42", holder: A, dispatch_key: "k2" }),
		);
		expect(refused).toMatchObject({
			code: "invalid_input",
			details: { field: "dispatch_key", reason: "live_execution", execution: "ATL-42-e1" },
		});
		expect(files()).toStrictEqual(["ATL-42-e1.md"]);
		expect(value(await api.showIssue({ scope, ref: "ATL-42" })).claim).toMatchObject({
			generation: 1,
		});
		// Released, the next keyed start opens its own attempt.
		value(await api.releaseClaim({ scope, ref: "ATL-42", holder: A }));
		expect(
			value(await api.startExecution({ scope, ref: "ATL-42", holder: A, dispatch_key: "k2" }))
				.execution.id,
		).toBe("ATL-42-e2");
	});

	it("chains an issue's attempts by retry_of in show and list", async () => {
		const { api, file } = atlas();
		value(await api.startExecution({ scope, ref: "ATL-42", holder: A, dispatch_key: "first" }));
		value(await api.releaseClaim({ scope, ref: "ATL-42", holder: A }));
		const retried = value(
			await api.startExecution({
				scope,
				ref: "ATL-42",
				holder: B,
				dispatch_key: "ATL-42-e1-c1",
				retry_of: "atl-42-E1",
			}),
		);
		expect(retried.execution).toMatchObject({ id: "ATL-42-e2", retry_of: "ATL-42-e1" });
		expect(file("ATL-42-e2.md")).toContain(
			'\ndispatch_key: "ATL-42-e1-c1"\nretry_of: "ATL-42-e1"\n',
		);
		const chain = [
			{ id: "ATL-42-e1", state: "released", retry_of: null },
			{ id: "ATL-42-e2", state: "running", retry_of: "ATL-42-e1" },
		];
		for (const ref of ["ATL-42-e1", "ATL-42-e2", "ATL-42"]) {
			expect(value(await api.showExecution({ scope, ref })).attempts, ref).toMatchObject(chain);
		}
		const listed = value(await api.listExecutions({ scope, issue: "ATL-42" })).executions;
		expect(listed.map((row) => [row.id, row.retry_of, row.dispatch_key])).toStrictEqual([
			["ATL-42-e2", "ATL-42-e1", "ATL-42-e1-c1"],
			["ATL-42-e1", null, "first"],
		]);
		// An attempt nothing retries is a chain of one.
		value(await api.startExecution({ scope, ref: "ATL-43", holder: A }));
		expect(value(await api.showExecution({ scope, ref: "ATL-43-e1" })).attempts).toMatchObject([
			{ id: "ATL-43-e1", retry_of: null },
		]);
	});

	it("refuses a retry_of that isn't an attempt at the same issue, writing nothing", async () => {
		const { api, files } = atlas();
		value(await api.startExecution({ scope, ref: "ATL-43", holder: A }));
		for (const retry of ["ATL-42-e9", "ATL-43-e1"]) {
			expect(
				error(await api.startExecution({ scope, ref: "ATL-42", holder: B, retry_of: retry })),
				retry,
			).toMatchObject({ code: "invalid_input", details: { field: "retry_of", retry_of: retry } });
		}
		expect(files()).toStrictEqual(["ATL-43-e1.md"]);
		expect(value(await api.showIssue({ scope, ref: "ATL-42" })).claim).toBeNull();
	});

	it("reads a file's broken dispatch key or retry_of as absent, with a warning, the file still valid", async () => {
		const { api, content, file } = atlas();
		value(await api.startExecution({ scope, ref: "ATL-42", holder: A }));
		const text = file("ATL-42-e1.md").replace(
			"\nstarted_at:",
			'\ndispatch_key: "bad key"\nretry_of: 12\nstarted_at:',
		);
		content.execution(ROOT, "ATL-42-e1.md", text);
		const shown = value(await api.showExecution({ scope, ref: "ATL-42-e1" })).execution;
		expect(shown).toMatchObject({ dispatch_key: null, retry_of: null });
		expect(shown.diagnostics.map((d) => [d.code, d.severity])).toStrictEqual([
			["execution.dispatch_ignored", "warning"],
			["execution.dispatch_ignored", "warning"],
		]);
		// Still the holder's to append to.
		value(await api.postProgress({ scope, ref: "ATL-42", holder: A, summary: "Going on." }));
	});
});

describe("dispatch keys after the PR 213 review (SHIP-335.4)", () => {
	const HERDR = { name: "herdr", controls: ["cancel", "retry"] } as const;

	it("refuses a dispatch key, retry_of, runner, workspace or folder on next without a claim", async () => {
		const { api } = atlas();
		for (const [field, extra] of [
			["dispatch_key", { dispatch_key: "k" }],
			["retry_of", { retry_of: "ATL-42-e1" }],
			["runner", { runner: HERDR }],
			["workspace", { workspace: { branch: "main" } }],
			["folder", { folder: "/dev/atlas" }],
		] as const) {
			expect(error(await api.nextIssue({ scope, ...extra }))).toMatchObject({
				code: "invalid_input",
				details: { field },
			});
		}
	});

	it("keys next's idempotency receipt by the dispatch key too", async () => {
		const { api, files } = atlas();
		const key = "0b5c2f4e-7a1d-4c3b-9e8f-112233445566";
		const ask = { scope, holder: A, claim: true, start: true, idempotency_key: key } as const;
		value(await api.nextIssue({ ...ask, dispatch_key: "k1" }));
		expect(value(await api.nextIssue({ ...ask, dispatch_key: "k1" })).execution?.execution.id).toBe(
			files()[0]?.slice(0, -3),
		);
		expect(error(await api.nextIssue({ ...ask, dispatch_key: "k2" })).code).toBe(
			"conflict.idempotency_reused",
		);
	});

	it("makes a killed keyed start's file again with the resend's runner, from every way of starting", async () => {
		const starts: Record<string, (api: Api) => Promise<Outcome<unknown>>> = {
			start: (api: Api) =>
				api.startExecution({ scope, ref: "ATL-42", holder: A, runner: HERDR, dispatch_key: "k" }),
			claim: (api: Api) =>
				api.claimIssue({
					scope,
					ref: "ATL-42",
					holder: A,
					start: true,
					runner: HERDR,
					dispatch_key: "k",
				}),
			next: (api: Api) =>
				api.nextIssue({
					scope,
					holder: A,
					claim: true,
					start: true,
					runner: HERDR,
					dispatch_key: "k",
				}),
		};
		for (const [how, start] of Object.entries(starts)) {
			const { api, content, files, file, ports } = atlas();
			value(await start(api));
			const [name] = files();
			if (name === undefined) throw new Error(how);
			// The start was killed after its claim and row, before its file landed.
			content.executions.get(ROOT)?.delete(name);
			ports.runtime.starts.clear();
			value(await start(api));
			expect(files(), how).toStrictEqual([name]);
			expect(file(name), how).toContain('dispatch_key: "k"');
			expect(file(name), how).toContain('runner:\n  name: "herdr"');
		}
	});

	it("returns a found attempt when its issue file is gone", async () => {
		const { api, content } = atlas();
		value(await api.startExecution({ scope, ref: "ATL-42", holder: A, dispatch_key: "gone" }));
		value(await api.releaseClaim({ scope, ref: "ATL-42", holder: A }));
		content.issues.get(ROOT)?.delete("ATL-42-login.md");
		const started = value(
			await api.startExecution({ scope, ref: "ATL-43", holder: A, dispatch_key: "gone" }),
		);
		expect(started).toMatchObject({
			dispatched: true,
			issue: { id: "ATL-42" },
			execution: { id: "ATL-42-e1" },
		});
		const next = value(
			await api.nextIssue({ scope, holder: A, claim: true, start: true, dispatch_key: "gone" }),
		);
		expect(next).toMatchObject({
			issue: null,
			execution: { dispatched: true, execution: { id: "ATL-42-e1" } },
		});
	});

	it("returns a found attempt when its issue file is ambiguous", async () => {
		const { api, content } = atlas();
		value(await api.startExecution({ scope, ref: "ATL-42", holder: A, dispatch_key: "twice" }));
		value(await api.releaseClaim({ scope, ref: "ATL-42", holder: A }));
		const issues = content.issues.get(ROOT);
		const login = issues?.get("ATL-42-login.md");
		if (issues === undefined || login === undefined) throw new Error("no ATL-42");
		// A copy of the issue file: two files now have its ID and UID.
		issues.set("ATL-42-login-copy.md", login);
		const shown = await api.showIssue({ scope, ref: "ATL-42" });
		expect(shown.ok ? null : shown.error.code).toBe("identity.ambiguous_id");
		const started = value(
			await api.startExecution({ scope, ref: "ATL-43", holder: A, dispatch_key: "twice" }),
		);
		expect(started).toMatchObject({
			dispatched: true,
			issue: { id: "ATL-42" },
			execution: { id: "ATL-42-e1" },
		});
		const next = value(
			await api.nextIssue({ scope, holder: A, claim: true, start: true, dispatch_key: "twice" }),
		);
		expect(next).toMatchObject({
			execution: { dispatched: true, execution: { id: "ATL-42-e1" } },
		});
	});

	it("reads the key from a file whose fences carry trailing blanks, as the parser does", async () => {
		for (const [opening, closing] of [
			["--- ", "---"],
			["---\t", "---  "],
			["---", "--- "],
		] as const) {
			const { api, content, file, files } = atlas();
			value(await api.startExecution({ scope, ref: "ATL-42", holder: A, dispatch_key: "k" }));
			value(await api.releaseClaim({ scope, ref: "ATL-42", holder: A }));
			const text = file("ATL-42-e1.md");
			const close = text.indexOf("\n---\n", 4);
			content.execution(
				ROOT,
				"ATL-42-e1.md",
				`${opening}\n${text.slice(4, close)}\n${closing}\n${text.slice(close + 5)}`,
			);
			const how = JSON.stringify([opening, closing]);
			expect(
				value(await api.startExecution({ scope, ref: "ATL-42", holder: A, dispatch_key: "k" })),
				how,
			).toMatchObject({ dispatched: true, execution: { id: "ATL-42-e1" } });
			value(await api.releaseClaim({ scope, ref: "ATL-42", holder: A }));
			expect(
				value(
					await api.nextIssue({ scope, holder: A, claim: true, start: true, dispatch_key: "k" }),
				),
				how,
			).toMatchObject({ execution: { dispatched: true, execution: { id: "ATL-42-e1" } } });
			expect(files(), how).toStrictEqual(["ATL-42-e1.md"]);
		}
	});

	it("parses a file whose dispatch_key value is on the next line", async () => {
		const { api, content, file } = atlas();
		value(await api.startExecution({ scope, ref: "ATL-42", holder: A, dispatch_key: "ci:run-7" }));
		value(await api.releaseClaim({ scope, ref: "ATL-42", holder: A }));
		const text = file("ATL-42-e1.md").replace(
			'dispatch_key: "ci:run-7"',
			'dispatch_key:\n  "ci\\x3arun-7"',
		);
		expect(text).not.toContain("ci:run-7");
		content.execution(ROOT, "ATL-42-e1.md", text);
		expect(
			value(
				await api.startExecution({ scope, ref: "ATL-42", holder: A, dispatch_key: "ci:run-7" }),
			),
		).toMatchObject({ dispatched: true, execution: { id: "ATL-42-e1" } });
	});

	it("reads the key from the frontmatter, however it is quoted, and never from the body", async () => {
		const spellings: readonly [string, string][] = [
			["'k-1'", "k-1"],
			["k-1 # set by hand", "k-1"],
			['"k-1"   # quoted, with a comment', "k-1"],
		];
		for (const [spelled, key] of spellings) {
			const { api, content, file, ports } = atlas();
			value(await api.startExecution({ scope, ref: "ATL-42", holder: A, dispatch_key: "seed" }));
			value(await api.releaseClaim({ scope, ref: "ATL-42", holder: A }));
			content.execution(
				ROOT,
				"ATL-42-e1.md",
				file("ATL-42-e1.md").replace('dispatch_key: "seed"', `dispatch_key: ${spelled}`),
			);
			// An attempt from elsewhere: only its file has the key.
			ports.runtime.starts.clear();
			expect(
				value(await api.startExecution({ scope, ref: "ATL-42", holder: A, dispatch_key: key })),
				spelled,
			).toMatchObject({ dispatched: true, execution: { id: "ATL-42-e1" } });
		}
		// A short key many files' text contains matches only the file that names it.
		const { api, content, file, files } = atlas();
		value(await api.startExecution({ scope, ref: "ATL-42", holder: A, dispatch_key: "a" }));
		value(await api.releaseClaim({ scope, ref: "ATL-42", holder: A }));
		value(await api.startExecution({ scope, ref: "ATL-43", holder: A, dispatch_key: "abc" }));
		content.execution(
			ROOT,
			"ATL-43-e1.md",
			`${file("ATL-43-e1.md")}
dispatch_key: "a"
`,
		);
		expect(
			value(await api.startExecution({ scope, ref: "ATL-43", holder: A, dispatch_key: "a" })),
		).toMatchObject({ dispatched: true, execution: { id: "ATL-42-e1" } });
		expect(files()).toStrictEqual(["ATL-42-e1.md", "ATL-43-e1.md"]);
	});

	it("looks for a keyed next's key once", async () => {
		const { api, content } = atlas();
		const read = content.readExecutionTexts.bind(content);
		let scans = 0;
		content.readExecutionTexts = (root: string) => {
			scans += 1;
			return read(root);
		};
		value(
			await api.nextIssue({ scope, holder: A, claim: true, start: true, dispatch_key: "once" }),
		);
		expect(scans).toBe(1);
	});
});

type Api = ReturnType<typeof atlas>["api"];
