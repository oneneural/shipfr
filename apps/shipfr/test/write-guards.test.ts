import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	API_GUARD,
	API_ROUTES,
	type ApiGuard,
	type Outcome,
	type ShipfrApi,
	type WriteMethod,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { failed, machine, snapshot, success } from "./harness.ts";
import { startService } from "./service-harness.ts";

// ADR 0035, a guard on every write. A whole-body replace, a section set, regenerated release notes and a view's
// removal need the revision read: without one they are invalid_input (details.reason revision_required) over HTTP and
// the CLI, in-process and through the service, naming the show command, with nothing written. And every route that
// takes a revision refuses a stale one with 409, writing nothing: here over HTTP for each that a project can be set up
// for in one step, and for the rest by the test named in ELSEWHERE, which this file checks still exists.

const STALE = `sha256:${"0".repeat(64)}`;
const scope = (cwd: string) => ({ scope: { cwd } });

/** The methods whose guard, or a mode of it, reads a revision the caller sends. */
function revisionGuarded(): WriteMethod[] {
	const reads = (guard: Pick<ApiGuard, "class" | "fields">): boolean =>
		(guard.class === "revision_required" || guard.class === "revision_optional") &&
		guard.fields.length > 0;
	return (Object.entries(API_GUARD) as [WriteMethod, ApiGuard][])
		.filter(([, guard]) => reads(guard) || (guard.modes ?? []).some(reads))
		.map(([method]) => method)
		.sort();
}

/** Guarded routes whose stale case needs more than one step to set up, and the test that covers it. */
const ELSEWHERE: Readonly<Partial<Record<WriteMethod, readonly [file: string, title: string]>>> = {
	bulkEditIssues: [
		"packages/core/test/bulk-edit.test.ts",
		"fails a stale item alone and applies the others",
	],
	submitIssue: [
		"packages/core/test/submit.test.ts",
		"refuses a stale revision and bad text before writing",
	],
	useWorkflow: [
		"packages/core/test/workflows.test.ts",
		"checks the expected revision and answers a repeated key with the first result",
	],
	renameDoc: [
		"packages/core/test/rename-doc.test.ts",
		"refuses the whole rename, with nothing written, when a file changed since the plan",
	],
	upgradeProject: [
		"packages/core/test/upgrade.test.ts",
		"refuses a plan that changed since the dry run, writing nothing (upgrade.stale_plan)",
	],
	importBacklog: [
		"packages/core/test/import-backlog.test.ts",
		"refuses an import into a project that changed since the dry run, writing nothing",
	],
	importBundle: [
		"packages/core/test/import-bundle.test.ts",
		"refuses a stale bundle or config revision, writing nothing",
	],
	importFile: [
		"packages/core/test/import-file.test.ts",
		"refuses a file or config changed since the dry run, writing nothing (ADR 0035)",
	],
	pruneProject: [
		"packages/core/test/prune.test.ts",
		"keeps a file changed since the list, and goes on with the rest",
	],
	addProject: [
		"packages/core/test/copies.test.ts",
		"is refused on a stale revision, writing nothing",
	],
};

/** Each guarded route run here: its body with a stale revision, and the conflict it answers. */
function staleCases(project: string): Readonly<Partial<Record<WriteMethod, [unknown, string]>>> {
	const s = scope(project);
	const stale = { expected_revision: STALE };
	return {
		editIssue: [{ ...s, ref: "ATL-42", title: "Stale", ...stale }, "conflict.stale_revision"],
		rankIssue: [{ ...s, ref: "ATL-42", to: "top", ...stale }, "conflict.stale_revision"],
		editMilestone: [{ ...s, ref: "m-1", title: "Stale", ...stale }, "conflict.stale_revision"],
		editEpic: [{ ...s, ref: "epic-1", title: "Stale", ...stale }, "conflict.stale_revision"],
		editCycle: [{ ...s, ref: "cycle-1", title: "Stale", ...stale }, "conflict.stale_revision"],
		editRelease: [{ ...s, ref: "0.12.0", title: "Stale", ...stale }, "conflict.stale_revision"],
		editView: [{ ...s, ref: "view-1", name: "Stale", ...stale }, "conflict.stale_revision"],
		removeView: [{ ...s, ref: "view-1", ...stale }, "conflict.stale_revision"],
		mountDocs: [{ ...s, path: "notes", ...stale }, "conflict.stale_revision"],
		unmountDocs: [{ ...s, key: "docs", ...stale }, "conflict.stale_revision"],
		updateDoc: [
			{ ...s, path: "docs/guide.md", body: "Stale.\n", ...stale },
			"conflict.stale_revision",
		],
		appendDoc: [
			{ ...s, path: "docs/guide.md", heading: "## Notes", text: "Stale.", ...stale },
			"conflict.stale_revision",
		],
		reviewPlan: [
			{
				...s,
				ref: "ATL-42",
				decision: "approved",
				plan_revision: STALE,
				author: { actor: "dana", via: "terminal" },
			},
			"conflict.stale_revision",
		],
		answerRequest: [
			{
				...s,
				id: "ATL-42-q1",
				body: "Stale.",
				request_revision: STALE,
				author: { actor: "dana", via: "cli" },
			},
			"conflict.stale_revision",
		],
		withdrawRequest: [
			{ ...s, id: "ATL-42-q1", request_revision: STALE, author: { actor: "dana", via: "cli" } },
			"conflict.stale_revision",
		],
	};
}

/** The tightened inputs, each without a revision, with the show command its hint names. */
function blindCases(project: string): readonly [WriteMethod, unknown, string][] {
	const s = scope(project);
	return [
		["editIssue", { ...s, ref: "ATL-42", body: "Blind.\n" }, "shipfr issue show ATL-42"],
		[
			"editIssue",
			{
				...s,
				ref: "ATL-42",
				section: { name: "plan", mode: "set", text: "Blind." },
				actor: "dana",
			},
			"shipfr issue show ATL-42",
		],
		["editMilestone", { ...s, ref: "m-1", body: "Blind.\n" }, "shipfr milestone show m-1"],
		["editEpic", { ...s, ref: "epic-1", body: "Blind.\n" }, "shipfr epic show epic-1"],
		["editCycle", { ...s, ref: "cycle-1", body: "Blind.\n" }, "shipfr cycle show cycle-1"],
		["editRelease", { ...s, ref: "0.12.0", body: "Blind.\n" }, "shipfr release show 0.12.0"],
		["editRelease", { ...s, ref: "0.12.0", regenerate_notes: true }, "shipfr release show 0.12.0"],
		["editView", { ...s, ref: "view-1", body: "Blind.\n" }, "shipfr view show view-1"],
		["removeView", { ...s, ref: "view-1" }, "shipfr view show view-1"],
	];
}

/** The same through the CLI, each with its text on standard input. */
const CLI_BLIND: readonly [readonly string[], string][] = [
	[["issue", "edit", "ATL-42", "--body-file", "-"], "shipfr issue show ATL-42"],
	[
		[
			"issue",
			"note",
			"ATL-42",
			"--section",
			"plan",
			"--set",
			"--body-file",
			"-",
			"--actor",
			"dana",
		],
		"shipfr issue show ATL-42",
	],
	[["milestone", "edit", "m-1", "--body-file", "-"], "shipfr milestone show m-1"],
	[["epic", "edit", "epic-1", "--body-file", "-"], "shipfr epic show epic-1"],
	[["cycle", "edit", "cycle-1", "--body-file", "-"], "shipfr cycle show cycle-1"],
	[["release", "edit", "0.12.0", "--body-file", "-"], "shipfr release show 0.12.0"],
	[["view", "edit", "view-1", "--body-file", "-"], "shipfr view show view-1"],
	[["view", "remove", "view-1"], "shipfr view show view-1"],
];

/** A project with one of each record a guarded route names, made through the CLI in-process. */
async function planned() {
	const m = machine();
	const project = m.project("atlas");
	const ok = async (args: readonly string[], stdin?: string): Promise<void> => {
		const run = await m.run([...args, "--json"], project, undefined, stdin);
		if (run.code !== 0) throw new Error(`${args.join(" ")}: ${run.stdout}${run.stderr}`);
	};
	await ok(["project", "add"]);
	await ok(["milestone", "create", "--title", "Beta"]);
	await ok(["epic", "create", "--title", "Sign-in"]);
	await ok(["cycle", "create", "--starts", "2026-12-01", "--ends", "2026-12-14"]);
	await ok(["release", "create", "0.12.0"]);
	await ok(["view", "save", "--name", "Open bugs", "--type", "bug"]);
	mkdirSync(join(project, "docs"));
	writeFileSync(join(project, "docs", "guide.md"), "# Guide\n\n## Notes\n\nFirst.\n");
	mkdirSync(join(project, "notes"));
	writeFileSync(join(project, "notes", "one.md"), "# One\n");
	await ok(["doc", "mount", "docs"]);
	await ok(["issue", "ask", "ATL-42", "Which provider?", "--actor", "dana"]);
	const shown = success<{ issue: { revision: string } }>(
		await m.run(["issue", "show", "ATL-42", "--json"], project),
	);
	await ok(
		[
			"issue",
			"note",
			"ATL-42",
			"--section",
			"plan",
			"--set",
			"--body-file",
			"-",
			"--expected-revision",
			shown.data.issue.revision,
			"--actor",
			"dana",
		],
		"Use a magic link.\n",
	);
	return { m, project };
}

describe("a guard on every write (ADR 0035)", () => {
	it("gives every route that reads a revision a stale-revision test, here or named", () => {
		const here = Object.keys(staleCases("/")).sort();
		const named = Object.keys(ELSEWHERE).sort();
		expect(here.filter((method) => named.includes(method))).toStrictEqual([]);
		expect([...here, ...named].sort()).toStrictEqual(revisionGuarded());
		const root = join(import.meta.dirname, "..", "..", "..");
		const missing = Object.entries(ELSEWHERE).filter(
			([, [file, title]]) => !readFileSync(join(root, file), "utf8").includes(`it("${title}"`),
		);
		expect(missing).toStrictEqual([]);
	});

	it("refuses each tightened replace without its revision, in-process and through the service, writing nothing", async () => {
		const { m, project } = await planned();
		const cli = async (): Promise<string[]> => {
			const wrong: string[] = [];
			for (const [args, show] of CLI_BLIND) {
				const before = snapshot(project);
				const run = await m.run([...args, "--json"], project, undefined, "Blind.\n");
				const { error } = failed(run);
				if (
					run.code !== 2 ||
					error.code !== "invalid_input" ||
					error.details?.reason !== "revision_required" ||
					error.details.field !== "expected_revision" ||
					error.hint !== `Run \`${show}\` and pass its revision with --expected-revision.` ||
					JSON.stringify(snapshot(project)) !== JSON.stringify(before)
				) {
					wrong.push(`${args.join(" ")}: ${run.code} ${run.stdout}`);
				}
			}
			return wrong;
		};
		expect(await cli()).toStrictEqual([]);

		const service = await startService(m);
		const token = (
			JSON.parse(readFileSync(join(m.data, "service", "service.json"), "utf8")) as { token: string }
		).token;
		const post = async (method: keyof ShipfrApi, body: unknown) => {
			const response = await fetch(`${service.address}${API_ROUTES[method]}`, {
				method: "POST",
				headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
				body: JSON.stringify(body),
			});
			return { status: response.status, outcome: (await response.json()) as Outcome<unknown> };
		};
		const wrong: string[] = [];
		for (const [method, body, show] of blindCases(project)) {
			const before = snapshot(project);
			const { status, outcome } = await post(method, body);
			if (
				status !== 400 ||
				outcome.ok ||
				outcome.error.details?.reason !== "revision_required" ||
				outcome.error.hint !== `Run \`${show}\` and pass its revision with --expected-revision.` ||
				JSON.stringify(snapshot(project)) !== JSON.stringify(before)
			) {
				wrong.push(`${method}: ${status} ${JSON.stringify(outcome)}`);
			}
		}
		expect(wrong).toStrictEqual([]);
		// The CLI through the running service answers the same.
		expect(await cli()).toStrictEqual([]);

		// Each takes the revision read, and an append and a field edit stay open.
		const shown = success<{ issue: { revision: string } }>(
			await m.run(["issue", "show", "ATL-42", "--json"], project),
		);
		const set = await m.run(
			[
				"issue",
				"note",
				"ATL-42",
				"--section",
				"plan",
				"--set",
				"--body-file",
				"-",
				"--expected-revision",
				shown.data.issue.revision,
				"--actor",
				"dana",
				"--json",
			],
			project,
			undefined,
			"Use a passkey.\n",
		);
		expect(set.code).toBe(0);
		const view = success<{ view: { revision: string } }>(
			await m.run(["view", "show", "view-1", "--json"], project),
		);
		expect(
			(
				await m.run(
					["view", "remove", "view-1", "--expected-revision", view.data.view.revision, "--json"],
					project,
				)
			).code,
		).toBe(0);
		expect(
			(
				await m.run(
					["issue", "note", "ATL-42", "--body-file", "-", "--actor", "dana"],
					project,
					undefined,
					"Seen.\n",
				)
			).code,
		).toBe(0);
		expect(
			(await post("editMilestone", { ...scope(project), ref: "m-1", title: "Beta 2" })).status,
		).toBe(200);
	});

	it("refuses a stale revision on every guarded route it can set up, writing nothing", async () => {
		const { m, project } = await planned();
		const service = await startService(m);
		const token = (
			JSON.parse(readFileSync(join(m.data, "service", "service.json"), "utf8")) as { token: string }
		).token;
		const wrong: string[] = [];
		for (const [method, [body, code]] of Object.entries(staleCases(project)) as [
			WriteMethod,
			[unknown, string],
		][]) {
			const before = snapshot(project);
			const response = await fetch(`${service.address}${API_ROUTES[method]}`, {
				method: "POST",
				headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
				body: JSON.stringify(body),
			});
			const outcome = (await response.json()) as Outcome<unknown>;
			if (
				response.status !== 409 ||
				outcome.ok ||
				outcome.error.code !== code ||
				JSON.stringify(snapshot(project)) !== JSON.stringify(before)
			) {
				wrong.push(`${method}: ${response.status} ${JSON.stringify(outcome)}`);
			}
		}
		expect(wrong).toStrictEqual([]);
	});
});
