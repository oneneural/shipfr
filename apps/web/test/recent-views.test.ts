import { describe, expect, it } from "vitest";
import {
	decodeRecentViews,
	encodeRecentViews,
	forgetView,
	isProjectAddress,
	listOfView,
	MAX_RECENT_BYTES,
	MAX_RECENT_VIEWS,
	projectTag,
	RECENT_VIEWS_COOKIE,
	type RecentView,
	recentView,
	recentViewsCookie,
	recentViewsFromCookie,
	recoveredTarget,
	recoverView,
	rememberView,
} from "../src/recent-views.ts";

const ATLAS = { key: "ATL", uid: "01a24fc9-33b1-7c1f-a483-c3e84f1851d1" } as const;
const WEB = { key: null, uid: "01a24fc9-33b1-7c1f-b000-00000000beef" } as const;

function place(overrides: Partial<RecentView> = {}): RecentView {
	return {
		project: projectTag(ATLAS.uid),
		list: "",
		search: "",
		open: null,
		selected: null,
		scroll: 0,
		...overrides,
	};
}

/** The `name=value` part of a cookie, as `document.cookie` lists it. */
function pair(cookie: string): string {
	return cookie.split(";")[0] ?? "";
}

/** A UID like a project's, the `n`th of a run. */
function uid(n: number): string {
	return `01a24fc9-33b1-7c1f-a483-${n.toString(16).padStart(12, "0")}`;
}

describe("the recent views cookie (SHIP-337.12)", () => {
	it("keeps a project by the last 16 letters and digits of its UID", () => {
		expect(projectTag(ATLAS.uid)).toBe("a483c3e84f1851d1");
		expect(projectTag("ABC-def")).toBe("abcdef");
	});

	it("reads back every field it writes, the selected row left out when it is the open one", () => {
		const views = [
			place({
				list: "views/view-2",
				search: "state=todo,in_progress&label=web ui&sort=priority",
				open: "ATL-12",
				selected: "ATL-12",
				scroll: 840,
			}),
			place({ project: projectTag(WEB.uid), list: "backlog", selected: "WEB-3", scroll: 12.6 }),
			place({ list: "blocked" }),
		];
		const value = encodeRecentViews(views);
		expect(value.startsWith("1|")).toBe(true);
		expect(value).toContain(":ATL-12::840:");
		expect(decodeRecentViews(value)).toEqual([views[0], { ...views[1], scroll: 13 }, views[2]]);
	});

	it("writes only characters a cookie value may hold", () => {
		const value = encodeRecentViews([
			place({ search: 'q="a; b",c\\d&label=ü', open: "a b", selected: "x|y:z" }),
		]);
		expect(value).toMatch(/^[\x21\x23-\x2B\x2D-\x3A\x3C-\x5B\x5D-\x7E]+$/);
		expect(decodeRecentViews(value)[0]).toMatchObject({
			search: 'q="a; b",c\\d&label=ü',
			open: "a b",
			selected: "x|y:z",
		});
	});

	it("is scoped like the other preference cookies, so every port on the host shares it", () => {
		const cookie = recentViewsCookie([place()]);
		expect(cookie).toMatch(
			new RegExp(`^${RECENT_VIEWS_COOKIE}=1\\|[^;]+; Path=/; Max-Age=34560000; SameSite=Strict$`),
		);
		expect(cookie).not.toMatch(/Domain|Port/i);
		expect(recentViewsCookie([])).toBe(
			`${RECENT_VIEWS_COOKIE}=; Path=/; Max-Age=0; SameSite=Strict`,
		);
		expect(recentViewsFromCookie(`a=1; ${pair(cookie)}; shipfr_theme=dark`)).toEqual([place()]);
	});

	it("ignores a value it didn't write, of another version, or with a broken state", () => {
		expect(decodeRecentViews(undefined)).toEqual([]);
		expect(decodeRecentViews("")).toEqual([]);
		expect(decodeRecentViews("garbage")).toEqual([]);
		expect(decodeRecentViews("2|a483c3e84f1851d1:::::")).toEqual([]);
		expect(
			decodeRecentViews(
				"1|a483c3e84f1851d1:q::::|bad|NOT-A-TAG:::::|a483c3e84f1851d1:%E0::::|a483c3e84f1851d1:b:::-4:|a483c3e84f1851d1:x:::1e3:",
			),
		).toEqual([
			place({ list: "backlog" }),
			// A scroll that isn't a whole number of pixels is none.
			place({ list: "blocked", scroll: 0 }),
		]);
		// The same list twice: the newest, first, is the one.
		expect(
			decodeRecentViews("1|a483c3e84f1851d1:::::state=todo|a483c3e84f1851d1:::::state=done"),
		).toEqual([place({ search: "state=todo" })]);
	});

	it("keeps each project's list once, newest first, and at most 20", () => {
		let views: RecentView[] = [];
		views = rememberView(views, place({ search: "state=todo" }));
		views = rememberView(views, place({ list: "backlog" }));
		views = rememberView(views, place({ search: "state=done", scroll: 40 }));
		expect(views).toEqual([
			place({ search: "state=done", scroll: 40 }),
			place({ list: "backlog" }),
		]);
		// A saved view's ref is the same list in any case.
		views = rememberView(views, place({ list: "views/view-2" }));
		views = rememberView(views, place({ list: "views/VIEW-2", scroll: 9 }));
		expect(views.filter((view) => view.list.startsWith("views/"))).toEqual([
			place({ list: "views/VIEW-2", scroll: 9 }),
		]);
		for (let n = 0; n < 30; n++) {
			views = rememberView(views, place({ project: projectTag(uid(n)) }));
		}
		expect(views).toHaveLength(MAX_RECENT_VIEWS);
		expect(views[0]?.project).toBe(projectTag(uid(29)));
		expect(views.at(-1)?.project).toBe(projectTag(uid(10)));
	});

	it("stays within 3 KB with 20 projects, the oldest going first", () => {
		// Twenty projects, each left filtered and sorted with an issue open, a row selected and scrolled.
		const typical = Array.from({ length: 20 }, (_, n) =>
			place({
				project: projectTag(uid(n)),
				list: n % 3 === 0 ? "backlog" : n % 3 === 1 ? "views/view-12" : "",
				search: "state=todo,in_progress&label=web,api&priority=urgent,high&sort=updated",
				open: `PRJ${n}-128`,
				selected: `PRJ${n}-131`,
				scroll: 12480,
			}),
		);
		const cookie = pair(recentViewsCookie(typical));
		expect(cookie.length).toBeLessThanOrEqual(MAX_RECENT_BYTES);
		expect(recentViewsFromCookie(cookie)).toEqual(typical);

		// Long filters: as many of the newest as fit, in order, and never past 3 KB.
		const long = typical.map((view, n) => ({
			...view,
			search: `label=${"x".repeat(200 + n)}&assignee=dana,lee&milestone=m-2`,
		}));
		const kept = recentViewsFromCookie(pair(recentViewsCookie(long)));
		expect(pair(recentViewsCookie(long)).length).toBeLessThanOrEqual(MAX_RECENT_BYTES);
		expect(kept.length).toBeGreaterThan(5);
		expect(kept.length).toBeLessThan(20);
		expect(kept).toEqual(long.slice(0, kept.length));
	});

	it("leaves out a state too big to fit alone and keeps the rest", () => {
		const huge = place({ search: `label=${"y".repeat(MAX_RECENT_BYTES)}` });
		const small = place({ list: "backlog", scroll: 5 });
		expect(decodeRecentViews(encodeRecentViews([huge, small]))).toEqual([small]);
		expect(recentViewsCookie([huge])).toBe(
			`${RECENT_VIEWS_COOKIE}=; Path=/; Max-Age=0; SameSite=Strict`,
		);
	});

	it("forgets one list of one project", () => {
		const views = [
			place({ list: "views/view-2" }),
			place({ list: "backlog" }),
			place({ project: projectTag(WEB.uid), list: "views/view-2" }),
		];
		expect(forgetView(views, ATLAS.uid, "views/VIEW-2")).toEqual(views.slice(1));
	});
});

describe("where a recovered navigation goes (SHIP-337.12)", () => {
	const views = [
		place({ project: projectTag(WEB.uid), list: "blocked", selected: "WEB-2", scroll: 80 }),
		place({
			list: "views/view-2",
			search: "label=web&sort=priority",
			open: "ATL-12",
			selected: "ATL-12",
			scroll: 300,
		}),
		place({ search: "state=todo", selected: "ATL-4", scroll: 120 }),
	];

	it("takes a project back to its newest list as it was, the open issue too", () => {
		expect(recoveredTarget(views, ATLAS)).toEqual({
			href: "/projects/ATL/views/view-2/issues/ATL-12?label=web&sort=priority",
			state: { recovered: "ATL/views/view-2" },
		});
		// A project without a key goes by its UID, as its links do.
		expect(recoveredTarget(views, WEB)).toEqual({
			href: `/projects/${WEB.uid}/blocked`,
			state: { recovered: `${WEB.uid}/blocked` },
		});
		expect(recentView(views, WEB.uid)?.scroll).toBe(80);
	});

	it("takes a list back to its filters, without reopening its issue", () => {
		expect(recoveredTarget(views, ATLAS, "")).toEqual({
			href: "/projects/ATL?state=todo",
			state: { recovered: "ATL" },
		});
		expect(recoveredTarget(views, ATLAS, "views/view-2")?.href).toBe(
			"/projects/ATL/views/view-2?label=web&sort=priority",
		);
	});

	it("recovers nothing for a project or list it has no state for", () => {
		expect(recoveredTarget(views, { key: "NEW", uid: uid(99) })).toBeNull();
		expect(recoveredTarget(views, ATLAS, "backlog")).toBeNull();
		expect(recoveredTarget([], ATLAS)).toBeNull();
	});

	it("encodes the path's parts", () => {
		const odd = [place({ list: "views/a b", open: "ATL 1" })];
		expect(recoveredTarget(odd, { key: "A/T", uid: ATLAS.uid })?.href).toBe(
			"/projects/A%2FT/views/a%20b/issues/ATL%201",
		);
	});

	it("recovers Issues, Backlog and Blocked, and no other view", () => {
		expect(listOfView("issues")).toBe("");
		expect(listOfView("backlog")).toBe("backlog");
		expect(listOfView("blocked")).toBe("blocked");
		expect(listOfView("docs")).toBeNull();
		expect(recoverView(ATLAS, "blocked")).toEqual({ project: ATLAS, list: "blocked" });
		expect(recoverView(ATLAS, "milestones")).toBeUndefined();
	});

	it("takes only a project's plain address, as `shipfr open` opens it, for going to the project", () => {
		expect(isProjectAddress("/projects/ATL", "")).toBe(true);
		expect(isProjectAddress("/projects/ATL/", "?")).toBe(true);
		expect(isProjectAddress("/projects/ATL", "?state=todo")).toBe(false);
		expect(isProjectAddress("/projects/ATL/issues/ATL-1", "")).toBe(false);
		expect(isProjectAddress("/projects/ATL/backlog", "")).toBe(false);
		expect(isProjectAddress("/projects/ATL/views/view-1", "")).toBe(false);
		expect(isProjectAddress("/", "")).toBe(false);
	});
});
