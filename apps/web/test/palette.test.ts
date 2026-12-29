import {
	type IssueListItem,
	type ProjectSummary,
	SIMPLE_WORKFLOW,
	SOFTWARE_WORKFLOW,
} from "@shipfr/contracts";
import { describe, expect, it, vi } from "vitest";
import {
	COMMANDS,
	type CommandActions,
	type CommandContext,
	commandsFor,
	type IssueInFocus,
	type PickedRow,
	type SelectionInFocus,
	shortcutEntry,
	shortcutOf,
	shortcutSteps,
	shortcutWords,
	viewHref,
} from "../src/commands.ts";
import {
	choiceSections,
	itemScore,
	type PaletteItem,
	type PaletteSection,
	paletteSections,
	wordScore,
} from "../src/palette.ts";
import type { PaletteHit as SearchHit } from "../src/search.ts";

const project = (
	key: string,
	name: string,
	over: Partial<ProjectSummary> = {},
): ProjectSummary => ({
	uid: `uid-${key}`,
	key,
	name,
	path: `/work/${name.toLowerCase()}`,
	added_at: "2026-12-01T00:00:00Z",
	state: "ok",
	diagnostics: [],
	issue_count: 3,
	git: null,
	archived_at: null,
	...over,
});

const atlas = project("ATL", "Atlas");
const studio = project("STU", "Studio");

const focus = (over: Partial<IssueInFocus> = {}): IssueInFocus => ({
	projectUid: atlas.uid,
	ref: "ATL-42",
	id: "ATL-42",
	title: "Add email sign-in",
	status: "ready",
	priority: null,
	assignee: null,
	epicUid: null,
	epics: [],
	cycles: [],
	states: SOFTWARE_WORKFLOW.states,
	assignees: ["dana", "ship-cl1"],
	editable: true,
	...over,
});

const context = (over: Partial<CommandContext> = {}): CommandContext => ({
	projects: [atlas, studio],
	project: atlas,
	view: "issues",
	issueOpen: false,
	projectsPage: false,
	workspacePage: null,
	issue: null,
	theme: "system",
	issueView: "page",
	...over,
});

const row = (id: string, title: string, over: Partial<IssueListItem> = {}): IssueListItem => ({
	uid: `u-${id}`,
	id,
	title,
	status: "todo",
	priority: null,
	blocked: false,
	blocked_type: null,
	blocked_reason: null,
	blocked_owner: null,
	blocked_next_action: null,
	assignee: null,
	delegate: null,
	labels: [],
	criteria_progress: null,
	file: `.shipfr/issues/${id}.md`,
	state: "ok",
	valid: true,
	diagnostics: [],
	revision: "sha256:aaa",
	updated_at: null,
	rank: null,
	claim: null,
	...over,
});

const ref = (p: ProjectSummary) => ({
	uid: p.uid,
	key: p.key,
	name: p.name,
	path: p.path,
	state: p.state,
});

const issueHit = (
	p: ProjectSummary,
	id: string,
	title: string,
	match: SearchHit["match"] = "text",
): SearchHit => ({
	kind: "issue",
	project: ref(p),
	match,
	title,
	snippet: "",
	highlights: [],
	heading: null,
	archived: false,
	id,
	uid: `u-${id}`,
	status: "todo",
	status_label: "To Do",
	status_category: "unstarted",
	file: `.shipfr/issues/${id}.md`,
});

const docHit = (p: ProjectSummary, path: string, title: string): SearchHit => ({
	kind: "document",
	project: ref(p),
	match: "text",
	title,
	snippet: "",
	highlights: [],
	heading: null,
	archived: false,
	path,
	mount: "docs",
	archived_at: null,
});

const ids = (context: CommandContext): string[] => commandsFor(context).map((c) => c.id);
const keys = (sections: readonly PaletteSection[]): string[] =>
	sections.flatMap((s) => s.items.map((i) => i.key));
const titles = (sections: readonly PaletteSection[]): string[] =>
	sections.flatMap((s) => s.items.map((i) => i.title));
const find = (sections: readonly PaletteSection[], key: string): PaletteItem => {
	const item = sections.flatMap((s) => s.items).find((i) => i.key === key);
	if (item === undefined) throw new Error(`no item ${key}`);
	return item;
};

const actions = () => ({
	open: vi.fn<CommandActions["open"]>(),
	search: vi.fn<CommandActions["search"]>(),
	createIssue: vi.fn<CommandActions["createIssue"]>(),
	createFullIssue: vi.fn<CommandActions["createFullIssue"]>(),
	edit: vi.fn<CommandActions["edit"]>(),
	link: vi.fn<CommandActions["link"]>(),
	setTheme: vi.fn<CommandActions["setTheme"]>(),
	setIssueView: vi.fn<CommandActions["setIssueView"]>(),
	showShortcuts: vi.fn<CommandActions["showShortcuts"]>(),
	createProject: vi.fn<CommandActions["createProject"]>(),
	createEpic: vi.fn<CommandActions["createEpic"]>(),
	createCycle: vi.fn<CommandActions["createCycle"]>(),
	createRelease: vi.fn<CommandActions["createRelease"]>(),
	toggleSidebar: vi.fn<CommandActions["toggleSidebar"]>(),
	control: vi.fn<CommandActions["control"]>(),
	openIn: vi.fn<CommandActions["openIn"]>(),
	openDefault: vi.fn<CommandActions["openDefault"]>(),
	bulkEdit: vi.fn<NonNullable<CommandActions["bulkEdit"]>>(),
	undoMove: vi.fn<NonNullable<CommandActions["undoMove"]>>(),
});

describe("the command registry (SHIP-299.1)", () => {
	it("offers undo and redo only while the list in view has a move for them", () => {
		expect(ids(context())).not.toContain("move.undo");
		const offered = ids(context({ undoable: { undo: true, redo: false } }));
		expect(offered).toContain("move.undo");
		expect(offered).not.toContain("move.redo");
		const act = actions();
		COMMANDS.find((c) => c.id === "move.redo")?.run?.(context(), act);
		expect(act.undoMove).toHaveBeenCalledWith("redo");
	});

	it("goes to the awaited project's settings and search, and offers no page of every project's as its own (SHIP-756)", () => {
		const waiting = context({ projects: [], project: null, view: null, awaited: "ATL" });
		expect(ids(waiting)).toEqual(expect.arrayContaining(["settings.open", "go.search", "go.home"]));
		expect(ids(waiting)).not.toContain("go.agents.all");
		expect(ids(waiting)).not.toContain("go.activity.all");
		const act = actions();
		COMMANDS.find((c) => c.id === "settings.open")?.run?.(waiting, act);
		expect(act.open).toHaveBeenCalledWith("/settings/projects/ATL");
		COMMANDS.find((c) => c.id === "go.search")?.run?.(waiting, act);
		expect(act.search).toHaveBeenCalledWith("ATL");
	});

	it("keeps the row the person is on when a read brings more than a group shows (SHIP-756)", () => {
		const many = context({
			project: null,
			view: null,
			projects: Array.from({ length: 12 }, (_, n) => project(`P${n}`, `Open ${n}`)),
		});
		const last = "project:uid-P11";
		const none = { issues: [], hits: undefined };
		expect(keys(paletteSections(many, "open", none))).not.toContain(last);
		expect(keys(paletteSections(many, "open", { ...none, keep: last }))).toContain(last);
	});

	it("opens the issue in focus in a tool, even one ShipFR can't write (SHIP-418)", () => {
		expect(ids(context())).not.toContain("issue.open-in");
		const issue = focus({ editable: false });
		expect(ids(context({ issue }))).toContain("issue.open-in");
		expect(ids(context({ issue: focus({ id: null }) }))).not.toContain("issue.open-in");
		const act = actions();
		COMMANDS.find((c) => c.id === "issue.open-in")?.run?.(context({ issue }), act);
		expect(act.openIn).toHaveBeenCalledWith(issue);
		for (const typed of ["codex", "vs code", "claude desktop", "copy prompt"]) {
			const found = paletteSections(context({ issue }), typed, { issues: [], hits: undefined });
			expect(keys(found)).toContain("command:issue.open-in");
		}
	});

	it("offers the default tool once there is one, for one issue, not for picked ones (SHIP-420)", () => {
		const issue = focus({ editable: false });
		expect(ids(context({ issue }))).not.toContain("issue.open-default");
		expect(ids(context({ defaultTool: true }))).not.toContain("issue.open-default");
		expect(ids(context({ issue, defaultTool: true }))).toContain("issue.open-default");
		const noId = focus({ id: null });
		expect(ids(context({ issue: noId, defaultTool: true }))).not.toContain("issue.open-default");
		const act = actions();
		COMMANDS.find((c) => c.id === "issue.open-default")?.run?.(context({ issue }), act);
		expect(act.openDefault).toHaveBeenCalledWith(issue);
		expect(act.openIn).not.toHaveBeenCalled();
	});

	it("names each command once, each shortcut read from the map (SHIP-299.2)", () => {
		const all = COMMANDS.map((c) => c.id);
		expect(new Set(all).size).toBe(all.length);
		const withKeys = Object.fromEntries(
			COMMANDS.filter((c) => c.shortcut !== null).map((c) => [
				c.id,
				shortcutSteps(c.shortcut ?? [], true),
			]),
		);
		expect(withKeys).toStrictEqual({
			// With issues picked in the list, S, P and A open the selection's commands (SHIP-337.10).
			"selection.status": ["S"],
			"selection.priority": ["P"],
			"selection.assignee": ["A"],
			"issue.status": ["S"],
			"issue.priority": ["P"],
			"issue.assignee": ["A"],
			"issue.open-default": ["O"],
			"move.undo": ["⌘Z"],
			"move.redo": ["⌘⇧Z"],
			"create.issue": ["C"],
			"create.issue-full": ["⇧C"],
			"go.home": ["G", "H"],
			"go.my-work": ["G", "W"],
			"go.inbox": ["G", "N"],
			"go.projects": ["G", "P"],
			"go.overview": ["G", "O"],
			"go.issues": ["G", "I"],
			"go.backlog": ["G", "B"],
			"go.blocked": ["G", "X"],
			"go.milestones": ["G", "M"],
			"go.epics": ["G", "E"],
			"go.cycles": ["G", "C"],
			"go.releases": ["G", "R"],
			"go.changelog": ["G", "L"],
			"go.docs": ["G", "D"],
			"go.agents": ["G", "A"],
			"go.activity": ["G", "V"],
			"settings.open": ["G", ","],
			"go.search": ["/"],
			"go.project": ["⌘⇧P"],
			reference: ["?"],
			"sidebar.toggle": ["["],
		});
		// Every command's shortcut is its map entry's first.
		for (const command of COMMANDS) {
			if (command.shortcut !== null) {
				expect(command.shortcut).toBe(shortcutOf(command.id.replace(/^selection\./, "issue.")));
			}
		}
	});

	it("writes shortcuts for a Mac and for other systems, in keys and in words", () => {
		expect(shortcutSteps([["Mod", "Shift", "P"]], false)).toStrictEqual(["Ctrl⇧P"]);
		expect(shortcutWords([["G"], ["B"]], true)).toBe("G then B");
		expect(shortcutWords([["Mod", "K"]], true)).toBe("Command K");
		expect(shortcutWords([["Mod", "K"]], false)).toBe("Control K");
	});

	it("applies the issue's commands only with an issue in focus that ShipFR would write", () => {
		expect(ids(context())).not.toContain("issue.status");
		expect(ids(context({ issue: focus() }))).toEqual(
			expect.arrayContaining(["issue.status", "issue.priority", "issue.assignee"]),
		);
		expect(ids(context({ issue: focus({ editable: false }) }))).not.toContain("issue.status");
	});

	it("offers a project's views but the one in view, New issue only in a project that is ok, and the other issue view", () => {
		const onIssues = ids(context());
		expect(onIssues).not.toContain("go.issues");
		expect(onIssues).toEqual(expect.arrayContaining(["go.backlog", "go.docs", "create.issue"]));
		expect(ids(context({ view: "docs" }))).toContain("go.issues");
		// With an issue open over the list, Go to Issues goes back to the list.
		expect(ids(context({ issueOpen: true }))).toContain("go.issues");
		expect(ids(context({ project: null, view: null }))).not.toContain("create.issue");
		expect(
			ids(context({ project: project("ATL", "Atlas", { state: "read_only" }) })),
		).not.toContain("create.issue");
		expect(ids(context())).toContain("settings.issue-pane");
		expect(ids(context())).not.toContain("settings.issue-page");
		expect(ids(context({ issueView: "pane" }))).toContain("settings.issue-page");
		expect(ids(context({ projects: [atlas] }))).not.toContain("go.project");
	});

	it("offers New project from anywhere, and Go to Projects but on the projects page (SHIP-299.3)", () => {
		expect(ids(context())).toEqual(expect.arrayContaining(["create.project", "go.projects"]));
		expect(ids(context({ project: null, view: null }))).toContain("create.project");
		expect(ids(context({ project: null, view: null, projectsPage: true }))).not.toContain(
			"go.projects",
		);
		const act = actions();
		COMMANDS.find((c) => c.id === "create.project")?.run?.(context(), act);
		expect(act.createProject).toHaveBeenCalledOnce();
		COMMANDS.find((c) => c.id === "go.projects")?.run?.(context(), act);
		expect(act.open).toHaveBeenCalledWith("/projects");
	});

	it("offers Toggle the sidebar from anywhere, with its key from the map (SHIP-299.6)", () => {
		expect(ids(context())).toContain("sidebar.toggle");
		expect(ids(context({ project: null, view: null }))).toContain("sidebar.toggle");
		const act = actions();
		COMMANDS.find((c) => c.id === "sidebar.toggle")?.run?.(context(), act);
		expect(act.toggleSidebar).toHaveBeenCalledOnce();
		expect(shortcutEntry("sidebar.toggle")?.group).toBe("general");
	});

	it("offers Go to Home and Go to My work from anywhere but themselves (SHIP-299.4)", () => {
		expect(ids(context())).toEqual(expect.arrayContaining(["go.home", "go.my-work"]));
		const home = ids(context({ project: null, view: null, workspacePage: "home" }));
		expect(home).toContain("go.my-work");
		expect(home).not.toContain("go.home");
		const mine = ids(context({ project: null, view: null, workspacePage: "my-work" }));
		expect(mine).toContain("go.home");
		expect(mine).not.toContain("go.my-work");
		const act = actions();
		COMMANDS.find((c) => c.id === "go.home")?.run?.(context(), act);
		expect(act.open).toHaveBeenCalledWith("/");
		COMMANDS.find((c) => c.id === "go.my-work")?.run?.(context(), act);
		expect(act.open).toHaveBeenCalledWith("/my-work");
	});

	it("offers only the moves the issue's workflow allows, and changes nothing for the current state", () => {
		const status = COMMANDS.find((c) => c.id === "issue.status");
		const list = status?.choose?.(context({ issue: focus() }));
		expect(list?.choices.map((c) => c.id)).toStrictEqual([
			"status:specification",
			"status:ready",
			"status:in_progress",
			"status:canceled",
		]);
		expect(list?.choices.find((c) => c.current)?.id).toBe("status:ready");
		const act = actions();
		list?.choices[1]?.run(act);
		expect(act.edit).not.toHaveBeenCalled();
		list?.choices[2]?.run(act);
		expect(act.edit).toHaveBeenCalledWith(
			expect.objectContaining({ ref: "ATL-42" }),
			"status",
			"in_progress",
		);
	});

	it("sets a priority or none, and assigns a known name, a typed one, or no one", () => {
		const issue = focus({ priority: "high", assignee: "dana" });
		const priority = COMMANDS.find((c) => c.id === "issue.priority")?.choose?.(context({ issue }));
		expect(priority?.choices.map((c) => c.title)).toStrictEqual([
			"Urgent",
			"High",
			"Medium",
			"Low",
			"No priority",
		]);
		const act = actions();
		priority?.choices.at(-1)?.run(act);
		expect(act.edit).toHaveBeenCalledWith(issue, "priority", null);

		const assignee = COMMANDS.find((c) => c.id === "issue.assignee")?.choose?.(context({ issue }));
		expect(assignee?.choices.map((c) => c.title)).toStrictEqual(["dana", "ship-cl1", "Unassigned"]);
		expect(assignee?.typed?.("Dana")).toBeNull();
		const typed = assignee?.typed?.("  kim  ");
		expect(typed?.title).toBe("Assign to “kim”");
		typed?.run(act);
		expect(act.edit).toHaveBeenLastCalledWith(issue, "assignee", "kim");
	});

	it("offers Set epic only once the project has an epic, and New epic in a project that is ok (ADR 0031)", () => {
		expect(ids(context({ issue: focus() }))).not.toContain("issue.epic");
		const epics = [
			{ uid: "e-1", id: "epic-1", title: "Sign in", status: "open" as const },
			{ uid: "e-2", id: "epic-2", title: null, status: "done" as const },
		];
		const issue = focus({ epics, epicUid: "e-2" });
		expect(ids(context({ issue }))).toContain("issue.epic");
		const list = COMMANDS.find((c) => c.id === "issue.epic")?.choose?.(context({ issue }));
		expect(list?.choices.map((c) => [c.title, c.current])).toStrictEqual([
			["epic-1 Sign in", false],
			["epic-2", true],
			["No epic", false],
		]);
		const act = actions();
		list?.choices[1]?.run(act);
		expect(act.edit).not.toHaveBeenCalled();
		list?.choices[0]?.run(act);
		expect(act.edit).toHaveBeenCalledWith(issue, "epic", "e-1");
		list?.choices[2]?.run(act);
		expect(act.edit).toHaveBeenLastCalledWith(issue, "epic", null);
		// An issue that names an epic can still leave it, in a project whose epics are gone.
		expect(ids(context({ issue: focus({ epicUid: "e-9" }) }))).toContain("issue.epic");

		expect(ids(context())).toContain("create.epic");
		expect(ids(context({ project: null, view: null }))).not.toContain("create.epic");
		COMMANDS.find((c) => c.id === "create.epic")?.run?.(context(), act);
		expect(act.createEpic).toHaveBeenCalledWith(atlas);
		COMMANDS.find((c) => c.id === "go.epics")?.run?.(context(), act);
		expect(act.open).toHaveBeenCalledWith("/projects/ATL/epics");
	});

	it("offers Cycles, Set cycle and New cycle only as far as the project has cycles (ADR 0031: they are optional)", () => {
		// No cycles: no way to the Cycles view and no Set cycle, but a cycle can be created.
		expect(ids(context({ issue: focus() }))).not.toContain("issue.cycle");
		expect(ids(context()).filter((id) => id.includes("cycles"))).toStrictEqual([]);
		expect(ids(context())).toContain("create.cycle");
		expect(ids(context({ project: null, view: null }))).not.toContain("create.cycle");
		const act = actions();
		COMMANDS.find((c) => c.id === "create.cycle")?.run?.(context(), act);
		expect(act.createCycle).toHaveBeenCalledWith(atlas);

		// With cycles, Go to Cycles opens the view, except from it.
		const withCycles = ids(context({ hasCycles: true })).filter((id) => id.includes("cycles"));
		expect(withCycles).toHaveLength(1);
		expect(
			ids(context({ hasCycles: true, view: "cycles" })).filter((id) => id.includes("cycles")),
		).toStrictEqual([]);
		COMMANDS.find((c) => c.id === withCycles[0])?.run?.(context({ hasCycles: true }), act);
		expect(act.open).toHaveBeenCalledWith("/projects/ATL/cycles");

		const cycles = [
			{ uid: "c-2", id: "cycle-2", title: "Sprint 2", phase: "current" as const, unusable: null },
			{ uid: "c-1", id: "cycle-1", title: null, phase: "past" as const, unusable: null },
			{
				uid: "c-3",
				id: "cycle-3",
				title: "Broken",
				phase: null,
				unusable: "Its file has problems to fix first",
			},
		];
		const issue = focus({ cycles, cycleUid: "c-1" });
		expect(ids(context({ issue }))).toContain("issue.cycle");
		const list = COMMANDS.find((c) => c.id === "issue.cycle")?.choose?.(context({ issue }));
		expect(list?.choices.map((c) => [c.title, c.current])).toStrictEqual([
			["cycle-2 Sprint 2", false],
			["cycle-1", true],
			["No cycle", false],
		]);
		list?.choices[1]?.run(act);
		expect(act.edit).not.toHaveBeenCalled();
		list?.choices[0]?.run(act);
		expect(act.edit).toHaveBeenCalledWith(issue, "cycle", "c-2");
		list?.choices[2]?.run(act);
		expect(act.edit).toHaveBeenLastCalledWith(issue, "cycle", null);
		// A cycle that can't take issues isn't offered, unless the issue is in it.
		const inBroken = focus({ cycles, cycleUid: "c-3" });
		expect(
			COMMANDS.find((c) => c.id === "issue.cycle")
				?.choose?.(context({ issue: inBroken }))
				?.choices.map((c) => c.title),
		).toStrictEqual(["cycle-2 Sprint 2", "cycle-1", "cycle-3 Broken", "No cycle"]);
		// An issue in a cycle can leave it, though the project's cycles are gone.
		expect(ids(context({ issue: focus({ cycleUid: "c-9" }) }))).toContain("issue.cycle");
	});

	it("offers releases only once the project has one: Set release of planned ones, Go to Releases; New release always (ADR 0031)", () => {
		expect(ids(context({ issue: focus() }))).not.toContain("issue.release");
		const releases = [
			{
				uid: "r-1",
				id: "release-1",
				version: "0.11.0",
				title: null,
				status: "released" as const,
				unusable: "Released",
			},
			{
				uid: "r-2",
				id: "release-2",
				version: "0.12.0",
				title: "Trips",
				status: "planned" as const,
				unusable: null,
			},
		];
		const issue = focus({ releases });
		expect(ids(context({ issue }))).toContain("issue.release");
		const list = COMMANDS.find((c) => c.id === "issue.release")?.choose?.(context({ issue }));
		// A released one takes no issue, so it isn't offered.
		expect(list?.choices.map((c) => [c.title, c.current])).toStrictEqual([
			["0.12.0 Trips", false],
			["No release", true],
		]);
		const act = actions();
		list?.choices[0]?.run(act);
		expect(act.edit).toHaveBeenCalledWith(issue, "release", "r-2");
		// The one an issue names stays offered, so it can be seen and left.
		const shipped = focus({ releases, releaseUid: "r-1" });
		const again = COMMANDS.find((c) => c.id === "issue.release")?.choose?.(
			context({ issue: shipped }),
		);
		expect(again?.choices.map((c) => [c.title, c.current])).toStrictEqual([
			["0.11.0", true],
			["0.12.0 Trips", false],
			["No release", false],
		]);

		expect(ids(context())).toContain("create.release");
		expect(ids(context({ project: null, view: null }))).not.toContain("create.release");
		COMMANDS.find((c) => c.id === "create.release")?.run?.(context(), act);
		expect(act.createRelease).toHaveBeenCalledWith(atlas);
		expect(ids(context())).not.toContain("go.releases");
		expect(ids(context({ hasReleases: true }))).toContain("go.releases");
		expect(ids(context({ hasReleases: true, view: "releases" }))).not.toContain("go.releases");
		COMMANDS.find((c) => c.id === "go.releases")?.run?.(context({ hasReleases: true }), act);
		expect(act.open).toHaveBeenCalledWith("/projects/ATL/releases");
	});

	it("relates, unrelates and marks a duplicate, by a listed issue or a typed ID (ADR 0031)", () => {
		const web7 = {
			uid: "u-web-7",
			resolved: true,
			id: "WEB-7",
			title: "Share a trip",
			status: "todo",
			project_uid: "uid-WEB",
			project_key: "WEB",
		};
		const others = [
			{ id: "ATL-42", title: "Add email sign-in", status: "ready" },
			{ id: "ATL-9", title: "Write the README", status: "done" },
			{ id: "ATL-7", title: "Old sign-in", status: "todo" },
		];
		const bare = focus({ others });
		expect(ids(context({ issue: bare }))).toEqual(
			expect.arrayContaining(["issue.relate", "issue.duplicate", "issue.duplicate.keep"]),
		);
		// Remove related and Not a duplicate need its links, and one of them there.
		expect(ids(context({ issue: bare }))).not.toContain("issue.unrelate");
		expect(ids(context({ issue: bare }))).not.toContain("issue.duplicate.clear");
		const issue = focus({ others, links: { related: [web7], duplicateOf: null } });
		expect(ids(context({ issue }))).toContain("issue.unrelate");

		const act = actions();
		const relate = COMMANDS.find((c) => c.id === "issue.relate")?.choose?.(context({ issue }));
		// Not itself; another project's issue is typed by its ID.
		expect(relate?.choices.map((c) => c.id)).toStrictEqual(["relate:ATL-9", "relate:ATL-7"]);
		expect(relate?.typed?.("atl-9")).toBeNull();
		const typed = relate?.typed?.(" WEB-8 ");
		expect(typed?.title).toBe("Relate to “WEB-8”");
		typed?.run(act);
		expect(act.link).toHaveBeenLastCalledWith(issue, { kind: "relate", ref: "WEB-8" });

		const unrelate = COMMANDS.find((c) => c.id === "issue.unrelate")?.choose?.(context({ issue }));
		unrelate?.choices[0]?.run(act);
		expect(act.link).toHaveBeenLastCalledWith(issue, { kind: "unrelate", ref: "WEB-7" });

		const duplicate = COMMANDS.find((c) => c.id === "issue.duplicate")?.choose?.(
			context({ issue }),
		);
		duplicate?.choices.find((c) => c.id === "duplicate:ATL-7")?.run(act);
		expect(act.link).toHaveBeenLastCalledWith(issue, { kind: "duplicate", ref: "ATL-7" });
		// The same, keeping its status, as the issue page's Keep status box does.
		const keep = COMMANDS.find((c) => c.id === "issue.duplicate.keep")?.choose?.(
			context({ issue }),
		);
		expect(keep?.placeholder).toContain("keeps its status");
		keep?.choices.find((c) => c.id === "duplicate-keep:ATL-7")?.run(act);
		expect(act.link).toHaveBeenLastCalledWith(issue, {
			kind: "duplicate",
			ref: "ATL-7",
			keepStatus: true,
		});
		keep?.typed?.("WEB-8")?.run(act);
		expect(act.link).toHaveBeenLastCalledWith(issue, {
			kind: "duplicate",
			ref: "WEB-8",
			keepStatus: true,
		});

		const marked = focus({ others, links: { related: [], duplicateOf: { ...web7 } } });
		COMMANDS.find((c) => c.id === "issue.duplicate.clear")?.run?.(context({ issue: marked }), act);
		expect(act.link).toHaveBeenLastCalledWith(marked, { kind: "duplicate", ref: null });
		expect(ids(context({ issue: { ...marked, editable: false } }))).not.toContain(
			"issue.duplicate.clear",
		);
	});

	it("cancels or retries the open issue's attempt only when its runner takes it (ADR 0030)", () => {
		const both = focus({ attempt: { id: "ATL-31-e1", cancel: true, retry: true } });
		expect(ids(context({ issueOpen: true, issue: both }))).toEqual(
			expect.arrayContaining(["issue.cancel-attempt", "issue.retry-attempt"]),
		);
		// A selected issue, not open: its Agent work panel isn't in view to take the reason.
		expect(ids(context({ issueOpen: false, issue: both }))).not.toContain("issue.cancel-attempt");
		// A runner that takes a cancel only: no Retry.
		const cancelOnly = focus({ attempt: { id: "ATL-31-e1", cancel: true, retry: false } });
		expect(ids(context({ issueOpen: true, issue: cancelOnly }))).toContain("issue.cancel-attempt");
		expect(ids(context({ issueOpen: true, issue: cancelOnly }))).not.toContain(
			"issue.retry-attempt",
		);
		// No attempt read: neither.
		expect(ids(context({ issueOpen: true, issue: focus() }))).not.toContain("issue.retry-attempt");
		const act = actions();
		COMMANDS.find((c) => c.id === "issue.retry-attempt")?.run?.(
			context({ issueOpen: true, issue: both }),
			act,
		);
		expect(act.control).toHaveBeenLastCalledWith(both, "retry");
		COMMANDS.find((c) => c.id === "issue.cancel-attempt")?.run?.(
			context({ issueOpen: true, issue: both }),
			act,
		);
		expect(act.control).toHaveBeenLastCalledWith(both, "cancel");
	});

	it("goes to a project's views by their paths", () => {
		expect(viewHref(atlas, "issues")).toBe("/projects/ATL");
		expect(viewHref(atlas, "backlog")).toBe("/projects/ATL/backlog");
		expect(viewHref(project("A B", "Odd"), "docs")).toBe("/projects/A%20B/docs");
		const act = actions();
		COMMANDS.find((c) => c.id === "go.milestones")?.run?.(context(), act);
		expect(act.open).toHaveBeenCalledWith("/projects/ATL/milestones");
		// Issues, Backlog and Blocked, and Switch project, go back to where you were (SHIP-337.12).
		COMMANDS.find((c) => c.id === "go.blocked")?.run?.(context({ view: "issues" }), act);
		expect(act.open).toHaveBeenLastCalledWith("/projects/ATL/blocked", {
			project: atlas,
			list: "blocked",
		});
		const switching = COMMANDS.find((c) => c.id === "go.project")?.choose?.(
			context({ projects: [atlas, studio] }),
		);
		switching?.choices.find((choice) => choice.id === "project:uid-STU")?.run(act);
		expect(act.open).toHaveBeenLastCalledWith("/projects/STU", { project: studio });
	});
});

describe("ranking what is typed", () => {
	it("scores the whole text, its start, a word's start, anywhere, then letters in order", () => {
		expect(wordScore("backlog", "Backlog")).toBe(100);
		expect(wordScore("back", "Backlog")).toBe(80);
		expect(wordScore("42", "ATL-42")).toBe(60);
		expect(wordScore("log", "Backlog")).toBe(40);
		expect(wordScore("gtb", "Go to Backlog")).toBe(0);
		expect(wordScore("gtb", "Go to Backlog", true)).toBe(10);
		// Letters in order inside words are not initials: "sign" never finds "Set priority to Urgent".
		expect(wordScore("sign", "Set priority to Urgent", true)).toBe(0);
	});

	it("puts an exact ID first and needs every word of a longer query", () => {
		const item = { title: "Add email sign-in", hint: "ATL-42", keywords: [], detail: "ATL" };
		expect(itemScore("atl-42", item)).toBe(1000);
		expect(itemScore("email sign", item)).toBeGreaterThan(0);
		expect(itemScore("email nothing", item)).toBe(0);
		expect(
			itemScore("backlog studio", { title: "Backlog", hint: null, keywords: [], detail: "Studio" }),
		).toBe(100);
		expect(
			itemScore("studio", { title: "Backlog", hint: null, keywords: [], detail: "Studio" }),
		).toBe(0);
	});
});

describe("the palette's results", () => {
	const issues = [
		row("ATL-42", "Add email sign-in"),
		row("ATL-9", "Write the README", { status: "done" }),
	];

	it("lists the commands that apply with nothing typed, the issue's first, and never their choices", () => {
		const sections = paletteSections(context({ issue: focus() }), "", { issues, hits: undefined });
		expect(sections.map((s) => s.group)).toStrictEqual([
			"issue",
			"create",
			"navigation",
			"settings",
		]);
		expect(titles(sections)).not.toContain("Change status to In Progress");
		expect(keys(sections)).not.toContain("project:uid-STU");
	});

	it("finds a project, another project's view, and a command's choice by typing", () => {
		const projects = paletteSections(context(), "studio", { issues, hits: undefined });
		expect(projects[0]?.items[0]?.key).toBe("project:uid-STU");
		expect(keys(projects)).not.toContain("view:uid-STU:backlog");
		const view = paletteSections(context(), "studio backlog", { issues, hits: undefined });
		expect(view[0]?.items[0]?.key).toBe("view:uid-STU:backlog");
		// The project and its lists go back to where you were in them (SHIP-337.12); other views open at their path.
		expect(find(view, "view:uid-STU:backlog").select).toStrictEqual({
			kind: "open",
			href: "/projects/STU/backlog",
			recover: { project: studio, list: "backlog" },
		});
		expect(find(projects, "project:uid-STU").select).toStrictEqual({
			kind: "open",
			href: "/projects/STU",
			recover: { project: studio },
		});
		const docs = paletteSections(context(), "studio docs", { issues, hits: undefined });
		expect(find(docs, "view:uid-STU:docs").select).toStrictEqual({
			kind: "open",
			href: "/projects/STU/docs",
		});

		const status = paletteSections(context({ issue: focus() }), "progress", {
			issues,
			hits: undefined,
		});
		expect(status[0]?.items[0]?.title).toBe("Change status to In Progress");
		// The current value is never offered as a change.
		const ready = paletteSections(context({ issue: focus() }), "status ready", {
			issues,
			hits: undefined,
		});
		expect(titles(ready)).not.toContain("Change status to Ready");
	});

	it("finds the project's issues by ID or title, an exact ID in Go to, and opens them", () => {
		const byId = paletteSections(context(), "atl-42", { issues, hits: undefined });
		expect(byId[0]?.group).toBe("goto");
		expect(byId[0]?.items[0]?.select).toStrictEqual({
			kind: "open",
			href: "/projects/ATL/issues/ATL-42",
		});
		const byTitle = paletteSections(context(), "readme", { issues, hits: undefined });
		expect(byTitle[0]?.items[0]?.key).toBe("issue:uid-ATL:ATL-9");
	});

	it("adds the search's issues of other projects and its documents, without the project's own twice", () => {
		const hits = [
			issueHit(atlas, "ATL-42", "Add email sign-in"),
			issueHit(studio, "STU-1", "Sketch the sign-in page"),
			docHit(atlas, "docs/sessions.md", "Sessions"),
		];
		const sections = paletteSections(context(), "sign", { issues, hits });
		const all = keys(sections);
		expect(all.filter((key) => key.includes("ATL-42"))).toHaveLength(1);
		expect(all).toContain("hit:uid-STU:issue:.shipfr/issues/STU-1.md");
		// A document that matched in its body, not its title, still shows, after anything matched by name.
		const docs = sections.find((s) => s.group === "documents");
		expect(docs?.items[0]?.select).toStrictEqual({
			kind: "open",
			href: "/projects/ATL/docs/docs/sessions.md",
		});
		expect(sections.at(-1)?.items[0]?.title).toBe("Search everywhere for “sign”");
	});

	it("treats the search's exact ID as Go to", () => {
		const hits = [issueHit(studio, "STU-1", "Sketch the sign-in page", "id")];
		const sections = paletteSections(context(), "stu-1", { issues, hits });
		expect(sections[0]?.group).toBe("goto");
		expect(sections[0]?.items[0]?.hint).toBe("STU-1");
	});

	it("narrows a command's choices by what is typed and adds the typed one where the command allows", () => {
		const list = COMMANDS.find((c) => c.id === "issue.assignee")?.choose?.(
			context({ issue: focus() }),
		);
		if (list === undefined) throw new Error("no assignee list");
		expect(titles(choiceSections(list, ""))).toStrictEqual(["dana", "ship-cl1", "Unassigned"]);
		expect(titles(choiceSections(list, "ship"))).toStrictEqual(["ship-cl1", "Assign to “ship”"]);
		const simple = COMMANDS.find((c) => c.id === "issue.status")?.choose?.(
			context({ issue: focus({ status: "todo", states: SIMPLE_WORKFLOW.states }) }),
		);
		if (simple === undefined) throw new Error("no status list");
		expect(choiceSections(simple, "zzz")).toStrictEqual([]);
	});
});

const picked = (over: Partial<PickedRow> = {}): PickedRow => ({
	status: "todo",
	priority: null,
	assignee: null,
	labels: [],
	milestoneUid: null,
	epicUid: null,
	cycleUid: null,
	releaseUid: null,
	...over,
});

const selection = (over: Partial<SelectionInFocus> = {}): SelectionInFocus => ({
	projectUid: atlas.uid,
	refs: ["ATL-1", "ATL-2"],
	rows: [picked(), picked({ status: "in_progress", labels: ["ui"] })],
	states: SOFTWARE_WORKFLOW.states,
	assignees: ["dana"],
	labels: ["api", "ui"],
	milestones: [],
	epics: [],
	cycles: [],
	releases: [],
	...over,
});

describe("the selection's commands (SHIP-337.10)", () => {
	it("take the place of the issue's edits while issues are picked, with Milestone, Epic, Cycle and Release once the project has one", () => {
		const both = ids(context({ issue: focus(), selection: selection() }));
		expect(both).toContain("selection.status");
		expect(both).toContain("selection.labels");
		expect(both).not.toContain("selection.milestone");
		expect(both).not.toContain("selection.epic");
		expect(both).not.toContain("issue.status");
		// Relating and duplicates stay the open issue's.
		expect(both).toContain("issue.relate");
		const alone = ids(context({ issue: focus() }));
		expect(alone).toContain("issue.status");
		expect(alone).not.toContain("selection.status");
		const epics = ids(
			context({
				selection: selection({
					epics: [{ uid: "e1", id: "epic-1", title: "Sign-in", status: "open" }],
				}),
			}),
		);
		expect(epics).toContain("selection.epic");
	});

	it("wait while the project's last bulk edit is saving, so S, P and A never offer a change that would be dropped", () => {
		const saving = ids(context({ issue: focus(), selection: selection({ saving: true }) }));
		expect(saving.filter((id) => id.startsWith("selection."))).toStrictEqual([]);
		// Nor do the issue's own edits come back: the picked issues are still what S, P and A mean.
		expect(saving).not.toContain("issue.status");
		expect(ids(context({ selection: selection({ saving: false }) }))).toContain("selection.status");
	});

	it("offers every state, marks one every picked issue has, and sends the change with its words", () => {
		const command = COMMANDS.find((each) => each.id === "selection.status");
		const list = command?.choose?.(context({ selection: selection() }));
		expect(list?.title).toBe("Change status of 2 issues");
		expect(list?.choices.map((choice) => choice.id)).toStrictEqual(
			SOFTWARE_WORKFLOW.states.map((state) => `status:${state.slug}`),
		);
		const done = list?.choices.find((choice) => choice.id === "status:done");
		const run = actions();
		done?.run(run);
		expect(run.bulkEdit).toHaveBeenCalledWith(
			selection(),
			{ status: "done" },
			"Change status to Done",
		);
		const same = COMMANDS.find((each) => each.id === "selection.priority")?.choose?.(
			context({ selection: selection() }),
		);
		expect(same?.choices.find((choice) => choice.current)?.id).toBe("priority:none");
	});

	it("adds a label some lack, removes one any has, and adds a typed new one", () => {
		const list = COMMANDS.find((each) => each.id === "selection.labels")?.choose?.(
			context({ selection: selection() }),
		);
		expect(list?.choices.map((choice) => choice.title)).toStrictEqual([
			"Add api",
			"Add ui",
			"Remove ui",
		]);
		const typed = list?.typed?.("docs");
		const run = actions();
		typed?.run(run);
		expect(run.bulkEdit).toHaveBeenCalledWith(
			selection(),
			{ add_labels: ["docs"] },
			"Add label docs",
		);
		expect(list?.typed?.("UI")).toBeNull();
	});
});
