import type { Outcome, ShipfrError } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { createShipfr } from "../src/index.ts";
import { normalizeRemote, readRepositories } from "../src/repositories.ts";
import {
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
	uid,
} from "./memory-ports.ts";

// SHIP-282.4, ADR 0016: a project binds the code repositories it is about, so a folder in one of them, or any of its
// worktrees, reaches the project. Git is the fake in memory-ports.

const ADDED = "2026-12-03T16:00:00Z";
const HOME = "/home/dana/ShipFR";
const SHIP = uid(1);
const ATL = uid(2);
const WEB = uid(3);
const DEMO = uid(4);
const CODE = "/home/dana/dev/shipfr";
const CODE_GIT = `${CODE}/.git`;
const ATLAS = "/home/dana/dev/atlas";
const ATLAS_GIT = `${ATLAS}/.git`;
const WT = "/home/dana/dev/shipfr-wt/feat-x";
const CLONE = "/home/dana/tmp/shipfr";

function item(key: string, remote: string | null, pathBase?: string): string[] {
	return [
		`  - key: ${key}`,
		...(remote === null ? [] : [`    remote: ${remote}`]),
		...(pathBase === undefined ? [] : [`    path_base: ${pathBase}`]),
	];
}

/** ADR 0016's example machine: SHIP, ATL and WEB in the home, bound to the product repository and Atlas; DEMO inside the product repository. */
function machine() {
	const content = new MemoryContent()
		.descriptor(
			`${HOME}/shipfr`,
			descriptorText(SHIP, "SHIP", "ShipFR", [
				"repositories:",
				...item("shipfr", "github.com/oneneural/shipfr"),
			]),
		)
		.issue(`${HOME}/shipfr`, "SHIP-1-one.md", issueText(1, { id: "SHIP-1" }))
		.descriptor(
			`${HOME}/atlas`,
			descriptorText(ATL, "ATL", "Atlas", [
				"repositories:",
				...item("atlas", "github.com/example/atlas"),
			]),
		)
		.descriptor(
			`${HOME}/atlas-web`,
			descriptorText(WEB, "WEB", "Atlas web", [
				"repositories:",
				...item("atlas", "github.com/example/atlas", "apps/web"),
			]),
		)
		.descriptor(`${CODE}/examples/demo`, descriptorText(DEMO, "DEMO", "Demo"))
		.descriptor(`${CODE}/examples/draft`, descriptorText(uid(9), "DRAFT", "Draft"))
		.folder(`${CODE}/packages/core`)
		.folder(`${CODE}/examples/demo/src`)
		.folder(`${CODE}/examples/draft/src`)
		.folder(`${WT}/apps/web`)
		.folder(`${ATLAS}/apps/web/src`)
		.folder(`${ATLAS}/apps/api`)
		.folder(CLONE)
		.folder("/home/dana/Downloads");
	const registry = new MemoryRegistry().with(
		{
			uid: SHIP,
			path: `${HOME}/shipfr`,
			added_at: ADDED,
			bindings: [{ key: "shipfr", common_dir: CODE_GIT, path: CODE }],
		},
		{
			uid: ATL,
			path: `${HOME}/atlas`,
			added_at: ADDED,
			bindings: [{ key: "atlas", common_dir: ATLAS_GIT, path: ATLAS }],
		},
		{
			uid: WEB,
			path: `${HOME}/atlas-web`,
			added_at: ADDED,
			bindings: [{ key: "atlas", common_dir: ATLAS_GIT, path: ATLAS }],
		},
		{ uid: DEMO, path: `${CODE}/examples/demo`, added_at: ADDED },
	);
	const ports = memoryPorts(content, registry);
	ports.git.add(CODE, CODE_GIT);
	ports.git.add(WT, CODE_GIT, "feat-x");
	ports.git.add(ATLAS, ATLAS_GIT);
	ports.git.add(CLONE, `${CLONE}/.git`);
	ports.git.origins.set(`${CLONE}/.git`, "git@github.com:oneneural/shipfr.git");
	return { ports, content, registry, api: createShipfr(ports) };
}

function read(content: MemoryContent, root: string): string {
	return new TextDecoder().decode(content.descriptors.get(root));
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected an error, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

describe("finding a folder's project through a binding (ADR 0016's table)", () => {
	it.each([
		[`${CODE}/packages/core`, "SHIP", { key: "shipfr", path_base: null, root: CODE }],
		[`${WT}/apps/web`, "SHIP", { key: "shipfr", path_base: null, root: WT }],
		[`${ATLAS}/apps/web/src`, "WEB", { key: "atlas", path_base: "apps/web", root: ATLAS }],
		[`${ATLAS}/apps/api`, "ATL", { key: "atlas", path_base: null, root: ATLAS }],
	])("%s reaches %s, naming the binding", async (cwd, key, binding) => {
		const t = machine();
		const shown = await t.api.showProject({ cwd });
		expect(shown).toMatchObject({ ok: true, value: { key }, binding });
		expect(shown).not.toHaveProperty("worktree");
	});

	it("lets a project's own descriptor nearer the folder win", async () => {
		const t = machine();
		const shown = await t.api.showProject({ cwd: `${CODE}/examples/demo/src` });
		expect(shown).toMatchObject({ ok: true, value: { key: "DEMO" } });
		expect(shown).not.toHaveProperty("binding");
	});

	it("stops at an unregistered descriptor nearer the folder, instead of falling through to the binding", async () => {
		const t = machine();
		const failed = error(await t.api.showProject({ cwd: `${CODE}/examples/draft/src` }));
		expect(failed.code).toBe("scope.no_project");
		expect(failed.hint).toContain("project add");
	});

	it("gives a second clone the exact bind command, from its origin", async () => {
		const t = machine();
		const failed = error(await t.api.showProject({ cwd: CLONE }));
		expect(failed).toMatchObject({
			code: "scope.no_project",
			details: { bind: "shipfr project bind --project SHIP --key shipfr" },
		});
		expect(failed.hint).toContain("shipfr project bind --project SHIP --key shipfr");
	});

	it("keeps today's hint outside Git, and --project first", async () => {
		const t = machine();
		const failed = error(await t.api.showProject({ cwd: "/home/dana/Downloads" }));
		expect(failed.hint).toBe(
			"Run the command inside a project folder, pass --project, or register one with `shipfr project add`.",
		);
		expect(await t.api.showProject({ cwd: "/home/dana/Downloads", project: "SHIP" })).toMatchObject(
			{
				ok: true,
				value: { key: "SHIP" },
			},
		);
	});

	it("carries the route on lists and writes too", async () => {
		const t = machine();
		const listed = await t.api.listIssues({ scope: { cwd: `${WT}/apps/web` } });
		expect(listed).toMatchObject({ ok: true, binding: { key: "shipfr", root: WT } });
		expect(value(listed).issues.map((i) => i.id)).toStrictEqual(["SHIP-1"]);
		const created = await t.api.createIssue({ scope: { cwd: CODE }, title: "From the code" });
		expect(created).toMatchObject({ ok: true, binding: { key: "shipfr", root: CODE } });
		expect(t.content.issues.get(`${HOME}/shipfr`)?.has("SHIP-2-from-the-code.md")).toBe(true);
	});

	it("ignores a stale binding, whose key the descriptor no longer lists, and warns about it", async () => {
		const t = machine();
		t.content.descriptor(`${HOME}/shipfr`, descriptorText(SHIP, "SHIP", "ShipFR"));
		expect(error(await t.api.showProject({ cwd: CODE })).code).toBe("scope.no_project");
		const shown = await t.api.showProject({ cwd: CODE, project: "SHIP" });
		expect(value(shown).diagnostics.map((d) => d.code)).toContain("project.binding_stale");
	});

	it("is ambiguous for two equal bindings of a hand-edited registry", async () => {
		const t = machine();
		t.content.descriptor(
			`${HOME}/atlas-web`,
			descriptorText(WEB, "WEB", "Atlas web", [
				"repositories:",
				...item("atlas", "github.com/example/atlas"),
			]),
		);
		const failed = error(await t.api.showProject({ cwd: `${ATLAS}/apps/api` }));
		expect(failed.code).toBe("scope.ambiguous");
		expect(
			((failed.details?.candidates ?? []) as { key: string }[]).map((c) => c.key).sort(),
		).toStrictEqual(["ATL", "WEB"]);
	});
});

describe("project show", () => {
	it("lists each repository as bound here or not on this machine", async () => {
		const t = machine();
		t.content.descriptor(
			`${HOME}/shipfr`,
			descriptorText(SHIP, "SHIP", "ShipFR", [
				"repositories:",
				...item("shipfr", "github.com/oneneural/shipfr"),
				...item("site", "github.com/oneneural/site"),
			]),
		);
		expect(value(await t.api.showProject({ cwd: CODE })).repositories).toStrictEqual([
			{
				key: "shipfr",
				remote: "github.com/oneneural/shipfr",
				path_base: null,
				local: { common_dir: CODE_GIT, path: CODE, folder: CODE },
			},
			{ key: "site", remote: "github.com/oneneural/site", path_base: null, local: null },
		]);
	});
});

describe("project bind", () => {
	function fresh() {
		const content = new MemoryContent()
			.descriptor(`${HOME}/shipfr`, descriptorText(SHIP, "SHIP", "ShipFR"))
			.descriptor(`${HOME}/other`, descriptorText(ATL, "OTH", "Other"))
			.folder(`${CODE}/packages/core`)
			.folder(`${WT}/apps/web`);
		const registry = new MemoryRegistry().with(
			{ uid: SHIP, path: `${HOME}/shipfr`, added_at: ADDED },
			{ uid: ATL, path: `${HOME}/other`, added_at: ADDED },
		);
		const ports = memoryPorts(content, registry);
		ports.git.add(CODE, CODE_GIT);
		ports.git.add(WT, CODE_GIT, "feat-x");
		ports.git.origins.set(CODE_GIT, "https://github.com/oneneural/shipfr.git");
		return { ports, content, registry, api: createShipfr(ports) };
	}

	it("refuses a folder attached as another project's checkout, writing nothing (ADR 0034: one place per path)", async () => {
		const t = fresh();
		t.registry.entries = t.registry.entries.map((entry) =>
			entry.uid === ATL ? { ...entry, checkouts: [{ path: CODE, added_at: ADDED }] } : entry,
		);
		const before = read(t.content, `${HOME}/shipfr`);
		const refused = error(await t.api.bindRepository({ cwd: CODE, project: "SHIP" }));
		expect(refused).toMatchObject({
			code: "conflict.path_registered",
			details: { path: CODE, registered_uid: ATL },
		});
		expect(read(t.content, `${HOME}/shipfr`)).toBe(before);
		expect(t.registry.writes).toBe(0);
	});

	it("writes the descriptor's item and this machine's half, then resolves from a worktree", async () => {
		const t = fresh();
		const bound = value(await t.api.bindRepository({ cwd: CODE, project: "SHIP" }));
		expect(bound).toMatchObject({
			change: "bound",
			repository: {
				key: "shipfr",
				remote: "github.com/oneneural/shipfr",
				path_base: null,
				local: { common_dir: CODE_GIT, path: CODE },
			},
		});
		expect(bound.revision).not.toBe(bound.previous_revision);
		expect(read(t.content, `${HOME}/shipfr`)).toContain(
			"repositories:\n  - key: shipfr\n    remote: github.com/oneneural/shipfr\n",
		);
		expect(t.registry.entries.find((e) => e.uid === SHIP)?.bindings).toStrictEqual([
			{ key: "shipfr", common_dir: CODE_GIT, path: CODE },
		]);
		expect(await t.api.showProject({ cwd: `${WT}/apps/web` })).toMatchObject({
			ok: true,
			value: { key: "SHIP" },
			binding: { key: "shipfr", root: WT },
		});
		// Twice changes nothing.
		expect(value(await t.api.bindRepository({ cwd: CODE, project: "SHIP" })).change).toBe(
			"unchanged",
		);
	});

	it("only writes this machine's half when the descriptor already lists it (a new machine)", async () => {
		const t = fresh();
		t.content.descriptor(
			`${HOME}/shipfr`,
			descriptorText(SHIP, "SHIP", "ShipFR", [
				"repositories:",
				...item("shipfr", "github.com/oneneural/shipfr"),
			]),
		);
		const before = new TextDecoder().decode(t.content.descriptors.get(`${HOME}/shipfr`));
		const bound = value(await t.api.bindRepository({ cwd: WT, project: "SHIP", key: "shipfr" }));
		expect(bound.change).toBe("bound_here");
		expect(bound.repository.local).toStrictEqual({ common_dir: CODE_GIT, path: WT });
		expect(read(t.content, `${HOME}/shipfr`)).toBe(before);
	});

	it("takes --path-base, --key and --no-remote", async () => {
		const t = fresh();
		const bound = value(
			await t.api.bindRepository({
				cwd: CODE,
				project: "SHIP",
				key: "core",
				path_base: "packages/core",
				no_remote: true,
			}),
		);
		expect(bound.repository).toMatchObject({
			key: "core",
			remote: null,
			path_base: "packages/core",
		});
		expect(read(t.content, `${HOME}/shipfr`)).toContain(
			"repositories:\n  - key: core\n    path_base: packages/core\n",
		);
		expect(error(await t.api.showProject({ cwd: CODE })).code).toBe("scope.no_project");
		expect(await t.api.showProject({ cwd: `${CODE}/packages/core` })).toMatchObject({
			ok: true,
			binding: { key: "core", path_base: "packages/core", root: CODE },
		});
	});

	it("refuses a repository and path_base another project binds", async () => {
		const t = fresh();
		value(await t.api.bindRepository({ cwd: CODE, project: "SHIP" }));
		const refused = error(await t.api.bindRepository({ cwd: CODE, project: "OTH", key: "code" }));
		expect(refused).toMatchObject({
			code: "conflict.binding_taken",
			details: { reason: "repository", project: { key: "SHIP" } },
		});
		expect(read(t.content, `${HOME}/other`)).not.toContain("repositories");
	});

	it("refuses a key the descriptor lists with another remote", async () => {
		const t = fresh();
		t.content.descriptor(
			`${HOME}/shipfr`,
			descriptorText(SHIP, "SHIP", "ShipFR", [
				"repositories:",
				...item("shipfr", "github.com/elsewhere/shipfr"),
			]),
		);
		expect(error(await t.api.bindRepository({ cwd: CODE, project: "SHIP" }))).toMatchObject({
			code: "conflict.binding_taken",
			details: { reason: "key" },
		});
	});

	it("refuses a folder outside Git, and one inside a registered project", async () => {
		const t = fresh();
		t.content.folder("/home/dana/Downloads");
		expect(
			error(await t.api.bindRepository({ cwd: "/home/dana/Downloads", project: "SHIP" })).code,
		).toBe("binding.not_a_repository");
		t.content.descriptor(`${CODE}/examples/demo`, descriptorText(DEMO, "DEMO", "Demo"));
		t.registry.entries.push({ uid: DEMO, path: `${CODE}/examples/demo`, added_at: ADDED });
		t.content.folder(`${CODE}/examples/demo/src`);
		expect(
			error(
				await t.api.bindRepository({ cwd: CODE, project: "SHIP", path_base: "examples/demo/src" }),
			),
		).toMatchObject({ code: "conflict.binding_taken", details: { reason: "inside_project" } });
	});

	it("needs --project unless the folder already reaches one", async () => {
		const t = fresh();
		expect(error(await t.api.bindRepository({ cwd: CODE })).code).toBe("scope.no_project");
	});
});

describe("project unbind", () => {
	it("removes both halves, or with local only this machine's", async () => {
		const t = machine();
		const local = value(await t.api.unbindRepository({ cwd: CODE, key: "shipfr", local: true }));
		expect(local.change).toBe("unbound_here");
		expect(t.registry.entries.find((e) => e.uid === SHIP)?.bindings).toBeUndefined();
		expect(read(t.content, `${HOME}/shipfr`)).toContain("key: shipfr");

		const both = value(await t.api.unbindRepository({ cwd: "/", project: "ATL", key: "atlas" }));
		expect(both.change).toBe("unbound");
		expect(read(t.content, `${HOME}/atlas`)).toContain("repositories: null");
		expect(t.registry.entries.find((e) => e.uid === ATL)?.bindings).toBeUndefined();

		expect(
			error(await t.api.unbindRepository({ cwd: "/", project: "ATL", key: "atlas" })).code,
		).toBe("not_found.binding");
	});

	it("says how it is typed when the key isn't one, with no --key, which only a bind has", async () => {
		const t = machine();
		expect(
			error(await t.api.unbindRepository({ cwd: "/", project: "ATL", key: "README.md" })),
		).toMatchObject({
			code: "invalid_input",
			hint: "Run `shipfr project unbind <key>` with the repository's key, as `shipfr project show` shows it.",
			details: { reason: "key", key: "README.md" },
		});
	});
});

describe("repositories in the descriptor", () => {
	it("warns about a bad item and skips it", () => {
		const read = readRepositories(
			[
				{ key: "ok", remote: "github.com/a/b" },
				{ key: "Bad" },
				{ key: "raw", remote: "https://github.com/a/b.git" },
				{ key: "up", path_base: "../x" },
				{ key: "ok" },
				"text",
			],
			3,
		);
		expect(read.items.map((i) => i.key)).toStrictEqual(["ok"]);
		expect(read.diagnostics.map((d) => d.code)).toStrictEqual(
			Array(5).fill("repositories.invalid"),
		);
	});

	it.each([
		["git@github.com:oneneural/shipfr.git", "github.com/oneneural/shipfr"],
		["https://github.com/oneneural/shipfr", "github.com/oneneural/shipfr"],
		["https://user:secret@GitHub.com/oneneural/shipfr.git/", "github.com/oneneural/shipfr"],
		["ssh://git@github.com:22/oneneural/shipfr.git", "github.com/oneneural/shipfr"],
		["github.com/oneneural/shipfr", "github.com/oneneural/shipfr"],
		["/srv/git/shipfr.git", null],
		["file:///srv/git/shipfr.git", null],
		["../shipfr", null],
	])("normalizes the remote %s", (url, normalized) => {
		expect(normalizeRemote(url)).toBe(normalized);
	});
});

describe("the context pack", () => {
	it("lists the project's repositories after the documents, and where each is here", async () => {
		const t = machine();
		const pack = value(await t.api.issueContext({ scope: { cwd: CODE }, ref: "SHIP-1" }));
		const revision = value(await t.api.showProject({ cwd: CODE })).descriptor.revision;
		expect(pack.markdown).toContain(
			`## Repositories\n\n- Source: \`.shipfr/project.md\` (${SHIP}, ${revision})\n- shipfr: github.com/oneneural/shipfr, whole repository, bound here at ${CODE}\n`,
		);
		expect(pack.sources.at(-1)).toStrictEqual({
			kind: "descriptor",
			path: ".shipfr/project.md",
			uid: SHIP,
			revision,
			included: "whole",
		});
		const json = value(
			await t.api.issueContext({ scope: { cwd: CODE }, ref: "SHIP-1", format: "json" }),
		);
		expect(json.sections?.repositories).toStrictEqual([
			{ key: "shipfr", remote: "github.com/oneneural/shipfr", path_base: null, local_path: CODE },
		]);
		expect(json.pack_revision).toBe(pack.pack_revision);
	});
});
