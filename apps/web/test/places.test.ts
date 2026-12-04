import { describe, expect, it } from "vitest";
import { back, leave, MAX_PLACES, type Place } from "../src/places.ts";

const place = (pathname: string, ref: string | null = null, search = ""): Place => ({
	pathname,
	href: `${pathname}${search}`,
	issue: ref === null ? null : { projectUid: "uid-ATL", ref },
});

describe("the places B goes back to (SHIP-299.2)", () => {
	it("keeps the place left on a change of path, never on a change of search alone", () => {
		const one = leave([], place("/projects/ATL", "ATL-42", "?status=ready"), "/projects/ATL/docs");
		expect(one).toStrictEqual([place("/projects/ATL", "ATL-42", "?status=ready")]);
		expect(leave(one, place("/projects/ATL/docs"), "/projects/ATL/docs")).toBe(one);
	});

	it("replaces the last place when it is the same path, and keeps at most MAX_PLACES", () => {
		const twice = leave([place("/a", "ATL-1")], place("/a", "ATL-2"), "/b");
		expect(twice).toStrictEqual([place("/a", "ATL-2")]);
		let many: readonly Place[] = [];
		for (let i = 0; i < MAX_PLACES + 10; i++) many = leave(many, place(`/p${i}`), `/p${i + 1}`);
		expect(many).toHaveLength(MAX_PLACES);
		expect(many.at(-1)?.pathname).toBe(`/p${MAX_PLACES + 9}`);
	});

	it("goes back to the last place that isn't here, and has none to go to when empty", () => {
		const places = [place("/a", "ATL-1"), place("/b"), place("/c")];
		expect(back(places, "/d")).toStrictEqual({ to: place("/c"), rest: places.slice(0, 2) });
		expect(back(places, "/c")).toStrictEqual({ to: place("/b"), rest: places.slice(0, 1) });
		expect(back([], "/a")).toBeNull();
		expect(back([place("/a")], "/a")).toBeNull();
	});
});
