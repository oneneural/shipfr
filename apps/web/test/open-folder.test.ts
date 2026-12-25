import { describe, expect, it } from "vitest";
import {
	type FolderFacts,
	type FolderPlan,
	folderPlan,
	keepFolder,
	keptFolder,
} from "../src/open-folder.ts";

// SHIP-418: the folder a coding tool opens in is where the issue's code is on this machine, never a guess.

type Repository = FolderFacts["repositories"][number];
type Attempt = NonNullable<FolderFacts["attempt"]>;

const repository = (key: string, over: Partial<Repository> = {}): Repository => ({
	key,
	remote: `github.com/acme/${key}`,
	checkout: `/home/dana/dev/${key}`,
	folder: `/home/dana/dev/${key}`,
	...over,
});

const attempt = (over: Partial<Attempt> = {}): Attempt => ({
	id: "ATL-42-e1",
	repository: "web",
	worktree: "/home/dana/dev/wt-42",
	folder: "/home/dana/dev/wt-42",
	...over,
});

/** A project whose records are in the ShipFR home. */
const inHome: FolderFacts["project"] = {
	uid: "p-1",
	key: "ATL",
	path: "/home/dana/ShipFR/atlas",
	location: "home",
	present: true,
};

/** A project whose records are in its code repository. */
const inCode: FolderFacts["project"] = {
	...inHome,
	path: "/home/dana/dev/atlas",
	location: "folder",
};

const facts = (over: Partial<FolderFacts> = {}): FolderFacts => ({
	project: inHome,
	repositories: [],
	attempt: null,
	...over,
});

const web = repository("web");
const api = repository("api");
const unbound = (key: string): Repository => repository(key, { checkout: null, folder: null });

/** A plan's folders in order, the chosen one marked `*`; or its kind when it has none. */
function said(plan: FolderPlan): string[] {
	if (plan.kind !== "folders") return [plan.kind];
	return plan.folders.map(({ id, path }) => `${id === plan.chosen ? "*" : ""}${path}`);
}

interface Case {
	readonly name: string;
	readonly given: FolderFacts;
	readonly kept?: string;
	readonly want: readonly string[];
}

const CASES: readonly Case[] = [
	{
		name: "records in the code repository: the project's folder",
		given: facts({ project: inCode }),
		want: ["*/home/dana/dev/atlas"],
	},
	{
		name: "records in the home, one repository bound: its checkout, never the records' folder",
		given: facts({ repositories: [web] }),
		want: ["*/home/dana/dev/web"],
	},
	{
		name: "several bound: none is chosen for the person",
		given: facts({ repositories: [web, api] }),
		want: ["/home/dana/dev/web", "/home/dana/dev/api"],
	},
	{
		name: "several bound, one kept: that one",
		given: facts({ repositories: [web, api] }),
		kept: "repository:api",
		want: ["/home/dana/dev/web", "*/home/dana/dev/api"],
	},
	{
		name: "a kept choice that is no longer bound chooses nothing",
		given: facts({ repositories: [web, api] }),
		kept: "repository:old",
		want: ["/home/dana/dev/web", "/home/dana/dev/api"],
	},
	{
		name: "a path_base: the folder the binding covers, not the checkout's root",
		given: facts({ repositories: [repository("web", { folder: "/home/dana/dev/web/app" })] }),
		want: ["*/home/dana/dev/web/app"],
	},
	{
		name: "a live attempt's worktree comes first and is chosen, over a kept choice",
		given: facts({ repositories: [web, api], attempt: attempt() }),
		kept: "repository:api",
		want: ["*/home/dana/dev/wt-42", "/home/dana/dev/web", "/home/dana/dev/api"],
	},
	{
		name: "an attempt in the bound checkout itself: that checkout once, first",
		given: facts({
			repositories: [web, api],
			attempt: attempt({
				repository: "api",
				worktree: "/home/dana/dev/api",
				folder: "/home/dana/dev/api",
			}),
		}),
		want: ["*/home/dana/dev/api", "/home/dana/dev/web"],
	},
	{
		name: "an attempt whose worktree is gone: the checkout",
		given: facts({ repositories: [web], attempt: attempt({ folder: null }) }),
		want: ["*/home/dana/dev/web"],
	},
	{
		name: "an attempt in a repository the project doesn't list isn't offered",
		given: facts({ repositories: [web], attempt: attempt({ repository: null }) }),
		want: ["*/home/dana/dev/web"],
	},
	{
		name: "an attempt in a worktree of the project's own repository",
		given: facts({ project: inCode, attempt: attempt({ repository: null }) }),
		want: ["*/home/dana/dev/wt-42", "/home/dana/dev/atlas"],
	},
	{
		name: "records in one repository and another bound: the person picks",
		given: facts({ project: inCode, repositories: [web] }),
		want: ["/home/dana/dev/atlas", "/home/dana/dev/web"],
	},
	{
		name: "a repository bound to the project's own folder shows once",
		given: facts({
			project: inCode,
			repositories: [repository("atlas", { checkout: inCode.path, folder: inCode.path })],
		}),
		want: ["*/home/dana/dev/atlas"],
	},
	{ name: "nothing bound", given: facts(), want: ["none"] },
	{
		name: "a repository listed but not bound on this machine",
		given: facts({ repositories: [unbound("web")] }),
		want: ["none"],
	},
	{
		name: "a bound checkout that is gone from disk",
		given: facts({ repositories: [repository("web", { folder: null })] }),
		want: ["none"],
	},
	{
		name: "several bound, the kept one gone: the one left isn't chosen for the person",
		given: facts({ repositories: [web, repository("api", { folder: null })] }),
		kept: "repository:api",
		want: ["/home/dana/dev/web"],
	},
	{
		name: "several bound, one gone and none kept: the person picks the one left",
		given: facts({ repositories: [web, repository("api", { folder: null })] }),
		want: ["/home/dana/dev/web"],
	},
	{
		name: "several bound, one gone and the other kept: that one",
		given: facts({ repositories: [web, repository("api", { folder: null })] }),
		kept: "repository:web",
		want: ["*/home/dana/dev/web"],
	},
	{
		name: "the project's own folder and a bound one gone: the person picks",
		given: facts({ project: inCode, repositories: [repository("web", { folder: null })] }),
		want: ["/home/dana/dev/atlas"],
	},
	{
		name: "an attempt's worktree and another checkout gone: the person picks",
		given: facts({
			repositories: [web, repository("api", { folder: null })],
			attempt: attempt({ repository: "api", folder: null }),
		}),
		want: ["/home/dana/dev/web"],
	},
	{
		name: "a live attempt's worktree is chosen even when a checkout is gone",
		given: facts({ repositories: [repository("web", { folder: null })], attempt: attempt() }),
		want: ["*/home/dana/dev/wt-42"],
	},
	{
		name: "a page on another machine: every path is blank",
		given: facts({
			project: { ...inCode, path: "" },
			repositories: [repository("web", { checkout: "", folder: "" })],
		}),
		want: ["elsewhere"],
	},
];

describe("the folder a tool opens in (AC-1 to AC-4, AC-6)", () => {
	it.each(CASES)("$name", ({ given, kept, want }) => {
		expect(said(folderPlan(given, kept ?? null))).toEqual(want);
	});

	it("shows one folder as a choice only when another of the project's isn't found", () => {
		const pick = (given: FolderFacts): boolean | null => {
			const plan = folderPlan(given, null);
			return plan.kind === "folders" ? plan.pick : null;
		};
		expect(pick(facts({ repositories: [web] }))).toBe(false);
		expect(pick(facts({ repositories: [web], attempt: attempt({ folder: null }) }))).toBe(false);
		expect(pick(facts({ repositories: [web, repository("api", { folder: null })] }))).toBe(true);
		expect(pick(facts({ repositories: [web, api] }))).toBe(true);
	});

	it("names what is gone, so the person knows why it isn't offered", () => {
		const given = facts({
			repositories: [web, repository("api", { folder: null })],
			attempt: attempt({ folder: null }),
		});
		expect(folderPlan(given, null)).toMatchObject({
			kind: "folders",
			gone: ["/home/dana/dev/wt-42", "/home/dana/dev/api"],
		});
	});

	it("says how to bind: with the key when the project lists one repository", () => {
		const bind = (given: FolderFacts): string | null => {
			const plan = folderPlan(given, null);
			return plan.kind === "none" ? plan.bind : null;
		};
		expect(bind(facts())).toBe("shipfr project bind --project ATL");
		expect(bind(facts({ repositories: [unbound("web")] }))).toBe(
			"shipfr project bind --project ATL --key web",
		);
		expect(bind(facts({ repositories: [unbound("web"), unbound("api")] }))).toBe(
			"shipfr project bind --project ATL",
		);
		expect(bind(facts({ project: { ...inHome, key: null } }))).toBe(
			"shipfr project bind --project p-1",
		);
	});

	it("gives a page on another machine the repositories with a remote, and no path", () => {
		const given = facts({
			project: { ...inHome, path: "" },
			repositories: [
				repository("web", { checkout: "", folder: "" }),
				repository("local", { remote: null, checkout: null, folder: null }),
			],
			attempt: attempt({ worktree: "", folder: "" }),
		});
		expect(folderPlan(given, null)).toEqual({
			kind: "elsewhere",
			repositories: [{ key: "web", remote: "github.com/acme/web" }],
		});
	});
});

describe("the kept choice", () => {
	it("is kept for each project and read back", () => {
		const one = keepFolder(undefined, "p-1", "repository:web") ?? undefined;
		const two = keepFolder(one, "p-2", "project") ?? undefined;
		const three = keepFolder(two, "p-1", "repository:api") ?? undefined;
		expect(keptFolder(three, "p-1")).toBe("repository:api");
		expect(keptFolder(three, "p-2")).toBe("project");
		expect(keptFolder(three, "p-3")).toBeNull();
	});

	it("never keeps an attempt's worktree: the next issue has another", () => {
		expect(keepFolder(undefined, "p-1", "attempt:ATL-42-e1")).toBeNull();
	});

	it("reads damage as nothing kept, and stays within a cookie", () => {
		expect(keptFolder("%E0%A4%A", "p-1")).toBeNull();
		expect(keptFolder("p-1", "p-1")).toBeNull();
		const id = `repository:${"r".repeat(32)}`;
		let text: string | undefined;
		for (let i = 0; i < 500; i++) text = keepFolder(text, `0197-${i}`, id) ?? undefined;
		expect(text?.length).toBeLessThanOrEqual(2_800);
		expect(keptFolder(text, "0197-499")).toBe(id);
	});
});
