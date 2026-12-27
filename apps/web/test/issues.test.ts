import {
	type ClaimView,
	type IssueList,
	type IssueListItem,
	type IssueStatus,
	type LiveClaimList,
	type ServiceEvent,
	SOFTWARE_WORKFLOW,
	type WorkflowState,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import {
	activeHolders,
	activeLabel,
	agentsLabel,
	CURRENT_CYCLE,
	countByStatus,
	currentCycle,
	currentCycleProblem,
	currentCycleText,
	filterIssues,
	findIssue,
	groupIssues,
	heldIssues,
	holderVia,
	invalidationsFor,
	issueRef,
	liveClaim,
	moveSelection,
	NEXT_CYCLE,
	NO_FILTER,
	nextCycle,
	panelLayout,
	progressText,
	relativeTime,
	toggleState,
	toggleValue,
	valueCounts,
	visibleLabels,
	waitingOnProject,
	waitsText,
} from "../src/issues.ts";

function issue(
	n: number,
	status: IssueStatus | null,
	more: Partial<IssueListItem> = {},
): IssueListItem {
	return {
		uid: `uid-${n}`,
		id: `ATL-${n}`,
		title: `Issue ${n}`,
		status,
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
		file: `.shipfr/issues/ATL-${n}.md`,
		state: "ok",
		valid: true,
		diagnostics: [],
		revision: `sha256:${n}`,
		updated_at: "2026-11-30T10:00:00.000Z",
		claim: null,
		...more,
	};
}

describe("groupIssues", () => {
	it("groups by status in workflow order, keeping the CLI's order inside each group, and hides empty groups", () => {
		const groups = groupIssues([
			issue(1, "done"),
			issue(2, "todo"),
			issue(3, "in_progress"),
			issue(4, "todo"),
			issue(5, "done"),
		]);
		expect(groups.map((g) => [g.status, g.label, g.issues.map((i) => i.id)])).toStrictEqual([
			["todo", "To Do", ["ATL-2", "ATL-4"]],
			["in_progress", "In Progress", ["ATL-3"]],
			["done", "Done", ["ATL-1", "ATL-5"]],
		]);
	});

	it("keeps an invalid file in its status's group, and one with no readable status in a last group", () => {
		const broken = issue(7, "review", { state: "invalid", valid: false });
		const noStatus = issue(8, null, { state: "invalid", valid: false, title: null });
		const groups = groupIssues([noStatus, issue(6, "todo"), broken]);
		expect(groups.map((g) => [g.status, g.label, g.issues.length])).toStrictEqual([
			["todo", "To Do", 1],
			["review", "Review", 1],
			[null, "No status", 1],
		]);
		expect(groups[1]?.issues[0]).toBe(broken);
	});

	it("is empty for no issues", () => {
		expect(groupIssues([])).toStrictEqual([]);
	});
});

describe("groupIssues with the project's states", () => {
	it("follows the software preset's order and labels, then any status it lacks, then No status", () => {
		const groups = groupIssues(
			[
				issue(1, "done"),
				issue(2, "ready"),
				issue(3, "validation"),
				issue(4, "triage"),
				issue(5, "todo"),
				issue(6, null),
			],
			SOFTWARE_WORKFLOW.states,
		);
		expect(groups.map((g) => [g.status, g.label])).toStrictEqual([
			["triage", "Triage"],
			["ready", "Ready"],
			["validation", "Validation"],
			["done", "Done"],
			// Left in a state of another workflow: shown by the presets' label, after the project's states.
			["todo", "To Do"],
			[null, "No status"],
		]);
	});

	it("shows a workflow file's own labels and order", () => {
		const states: WorkflowState[] = [
			{
				slug: "next",
				label: "Up next",
				category: "unstarted",
				order: 1,
				next: "any",
				requires: [],
			},
			{ slug: "doing", label: "Doing", category: "started", order: 2, next: "any", requires: [] },
			{ slug: "shipped", label: "Shipped", category: "done", order: 3, next: "any", requires: [] },
		];
		const groups = groupIssues([issue(1, "shipped"), issue(2, "next"), issue(3, "doing")], states);
		expect(groups.map((g) => g.label)).toStrictEqual(["Up next", "Doing", "Shipped"]);
	});
});

describe("filterIssues", () => {
	const all = [
		issue(1, "ready"),
		issue(2, "in_progress", { blocked: true, blocked_type: "decision" }),
		issue(3, "review"),
		issue(4, null, { state: "invalid", valid: false }),
		issue(5, "ready", { blocked: true }),
	];
	const ids = (list: readonly IssueListItem[]): (string | null)[] => list.map((i) => i.id);

	it("keeps everything without a filter", () => {
		expect(filterIssues(all, NO_FILTER)).toBe(all);
	});

	it("keeps the states chosen, and a file whose status can't be read, as issue list --status does", () => {
		const filter = toggleState(toggleState(NO_FILTER, "ready"), "review");
		expect(filter.states).toStrictEqual(["ready", "review"]);
		expect(ids(filterIssues(all, filter))).toStrictEqual(["ATL-1", "ATL-3", "ATL-4", "ATL-5"]);
		expect(toggleState(filter, "ready").states).toStrictEqual(["review"]);
	});

	it("keeps blocked issues, or those not blocked, and combines with states", () => {
		expect(ids(filterIssues(all, { ...NO_FILTER, blocked: true }))).toStrictEqual([
			"ATL-2",
			"ATL-5",
		]);
		expect(ids(filterIssues(all, { ...NO_FILTER, blocked: false }))).toStrictEqual([
			"ATL-1",
			"ATL-3",
			"ATL-4",
		]);
		expect(
			ids(filterIssues(all, { ...NO_FILTER, states: ["ready"], blocked: true })),
		).toStrictEqual(["ATL-5"]);
	});

	// SHIP-299.5: the Overview's Claimed count opens the list filtered to the live claims.
	it("keeps issues with a live claim, or those without, by the given clock", () => {
		const now = Date.parse("2026-12-05T12:00:00.000Z");
		const held = (actor: string, expires: string): IssueListItem["claim"] => ({
			actor,
			via: "cli",
			agent: null,
			session: null,
			generation: 1,
			epoch: 1,
			claimed_at: "2026-12-05T11:00:00.000Z",
			renewed_at: "2026-12-05T11:00:00.000Z",
			expires_at: expires,
		});
		const claimed = [
			issue(1, "todo", { claim: held("dana", "2026-12-05T12:30:00.000Z") }),
			// Its lease ran out since the list was read: no longer claimed.
			issue(2, "todo", { claim: held("kim", "2026-12-05T11:59:00.000Z") }),
			issue(3, "in_progress", { claim: held("ship-cl", "2026-12-05T13:00:00.000Z") }),
			issue(4, "todo"),
		];
		expect(ids(filterIssues(claimed, { ...NO_FILTER, claimed: true }, [], now))).toStrictEqual([
			"ATL-1",
			"ATL-3",
		]);
		expect(ids(filterIssues(claimed, { ...NO_FILTER, claimed: false }, [], now))).toStrictEqual([
			"ATL-2",
			"ATL-4",
		]);
		expect(
			ids(filterIssues(claimed, { ...NO_FILTER, claimed: true, states: ["todo"] }, [], now)),
		).toStrictEqual(["ATL-1"]);
	});

	describe("by label, priority, type, assignee and milestone (SHIP-289.5)", () => {
		const m1 = { id: "m-1", uid: "mu-1" };
		const m2 = { id: "m-2", uid: "mu-2" };
		const many = [
			issue(1, "todo", { labels: ["Web", "cli"], priority: "high", type: "bug", assignee: "dana" }),
			issue(2, "todo", { labels: ["web"], priority: "urgent", milestone_uid: "mu-1" }),
			issue(3, "done", {
				priority: "low",
				type: "Feature",
				assignee: "Dana",
				milestone_uid: "mu-2",
			}),
			issue(4, "todo", { type: "bug", assignee: "ship-cl", milestone_uid: "mu-1" }),
			// Its labels break their rule: a label filter keeps it, as issue list does.
			issue(5, "todo", {
				diagnostics: [
					{ code: "validation.wrong_type", severity: "error", message: "x", key: "labels" },
				],
			}),
		];
		const keep = (filter: Partial<typeof NO_FILTER>): (string | null)[] =>
			ids(filterIssues(many, { ...NO_FILTER, ...filter }, [m1, m2]));

		it("keeps issues with any of a field's values, ignoring case, and none for null", () => {
			expect(keep({ labels: ["WEB"] })).toStrictEqual(["ATL-1", "ATL-2", "ATL-5"]);
			expect(keep({ labels: [null] })).toStrictEqual(["ATL-3", "ATL-4", "ATL-5"]);
			expect(keep({ priorities: ["urgent", "low"] })).toStrictEqual(["ATL-2", "ATL-3"]);
			expect(keep({ priorities: [null] })).toStrictEqual(["ATL-4", "ATL-5"]);
			expect(keep({ types: ["feature"] })).toStrictEqual(["ATL-3"]);
			expect(keep({ types: ["bug", null] })).toStrictEqual(["ATL-1", "ATL-2", "ATL-4", "ATL-5"]);
			expect(keep({ assignees: ["DANA"] })).toStrictEqual(["ATL-1", "ATL-3"]);
			expect(keep({ assignees: [null] })).toStrictEqual(["ATL-2", "ATL-5"]);
		});

		it("names epics by ID, none for no epic; an epic_uid that names no epic keeps only to its own UID (ADR 0031)", () => {
			const e1 = { id: "epic-1", uid: "eu-1" };
			const epicked = [
				issue(1, "todo", { epic_uid: "eu-1" }),
				issue(2, "todo"),
				issue(3, "todo", {
					epic_uid: "eu-9",
					diagnostics: [
						{ code: "link.epic_unresolved", severity: "warning", message: "x", key: "epic_uid" },
					],
				}),
			];
			const by = (epics: (string | null)[]) =>
				ids(filterIssues(epicked, { ...NO_FILTER, epics }, [], Date.now(), [e1]));
			expect(by(["EPIC-1"])).toStrictEqual(["ATL-1"]);
			expect(by([null])).toStrictEqual(["ATL-2"]);
			expect(by(["epic-7"])).toStrictEqual([]);
		});

		it("names releases by ID, none for no release; a release_uid that names no release keeps only to its own UID (ADR 0031)", () => {
			const r4 = { id: "release-4", uid: "ru-4", names: ["ru-4", "0.12.0"] };
			const planned = [
				issue(1, "todo", { release_uid: "ru-4" }),
				issue(2, "todo"),
				issue(3, "todo", {
					release_uid: "ru-9",
					diagnostics: [
						{
							code: "link.release_unresolved",
							severity: "warning",
							message: "x",
							key: "release_uid",
						},
					],
				}),
			];
			const by = (releases: (string | null)[]) =>
				ids(filterIssues(planned, { ...NO_FILTER, releases }, [], Date.now(), [], [], [r4]));
			expect(by(["RELEASE-4"])).toStrictEqual(["ATL-1"]);
			expect(by([null])).toStrictEqual(["ATL-2"]);
			expect(by(["release-7"])).toStrictEqual([]);
			// ADR 0031, "One issue query": a release is named by its ID, UID or version alike.
			expect(by(["0.12.0"])).toStrictEqual(["ATL-1"]);
			expect(by(["RU-4"])).toStrictEqual(["ATL-1"]);
			expect(by(["0.13.0"])).toStrictEqual([]);
		});

		it("names milestones by ID in any case; an ID no milestone has keeps nothing", () => {
			expect(keep({ milestones: ["M-1"] })).toStrictEqual(["ATL-2", "ATL-4"]);
			expect(keep({ milestones: ["m-2", null] })).toStrictEqual(["ATL-1", "ATL-3", "ATL-5"]);
			expect(keep({ milestones: ["m-9"] })).toStrictEqual([]);
		});

		it("combines the fields with each other and with states and blocked", () => {
			expect(keep({ types: ["bug"], milestones: ["m-1"] })).toStrictEqual(["ATL-4"]);
			expect(keep({ assignees: ["dana"], states: ["todo"] })).toStrictEqual(["ATL-1"]);
			expect(keep({ labels: ["web"], priorities: ["urgent"], blocked: false })).toStrictEqual([
				"ATL-2",
			]);
		});

		it("toggles a value in and out, ignoring case", () => {
			const on = toggleValue(toggleValue(NO_FILTER, "labels", "web"), "labels", null);
			expect(on.labels).toStrictEqual(["web", null]);
			expect(toggleValue(on, "labels", "WEB").labels).toStrictEqual([null]);
			expect(toggleValue(on, "labels", null).labels).toStrictEqual(["web"]);
		});

		it("offers each field's values with counts, none first, and chosen values no issue has", () => {
			expect(valueCounts(many, "labels")).toStrictEqual([
				{ value: null, count: 3 },
				{ value: "cli", count: 1 },
				{ value: "Web", count: 2 },
			]);
			expect(valueCounts(many, "assignees", ["nobody"])).toStrictEqual([
				{ value: null, count: 2 },
				{ value: "dana", count: 2 },
				{ value: "nobody", count: 0 },
				{ value: "ship-cl", count: 1 },
			]);
		});
	});

	it("keeps a parent's children by its ID or UID, top-level issues for none, and delegates ignoring case (ADR 0031)", () => {
		const family = [
			issue(1, "todo"),
			issue(2, "todo", { parent_uid: "uid-1", delegate: "claude" }),
			issue(3, "todo", { parent_uid: "uid-1" }),
			// From a service before parent_uid: no parent as far as the filter can tell.
			issue(4, "todo", { delegate: "codex" }),
		];
		const keep = (filter: Partial<typeof NO_FILTER>): (string | null)[] =>
			ids(filterIssues(family, { ...NO_FILTER, ...filter }));
		expect(keep({ parents: ["atl-1"] })).toStrictEqual(["ATL-2", "ATL-3"]);
		expect(keep({ parents: ["uid-1"] })).toStrictEqual(["ATL-2", "ATL-3"]);
		expect(keep({ parents: [null] })).toStrictEqual(["ATL-1", "ATL-4"]);
		expect(keep({ parents: ["ATL-9"] })).toStrictEqual([]);
		expect(keep({ delegates: ["Claude", "codex"] })).toStrictEqual(["ATL-2", "ATL-4"]);
		expect(keep({ delegates: [null], parents: ["ATL-1"] })).toStrictEqual(["ATL-3"]);
	});

	it("counts each status for the menu", () => {
		expect([...countByStatus(all)]).toStrictEqual([
			["ready", 2],
			["in_progress", 1],
			["review", 1],
		]);
	});
});

describe("progressText", () => {
	it("adds both sections, and names each that has items", () => {
		expect(
			progressText({
				acceptance_criteria: { checked: 1, total: 3 },
				definition_of_done: { checked: 1, total: 2 },
			}),
		).toStrictEqual({
			checked: 2,
			total: 5,
			short: "2/5",
			full: "Acceptance criteria 1/3, Definition of Done 1/2",
		});
		expect(
			progressText({
				acceptance_criteria: { checked: 2, total: 2 },
				definition_of_done: { checked: 0, total: 0 },
			})?.full,
		).toBe("Acceptance criteria 2/2");
	});

	it("is null with nothing to check or no body", () => {
		const none = { checked: 0, total: 0 };
		expect(progressText({ acceptance_criteria: none, definition_of_done: none })).toBeNull();
		expect(progressText(null)).toBeNull();
	});
});

describe("issueRef and findIssue", () => {
	it("names an issue by its readable ID, else its UID, else its file name", () => {
		expect(issueRef(issue(1, "todo"))).toBe("ATL-1");
		expect(issueRef(issue(2, "todo", { id: null }))).toBe("uid-2");
		expect(issueRef(issue(3, null, { id: null, uid: null, file: ".shipfr/issues/notes.md" }))).toBe(
			"file:notes.md",
		);
	});

	it("finds an issue by ID in any case, by UID, or by file name", () => {
		const list = [
			issue(1, "todo"),
			issue(2, "todo", { id: null }),
			issue(3, null, { id: null, uid: null, file: ".shipfr/issues/notes.md" }),
		];
		expect(findIssue(list, "atl-1")?.uid).toBe("uid-1");
		expect(findIssue(list, "uid-2")?.uid).toBe("uid-2");
		expect(findIssue(list, "file:notes.md")?.file).toBe(".shipfr/issues/notes.md");
		expect(findIssue(list, "ATL-9")).toBeUndefined();
		expect(findIssue(list, "file:")).toBeUndefined();
	});
});

describe("visibleLabels", () => {
	it("shows up to two labels, then a count of the rest", () => {
		expect(visibleLabels([])).toStrictEqual({ shown: [], more: 0 });
		expect(visibleLabels(["a", "b"])).toStrictEqual({ shown: ["a", "b"], more: 0 });
		expect(visibleLabels(["a", "b", "c", "d"])).toStrictEqual({ shown: ["a", "b"], more: 2 });
	});
});

describe("relativeTime", () => {
	const now = new Date("2026-11-30T12:00:00.000Z").getTime();
	const ago = (ms: number): string => new Date(now - ms).toISOString();

	it("says now, then minutes, hours and days, then a date", () => {
		expect(relativeTime(ago(10_000), now, "en")).toBe("now");
		expect(relativeTime(ago(60_000), now, "en")).toBe("1 m");
		expect(relativeTime(ago(18 * 60_000), now, "en")).toBe("18 m");
		expect(relativeTime(ago(3 * 3_600_000), now, "en")).toBe("3 h");
		expect(relativeTime(ago(2 * 86_400_000), now, "en")).toBe("2 d");
		expect(relativeTime("2026-10-03T09:00:00.000Z", now, "en")).toBe("Oct 3");
		expect(relativeTime("2025-10-03T09:00:00.000Z", now, "en")).toBe("Oct 3, 2025");
	});

	it("treats a time ahead of the clock as now, and has nothing to say without one", () => {
		expect(relativeTime(ago(-60_000), now, "en")).toBe("now");
		expect(relativeTime(null, now, "en")).toBe("");
		expect(relativeTime("not a date", now, "en")).toBe("");
	});
});

describe("moveSelection", () => {
	it("moves down and up with the arrows and J and K, stopping at the ends", () => {
		expect(moveSelection("ArrowDown", 0, 3)).toBe(1);
		expect(moveSelection("j", 1, 3)).toBe(2);
		expect(moveSelection("ArrowDown", 2, 3)).toBe(2);
		expect(moveSelection("ArrowUp", 2, 3)).toBe(1);
		expect(moveSelection("k", 0, 3)).toBe(0);
	});

	it("jumps to the ends with Home and End", () => {
		expect(moveSelection("Home", 2, 3)).toBe(0);
		expect(moveSelection("End", 0, 3)).toBe(2);
	});

	it("starts at the first row when nothing is selected", () => {
		expect(moveSelection("ArrowDown", -1, 3)).toBe(0);
		expect(moveSelection("ArrowUp", -1, 3)).toBe(0);
	});

	it("ignores other keys and empty lists", () => {
		expect(moveSelection("Enter", 0, 3)).toBeNull();
		expect(moveSelection("x", 0, 3)).toBeNull();
		expect(moveSelection("ArrowDown", -1, 0)).toBeNull();
	});
});

describe("what a row waits on (SHIP-433.3)", () => {
	const wait = (id: string | null, project_uid?: string) => ({
		uid: `u-${id}`,
		id,
		...(project_uid === undefined ? {} : { project_uid }),
	});

	it("names one issue, counts several, and lists every ID for the title", () => {
		expect(waitsText([wait("ATL-2")])).toStrictEqual({
			text: "Waits on ATL-2",
			all: "Waits on ATL-2",
		});
		expect(waitsText([wait("ATL-2"), wait("WEB-7", "p-2"), wait(null, "p-3")])).toStrictEqual({
			text: "Waits on 3 issues",
			all: "Waits on ATL-2, WEB-7, 1 issue not found here",
		});
		expect(waitsText([wait(null)])).toStrictEqual({
			text: "Waits on 1 issue",
			all: "Waits on 1 issue not found here",
		});
	});

	it("says nothing with none open, or from an older service that has no such field", () => {
		expect(waitsText([])).toBeNull();
		expect(waitsText(undefined)).toBeNull();
	});

	it("reads another project's list again when an issue it names may have changed", () => {
		const event = (kind: string): ServiceEvent =>
			({ type: "change", kind, project: { uid: "p-2", key: "WEB", path: "/w" } }) as ServiceEvent;
		const list = (...waits: ReturnType<typeof wait>[]) =>
			({ issues: [{ waits_on: waits }, {}] }) as unknown as Pick<IssueList, "issues">;
		const lists = [
			["p-1", list(wait("ATL-2"), wait("WEB-7", "p-2"))],
			["p-2", list(wait("WEB-1"))],
			["p-3", list(wait("OLD-1", "p-9"))],
			["p-4", undefined],
		] as const;
		for (const kind of ["issue.edited", "issue.deleted", "issue.renamed", "project.archived"]) {
			expect(waitingOnProject(event(kind), lists), kind).toStrictEqual(["p-1"]);
		}
		for (const kind of ["issue.claim_renewed", "execution.updated", "request.created"]) {
			expect(waitingOnProject(event(kind), lists), kind).toStrictEqual([]);
		}
		expect(waitingOnProject({ type: "resync" } as ServiceEvent, lists)).toStrictEqual([]);
	});
});

describe("invalidationsFor", () => {
	const project = { uid: "p-1", key: "ATL", path: "/dev/atlas" };
	const change = (kind: string, issueRef = true): ServiceEvent =>
		({
			type: "change",
			cursor: "r.1",
			at: "2026-11-30T12:00:00Z",
			kind,
			origin: "external",
			project,
			issue: issueRef ? { uid: "u", id: "ATL-1", file: "ATL-1.md", previous_file: null } : null,
			revision: null,
			fields: null,
		}) as ServiceEvent;

	it("refreshes the project's issues, open details, searches and index state on any issue change", () => {
		expect(
			invalidationsFor({ ...change("issue.edited"), origin: "shipfr" } as ServiceEvent),
		).toStrictEqual([
			["project", "p-1"],
			["doc-links", "p-1"],
			["search"],
			["index"],
			["activity"],
		]);
		// A request names its issue by ID, so a new, renamed or deleted issue reads the project's requests too.
		for (const kind of ["issue.created", "issue.renamed", "issue.deleted"]) {
			expect(invalidationsFor(change(kind))).toStrictEqual([
				["project", "p-1"],
				["requests", "p-1"],
				["doc-links", "p-1"],
				["search"],
				["index"],
				["activity"],
			]);
		}
	});

	it("reads a project's requests again only for a request, project or issue ID change (SHIP-333.3)", () => {
		const keys = (kind: string) => {
			const stale = invalidationsFor(change(kind));
			return stale === "all" ? stale : stale.map((key) => key.join(" "));
		};
		for (const kind of [
			"request.created",
			"request.resolved",
			"request.changed",
			"project.edited",
		]) {
			expect(keys(kind)).toContain("requests p-1");
		}
		for (const kind of ["issue.created", "issue.renamed", "issue.deleted"]) {
			expect(keys(kind)).toContain("requests p-1");
		}
		// An issue file edited outside ShipFR may have a new `id`, which the request rows show.
		expect(keys("issue.edited")).toContain("requests p-1");
		// The sidebar reads them on every page: a renewal, a progress report or ShipFR's own edit leaves them be.
		for (const kind of [
			"issue.claim_renewed",
			"execution.updated",
			"issue.claimed",
			"comment.added",
		]) {
			expect(keys(kind)).not.toContain("requests p-1");
		}
		const own = invalidationsFor({
			...change("issue.edited"),
			origin: "shipfr",
			fields: ["title"],
		} as ServiceEvent);
		expect(own === "all" ? own : own.map((key) => key.join(" "))).not.toContain("requests p-1");
	});

	it("reads the link report again only for a change that can move a link (SHIP-330.8)", () => {
		const edited = (fields: readonly string[]): ServiceEvent =>
			({ ...change("issue.edited"), origin: "shipfr", fields }) as ServiceEvent;
		const keys = (event: ServiceEvent) => {
			const stale = invalidationsFor(event);
			return stale === "all" ? stale : stale.map((key) => key.join(" "));
		};
		// A status or title edit keeps every line of the file where it was.
		for (const fields of [["status"], ["title"], ["status", "title"]]) {
			expect(keys(edited(fields))).not.toContain("doc-links p-1");
		}
		// The body, or a key that can be added, removed or grow, which moves the body's links to other lines.
		for (const fields of [
			["body"],
			["status", "documents"],
			["assignee", "labels"],
			["rank"],
			["blocked"],
		]) {
			expect(keys(edited(fields))).toContain("doc-links p-1");
		}
		for (const kind of [
			"issue.claimed",
			"issue.claim_renewed",
			"comment.added",
			"execution.updated",
			"request.created",
		]) {
			expect(keys(change(kind))).not.toContain("doc-links p-1");
		}
		expect(keys(change("project.edited", false))).toContain("doc-links p-1");
	});

	it("refreshes the project on a document change, and on any change of a kind it doesn't know", () => {
		const documentChange = {
			...change("document.changed", false),
			document: { path: "docs/guide.md", mount: "docs", previous_path: null },
		} as ServiceEvent;
		const refreshed = [
			["project", "p-1"],
			["doc-links", "p-1"],
			["search"],
			["index"],
			["activity"],
		];
		expect(invalidationsFor(documentChange)).toStrictEqual(refreshed);
		expect(invalidationsFor(change("something.newer", false))).toStrictEqual(refreshed);
	});

	it("refreshes the project list too on a project change", () => {
		const common = [
			["projects"],
			["project", "p-1"],
			["requests", "p-1"],
			["live-claims"],
			["doc-links", "p-1"],
			["search"],
			["index"],
			["activity"],
		];
		// The settings screen's reads of this machine (ADR 0034) only when the registry or a project's place moved:
		// health runs `doctor --all`, so a milestone, a view or a mount written by an agent leaves it be.
		const machine = [["health"], ["home"], ["workspace"]];
		for (const kind of [
			"project.added",
			"project.restored",
			"project.relocated",
			"project.checkouts_changed",
			"project.archived",
			"project.unarchived",
			"project.unregistered",
		]) {
			expect(invalidationsFor(change(kind, false)), kind).toStrictEqual([...common, ...machine]);
		}
		expect(invalidationsFor(change("project.edited", false))).toStrictEqual(common);
	});

	it("refreshes only the settings on a setting's change (ADR 0034)", () => {
		expect(
			invalidationsFor({
				type: "change",
				cursor: "r.2",
				at: "2026-12-09T12:00:00Z",
				kind: "settings.changed",
				origin: "shipfr",
				project: null,
				issue: null,
				revision: null,
				fields: null,
				name: "limits.document_bytes",
				previous: 1048576,
				value: 2097152,
			}),
		).toStrictEqual([["settings"]]);
	});

	it("refreshes the project's issues on a claim change, so the list shows who holds each (SHIP-260)", () => {
		for (const kind of ["issue.claimed", "issue.claim_released", "issue.claim_revoked"]) {
			expect(invalidationsFor(change(kind))).toStrictEqual([
				["project", "p-1"],
				// The status bar's count across projects (ADR 0031): one runtime read, no issue file.
				["live-claims"],
				["search"],
				["index"],
				["activity"],
			]);
		}
	});

	it("leaves the activity pages alone for a renewal and execution progress, which the log doesn't keep (SHIP-314.3)", () => {
		for (const kind of ["issue.claim_renewed", "execution.updated"]) {
			expect(invalidationsFor(change(kind))).toStrictEqual([
				["project", "p-1"],
				["live-claims"],
				["search"],
				["index"],
			]);
		}
	});

	it("reads the live claims across projects again only for a claim, execution or project change (ADR 0031)", () => {
		const keys = (kind: string) => {
			const stale = invalidationsFor(change(kind));
			return stale === "all" ? stale : stale.map((key) => key.join(" "));
		};
		for (const kind of [
			"issue.claimed",
			"execution.ended",
			"project.claims_reset",
			"project.unregistered",
		]) {
			expect(keys(kind)).toContain("live-claims");
		}
		for (const kind of ["issue.edited", "issue.created", "comment.added", "document.changed"]) {
			expect(keys(kind)).not.toContain("live-claims");
		}
	});

	it("refreshes everything after a resync, and nothing for ready or stopped", () => {
		expect(invalidationsFor({ type: "resync", cursor: "r.0", reason: "other_run" })).toBe("all");
		expect(invalidationsFor({ type: "ready", cursor: "r.0" })).toStrictEqual([]);
		expect(invalidationsFor({ type: "stopped", cursor: "r.0", reason: "asked" })).toStrictEqual([]);
	});
});

describe("liveClaim", () => {
	const claim = {
		actor: "ship-cl",
		via: "cli",
		agent: null,
		session: null,
		generation: 1,
		epoch: 1,
		claimed_at: "2026-12-02T10:00:00.000Z",
		renewed_at: "2026-12-02T10:00:00.000Z",
		expires_at: "2026-12-02T11:00:00.000Z",
	};

	it("gives a row's claim while its lease runs by this browser's clock, and none once it ends", () => {
		const row = issue(1, "todo", { claim });
		expect(liveClaim(row, Date.parse("2026-12-02T10:59:59.000Z"))).toBe(claim);
		expect(liveClaim(row, Date.parse("2026-12-02T11:00:00.000Z"))).toBeNull();
		expect(liveClaim(issue(2, "todo"), Date.parse("2026-12-02T10:00:00.000Z"))).toBeNull();
	});
});

describe("heldIssues and agentsLabel", () => {
	const claim = (actor: string, expires: string) => ({
		actor,
		via: "cli",
		agent: null,
		session: null,
		generation: 1,
		epoch: 1,
		claimed_at: "2026-12-02T10:00:00.000Z",
		renewed_at: "2026-12-02T10:00:00.000Z",
		expires_at: expires,
	});
	const at = Date.parse("2026-12-02T10:30:00.000Z");

	it("lists the live claims by holder, then by the lease's end, and counts each holder once", () => {
		const rows = [
			issue(1, "todo", { claim: claim("zoe", "2026-12-02T11:00:00.000Z") }),
			issue(2, "todo"),
			issue(3, "todo", { claim: claim("ann", "2026-12-02T12:00:00.000Z") }),
			issue(4, "todo", { claim: claim("ann", "2026-12-02T11:00:00.000Z") }),
			issue(5, "todo", { claim: claim("old", "2026-12-02T10:00:00.000Z") }),
		];
		const held = heldIssues(rows, at);
		expect(held.map(({ issue, claim }) => `${claim.actor} ${issue.id}`)).toStrictEqual([
			"ann ATL-4",
			"ann ATL-3",
			"zoe ATL-1",
		]);
		expect(agentsLabel(held)).toBe("2 agents active");
		expect(agentsLabel(held.slice(0, 2))).toBe("1 agent active");
		expect(agentsLabel([])).toBe("No agents active");
	});
});

describe("activeHolders (ADR 0031)", () => {
	const claim = (actor: string, expires_at: string): ClaimView => ({
		actor,
		via: "cli",
		agent: null,
		session: null,
		generation: 1,
		epoch: 1,
		claimed_at: "2026-12-07T10:00:00.000Z",
		renewed_at: "2026-12-07T10:00:00.000Z",
		expires_at,
	});
	const project = (key: string) => ({
		uid: `uid-${key}`,
		key,
		name: key,
		path: `/dev/${key}`,
		state: "ok" as const,
	});
	const list: LiveClaimList = {
		projects: [
			{
				project: project("ATL"),
				claims: [
					{ issue_uid: "a1", claim: claim("claude-1", "2026-12-07T12:00:00.000Z") },
					{ issue_uid: "a2", claim: claim("codex-1", "2026-12-07T11:00:00.000Z") },
				],
			},
			{
				project: project("WEB"),
				claims: [{ issue_uid: "w1", claim: claim("claude-1", "2026-12-07T12:00:00.000Z") }],
			},
		],
		holders: ["claude-1", "codex-1"],
		total: 3,
	};

	it("counts each holder once across the projects, and drops a lease that ended by this browser's clock", () => {
		expect(activeHolders(list, Date.parse("2026-12-07T10:30:00.000Z"))).toBe(2);
		expect(activeHolders(list, Date.parse("2026-12-07T11:30:00.000Z"))).toBe(1);
		expect(activeHolders(list, Date.parse("2026-12-07T12:00:00.000Z"))).toBe(0);
		expect(activeHolders({ projects: [], holders: [], total: 0 }, 0)).toBe(0);
	});

	it("says it in words", () => {
		expect(activeLabel(0)).toBe("No agents active");
		expect(activeLabel(1)).toBe("1 agent active");
		expect(activeLabel(3)).toBe("3 agents active");
	});
});

describe("holderVia", () => {
	it("names the agent profile after how the holder reaches ShipFR, as the CLI does", () => {
		expect(holderVia({ via: "cli", agent: null })).toBe("cli");
		expect(holderVia({ via: "mcp claude-code", agent: "ship-cl" })).toBe(
			"mcp claude-code, agent ship-cl",
		);
	});
});

describe("panelLayout", () => {
	it("opens beside the list at 44 % of the main view", () => {
		expect(panelLayout(1200, null)).toStrictEqual({ mode: "beside", width: 528 });
	});

	it("keeps the list at least 480 px and the panel at least 360 px", () => {
		expect(panelLayout(1200, 1000)).toStrictEqual({ mode: "beside", width: 720 });
		expect(panelLayout(1200, 100)).toStrictEqual({ mode: "beside", width: 360 });
		expect(panelLayout(840, null)).toStrictEqual({ mode: "beside", width: 360 });
	});

	it("covers the whole list when both don't fit, whatever width was asked (SHIP-299.6)", () => {
		expect(panelLayout(839, 400)).toStrictEqual({ mode: "sheet", width: 839 });
		expect(panelLayout(584, null)).toStrictEqual({ mode: "sheet", width: 584 });
		expect(panelLayout(400, null)).toStrictEqual({ mode: "sheet", width: 400 });
	});
});

describe("the current cycle (ADR 0031's cycle=current, as core's cycleWhen)", () => {
	const cycle = (id: string, current: boolean) => ({ id, current });
	const held = issue(1, "ready", { cycle_uid: "c3" });
	const filter = { ...NO_FILTER, cycles: [CURRENT_CYCLE] };

	it("names the one cycle holding today, and the filter keeps its issues", () => {
		const current = currentCycle([cycle("cycle-1", false), cycle("cycle-3", true)]);
		expect(current).toStrictEqual({ id: "cycle-3", overlap: [] });
		expect(currentCycleProblem(current)).toBeNull();
		expect(currentCycleText(current)).toBe("Current cycle");
		const named = [{ id: "cycle-3", uid: "c3", names: [CURRENT_CYCLE] }];
		expect(filterIssues([held], filter, [], 0, [], named)).toStrictEqual([held]);
	});

	it("names none when none holds today, or two overlap, and the filter keeps nothing, as `issue list` fails", () => {
		const none = currentCycle([cycle("cycle-1", false)]);
		expect(currentCycleProblem(none)).toBe("No cycle is current: none holds today.");
		expect(currentCycleText(none)).toBe("Current cycle (none today)");
		const overlap = currentCycle([cycle("cycle-3", true), cycle("cycle-4", true)]);
		expect(overlap).toStrictEqual({ id: null, overlap: ["cycle-3", "cycle-4"] });
		expect(currentCycleProblem(overlap)).toBe(
			"No cycle is current: cycle-3 and cycle-4 both hold today, as their dates overlap.",
		);
		expect(currentCycleText(overlap)).toBe("Current cycle (cycle-3 and cycle-4 overlap)");
		// An issue whose cycle can't be read is kept by a cycle filter, but not when `current` names no cycle.
		const unreadable = issue(2, "ready", {
			diagnostics: [
				{ code: "schema.invalid", severity: "error", message: "", key: "cycle_uid" },
			] as unknown as IssueListItem["diagnostics"],
		});
		const unnamed = [{ id: "cycle-3", uid: "c3" }];
		expect(filterIssues([unreadable], filter, [], 0, [], unnamed)).toStrictEqual([]);
		expect(
			filterIssues([held, unreadable], { ...NO_FILTER, cycles: ["cycle-3"] }, [], 0, [], unnamed),
		).toStrictEqual([held, unreadable]);
	});
});

describe("the next cycle, and a saved view's lenient cycle filter (ADR 0031, as core's cycleWhen)", () => {
	const at = (id: string, upcoming: boolean, starts: string | null) => ({ id, upcoming, starts });
	const inThree = issue(1, "ready", { cycle_uid: "c3" });
	const inFour = issue(2, "ready", { cycle_uid: "c4" });

	it("names the first cycle starting after today, and none when none is upcoming", () => {
		expect(
			nextCycle([
				at("cycle-1", false, "2026-01-01"),
				at("cycle-5", true, "2026-12-21"),
				at("cycle-4", true, "2026-12-07"),
			]),
		).toBe("cycle-4");
		expect(nextCycle([at("cycle-1", false, "2026-01-01")])).toBeNull();
		// A next cycle whose ID can't be read names no cycle: a filter by it keeps nothing, as core refuses the file.
		expect(nextCycle([at("", true, "2026-12-07"), at("cycle-5", true, "2026-12-21")])).toBe("");
	});

	it("keeps nothing for `next` naming no cycle in the URL, but only drops that value in a saved view", () => {
		const named = [{ id: "cycle-4", uid: "c4" }];
		const filter = { ...NO_FILTER, cycles: [NEXT_CYCLE, "cycle-4"] };
		// The URL's `cycle=next,cycle-4` with no next cycle: as `issue list --cycle next --cycle cycle-4` fails.
		expect(filterIssues([inThree, inFour], filter, [], 0, [], named)).toStrictEqual([]);
		// A saved view with the same query runs leniently, as `issue list --view`: cycle-4 still applies.
		expect(filterIssues([inThree, inFour], filter, [], 0, [], named, [], true)).toStrictEqual([
			inFour,
		]);
		const current = { ...NO_FILTER, cycles: [CURRENT_CYCLE, "cycle-4"] };
		expect(filterIssues([inThree, inFour], current, [], 0, [], named, [], true)).toStrictEqual([
			inFour,
		]);
		// Named, `next` keeps its cycle's issues either way.
		const nextNamed = [{ id: "cycle-4", uid: "c4", names: [NEXT_CYCLE] }];
		const onlyNext = { ...NO_FILTER, cycles: [NEXT_CYCLE] };
		expect(filterIssues([inThree, inFour], onlyNext, [], 0, [], nextNamed)).toStrictEqual([inFour]);
	});
});
