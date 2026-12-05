import { describe, expect, it } from "vitest";
import {
	railTooltip,
	SIDEBAR_COOKIE,
	sidebarCollapsedFromCookie,
	sidebarCookie,
} from "../src/sidebar-state.ts";

describe("the sidebar's collapse (SHIP-299.6)", () => {
	it("is collapsed only when the cookie says exactly collapsed", () => {
		expect(sidebarCollapsedFromCookie("")).toBe(false);
		expect(sidebarCollapsedFromCookie(`${SIDEBAR_COOKIE}=collapsed`)).toBe(true);
		expect(sidebarCollapsedFromCookie(`a=1; ${SIDEBAR_COOKIE}=collapsed; shipfr_theme=dark`)).toBe(
			true,
		);
		expect(sidebarCollapsedFromCookie(`${SIDEBAR_COOKIE}=open`)).toBe(false);
		expect(sidebarCollapsedFromCookie(`${SIDEBAR_COOKIE}=Collapsed`)).toBe(false);
		expect(sidebarCollapsedFromCookie(`x${SIDEBAR_COOKIE}=collapsed`)).toBe(false);
	});

	it("keeps a collapse in the cookie, and the open sidebar, the default, by clearing it", () => {
		expect(sidebarCookie(true)).toBe(
			"shipfr_sidebar=collapsed; Path=/; Max-Age=34560000; SameSite=Strict",
		);
		expect(sidebarCookie(false)).toBe("shipfr_sidebar=; Path=/; Max-Age=0; SameSite=Strict");
		for (const collapsed of [true, false]) {
			expect(sidebarCollapsedFromCookie(sidebarCookie(collapsed).split(";")[0] ?? "")).toBe(
				collapsed,
			);
		}
	});

	it("shows the rail's tooltips always when collapsed, and only in a narrow window when open", () => {
		expect(railTooltip(true)).toBeUndefined();
		expect(railTooltip(false)).toBe("md:hidden");
	});
});
