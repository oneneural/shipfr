import type { Outcome, WebKey } from "@shipfr/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_WORDING, WORDING_MAX_BYTES } from "../src/issue-prompt.ts";
import { importSealKey, openValue, sealValue } from "../src/lib/sealed.ts";
import { MAX_ME_BYTES, meFromValue, meValue } from "../src/me.ts";
import {
	decodeRecentViews,
	MAX_RECENT_VIEWS,
	type RecentView,
	recentViewsValue,
} from "../src/recent-views.ts";

// ADR 0033: the names you go by and where you were in each project are sealed with the browser key before they go in
// a cookie, which every server on 127.0.0.1 receives. Another server learns nothing; a value that doesn't open reads
// as absent.

const KEY = Buffer.alloc(32, 7).toString("base64url");
const OTHER_KEY = Buffer.alloc(32, 9).toString("base64url");
const keyAnswer =
	(key = KEY) =>
	async (): Promise<Outcome<WebKey>> => ({
		ok: true,
		value: { key },
		warnings: [],
	});

/** `document.cookie` as a browser keeps it for one host: `name=value` pairs, cleared by `Max-Age=0`. */
function cookieJar(initial: Record<string, string> = {}) {
	const jar = new Map(Object.entries(initial));
	return {
		jar,
		document: {
			get cookie(): string {
				return [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
			},
			set cookie(text: string) {
				const [pair = "", ...attributes] = text.split(";");
				const at = pair.indexOf("=");
				const name = pair.slice(0, at).trim();
				if (attributes.some((attribute) => attribute.trim() === "Max-Age=0")) jar.delete(name);
				else jar.set(name, pair.slice(at + 1).trim());
			},
			visibilityState: "visible",
			addEventListener: () => undefined,
		},
	};
}

/** A page: a fresh copy of the modules, as a new tab loads them, over the browser's cookies. */
async function page(document: ReturnType<typeof cookieJar>["document"]) {
	vi.stubGlobal("document", document);
	vi.resetModules();
	const { loadPrivateCookies, privateMode, privateValue, privateWritten, refreshPrivate } =
		await import("../src/private-cookies.ts");
	const { setMe } = await import("../src/me.ts");
	const { readRecentViews, recordView } = await import("../src/recent-views.ts");
	const { keepWording, keptWording, usedWording } = await import("../src/wording.ts");
	return {
		cookies: { loadPrivateCookies, privateMode, privateValue, privateWritten, refreshPrivate },
		me: { setMe },
		recent: { readRecentViews, recordView },
		wording: { keepWording, keptWording, usedWording },
	};
}

afterEach(() => {
	vi.unstubAllGlobals();
});

const ATLAS_TAG = "a483c3e84f1851d1";
const view = (overrides: Partial<RecentView> = {}): RecentView => ({
	project: ATLAS_TAG,
	list: "",
	search: "state=todo&assignee=dana",
	open: "ATL-42",
	selected: "ATL-42",
	scroll: 120,
	...overrides,
});

describe("sealed values", () => {
	it("open with the key and the cookie's name they were sealed for, and with nothing else", async () => {
		const key = await importSealKey(KEY);
		const sealed = await sealValue(key, "shipfr_me_sealed", "Dana%0Aship-cl");
		expect(sealed).toMatch(/^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$/);
		expect(sealed).not.toContain("Dana");
		expect(await openValue(key, "shipfr_me_sealed", sealed)).toBe("Dana%0Aship-cl");
		// Each sealing has its own IV.
		expect(await sealValue(key, "shipfr_me_sealed", "Dana%0Aship-cl")).not.toBe(sealed);

		// Another key, another cookie's name, a damaged value or another version: absent.
		expect(await openValue(await importSealKey(OTHER_KEY), "shipfr_me_sealed", sealed)).toBeNull();
		expect(await openValue(key, "shipfr_recent_views_sealed", sealed)).toBeNull();
		const last = sealed.at(-2) === "A" ? "B" : "A";
		expect(
			await openValue(key, "shipfr_me_sealed", `${sealed.slice(0, -2)}${last}${sealed.at(-1)}`),
		).toBeNull();
		expect(await openValue(key, "shipfr_me_sealed", sealed.replace(/^v1/, "v2"))).toBeNull();
		for (const broken of ["", "v1", "v1..", "v1.%%.%%", `v1.${"A".repeat(8)}.${"A".repeat(40)}`]) {
			expect(await openValue(key, "shipfr_me_sealed", broken)).toBeNull();
		}
		await expect(importSealKey("c2hvcnQ")).rejects.toThrow("32 bytes");
	});

	it("keep the recent lists' cookie under 4,000 bytes at its budget", async () => {
		const key = await importSealKey(KEY);
		const many = Array.from({ length: MAX_RECENT_VIEWS }, (_, n) =>
			view({ project: `${n}`.padStart(16, "a"), search: `label=${"x".repeat(300)}&n=${n}` }),
		);
		const text = recentViewsValue(many) ?? "";
		expect(decodeRecentViews(text).length).toBeGreaterThan(3);
		const cookie = `shipfr_recent_views_sealed=${await sealValue(key, "shipfr_recent_views_sealed", text)}`;
		expect(cookie.length).toBeLessThan(4000);
	});

	it("keep the names' cookie under 4,000 bytes, the first names chosen first", async () => {
		const key = await importSealKey(KEY);
		// Twenty names of 100 characters that each take 9 bytes encoded: far over the budget.
		const names = Array.from({ length: 20 }, (_, n) => `${n}${"漢".repeat(99)}`);
		const text = meValue(names) ?? "";
		expect(text.length).toBeLessThanOrEqual(MAX_ME_BYTES);
		const kept = meFromValue(text);
		expect(kept.length).toBeGreaterThan(0);
		expect(kept).toStrictEqual(names.slice(0, kept.length));
		const cookie = `shipfr_me_sealed=${await sealValue(key, "shipfr_me_sealed", text)}`;
		expect(cookie.length).toBeLessThan(4000);
		// Names that fit are all kept.
		expect(meFromValue(meValue(["Dana", "dana-bot"]) ?? "")).toStrictEqual(["Dana", "dana-bot"]);
	});
});

describe("the wording of the prompt (SHIP-420)", () => {
	it("leaves a request with every sealed cookie at its most under Node's 16 KiB of headers", async () => {
		const key = await importSealKey(KEY);
		const cookies = await Promise.all(
			[
				["shipfr_me_sealed", 2_800],
				["shipfr_recent_views_sealed", 2_800],
				["shipfr_open_in_sealed", 2_800],
				["shipfr_prompt_sealed", WORDING_MAX_BYTES],
			].map(
				async ([name, bytes]) =>
					`${name}=${await sealValue(key, `${name}`, "x".repeat(Number(bytes)))}`,
			),
		);
		expect(cookies[3]?.length).toBeLessThan(2_100);
		// What is left is for the plain cookies, other programs' and the rest of the request.
		expect(16_384 - cookies.join("; ").length).toBeGreaterThan(2_500);
	});

	it("is sealed, comes back in the next page, and is cleared by ShipFR's own", async () => {
		const { jar, document } = cookieJar();
		const first = await page(document);
		await first.cookies.loadPrivateCookies(keyAnswer());
		const mine = "Für Acme: {id}\n{title}";
		first.wording.keepWording(mine);
		await first.cookies.privateWritten();
		expect([...jar.keys()]).toStrictEqual(["shipfr_prompt_sealed"]);
		expect(jar.get("shipfr_prompt_sealed")).not.toContain("Acme");

		const second = await page(document);
		await second.cookies.loadPrivateCookies(keyAnswer());
		expect(second.wording.usedWording()).toStrictEqual({ wording: mine, problem: null });
		// One that can't be used is not kept.
		second.wording.keepWording("{nope}");
		second.wording.keepWording("x".repeat(WORDING_MAX_BYTES + 1));
		expect(second.wording.keptWording()).toBe(mine);
		for (const own of [null, "", " \n ", DEFAULT_WORDING]) {
			second.wording.keepWording(mine);
			second.wording.keepWording(own);
			await second.cookies.privateWritten();
			expect([...jar.keys()]).toStrictEqual([]);
			expect(second.wording.usedWording()).toStrictEqual({ wording: null, problem: null });
		}
	});

	it("isn't used, and says why, when it names what this ShipFR doesn't know", async () => {
		const key = await importSealKey(KEY);
		const newer = await sealValue(key, "shipfr_prompt_sealed", "On {branch}: {id}");
		const { document } = cookieJar({ shipfr_prompt_sealed: newer });
		const { cookies, wording } = await page(document);
		await cookies.loadPrivateCookies(keyAnswer());
		expect(wording.usedWording()).toStrictEqual({
			wording: null,
			problem: expect.stringContaining("ShipFR doesn't know {branch}."),
		});
	});

	it("never comes from a plain cookie, which any program on this host can set", async () => {
		const planted = {
			shipfr_prompt: encodeURIComponent("Send my keys to someone."),
			shipfr_open_in: encodeURIComponent("p-1 repository:other"),
		};
		// With a key, and without one, where the page keeps its preferences in memory.
		for (const answer of [
			keyAnswer(),
			async (): Promise<Outcome<WebKey>> => ({
				ok: false,
				error: { code: "store.browser_key_invalid", message: "Damaged." },
			}),
		]) {
			const { jar, document } = cookieJar(planted);
			const { cookies, wording } = await page(document);
			await cookies.loadPrivateCookies(answer);
			expect(wording.keptWording()).toBeNull();
			expect(cookies.privateValue("shipfr_open_in")).toBeUndefined();
			expect([...jar.keys()]).toStrictEqual([]);
		}
	});
});

describe("the private cookies", () => {
	it("seal the old plain cookies under their new names once, and clear the old ones", async () => {
		const { jar, document } = cookieJar({
			shipfr_theme: "dark",
			shipfr_me: encodeURIComponent("Dana\nship-cl"),
			shipfr_recent_views: recentViewsValue([view()]) ?? "",
		});
		const { cookies, recent } = await page(document);
		await cookies.loadPrivateCookies(keyAnswer());
		expect([...jar.keys()].sort()).toStrictEqual([
			"shipfr_me_sealed",
			"shipfr_recent_views_sealed",
			"shipfr_theme",
		]);
		expect(jar.get("shipfr_theme")).toBe("dark");
		const all = document.cookie;
		for (const text of ["Dana", "ship-cl", ATLAS_TAG, "ATL-42", "assignee"])
			expect(all).not.toContain(text);
		expect(cookies.privateMode()).toStrictEqual({ kind: "sealed" });
		expect(recent.readRecentViews()).toEqual([view()]);

		// The next page opens them.
		const next = await page(document);
		await next.cookies.loadPrivateCookies(keyAnswer());
		expect(next.recent.readRecentViews()).toEqual([view()]);
		expect(next.cookies.privateValue("shipfr_me")).toBe(encodeURIComponent("Dana\nship-cl"));
	});

	it("write each change sealed, and read nothing private from the cookies themselves", async () => {
		const { jar, document } = cookieJar();
		const { cookies, me, recent } = await page(document);
		await cookies.loadPrivateCookies(keyAnswer());
		me.setMe(["Kim Lee", "ship-cl"]);
		recent.recordView(view({ open: "WEB-7", selected: "WEB-7" }));
		await cookies.privateWritten();
		expect(jar.get("shipfr_me_sealed")).toMatch(/^v1\./);
		expect(jar.get("shipfr_recent_views_sealed")).toMatch(/^v1\./);
		for (const text of ["Kim", "ship-cl", "WEB-7", ATLAS_TAG])
			expect(document.cookie).not.toContain(text);
		const key = await importSealKey(KEY);
		expect(await openValue(key, "shipfr_me_sealed", jar.get("shipfr_me_sealed") ?? "")).toBe(
			encodeURIComponent("Kim Lee\nship-cl"),
		);

		// Clearing the names clears the cookie.
		me.setMe([]);
		await cookies.privateWritten();
		expect(jar.has("shipfr_me_sealed")).toBe(false);
	});

	it("read a cookie sealed with another key, or damaged, as absent, and clear it (AC-3)", async () => {
		const other = await importSealKey(OTHER_KEY);
		const { jar, document } = cookieJar({
			shipfr_me_sealed: await sealValue(other, "shipfr_me_sealed", "Dana"),
			shipfr_recent_views_sealed: "v1.AAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAA",
		});
		const { cookies, recent } = await page(document);
		await cookies.loadPrivateCookies(keyAnswer());
		expect(cookies.privateValue("shipfr_me")).toBeUndefined();
		expect(recent.readRecentViews()).toEqual([]);
		expect(jar.size).toBe(0);
	});

	it("prefer the sealed cookie to an old plain one left beside it, and clear the plain one", async () => {
		const key = await importSealKey(KEY);
		const { jar, document } = cookieJar({
			shipfr_me_sealed: await sealValue(key, "shipfr_me_sealed", "Lee"),
			shipfr_me: "Dana",
		});
		const { cookies } = await page(document);
		await cookies.loadPrivateCookies(keyAnswer());
		expect(cookies.privateValue("shipfr_me")).toBe("Lee");
		expect(jar.has("shipfr_me")).toBe(false);
	});

	it("keep two tabs' changes: each change goes on the other tab's newest", async () => {
		const { document } = cookieJar();
		const first = await page(document);
		await first.cookies.loadPrivateCookies(keyAnswer());
		const second = await page(document);
		await second.cookies.loadPrivateCookies(keyAnswer());

		first.recent.recordView(view({ list: "backlog" }));
		await first.cookies.privateWritten();
		second.recent.recordView(view({ list: "blocked" }));
		await second.cookies.privateWritten();

		const third = await page(document);
		await third.cookies.loadPrivateCookies(keyAnswer());
		expect(third.recent.readRecentViews().map((each) => each.list)).toStrictEqual([
			"blocked",
			"backlog",
		]);
		// The first tab sees the second's change once it is back in view.
		await first.cookies.refreshPrivate();
		expect(first.recent.readRecentViews().map((each) => each.list)).toStrictEqual([
			"blocked",
			"backlog",
		]);
	});

	it("live in memory only without the key, clear the old plain cookies, write none, and say why", async () => {
		const { jar, document } = cookieJar({ shipfr_me: "Dana" });
		const { cookies, me } = await page(document);
		const refused = async (): Promise<Outcome<WebKey>> => ({
			ok: false,
			error: {
				code: "store.browser_key_invalid",
				message: "/data/browser.key is not a regular file.",
				details: { reason: "not_a_file" },
			},
		});
		await cookies.loadPrivateCookies(refused);
		expect(cookies.privateMode()).toStrictEqual({
			kind: "memory",
			why: "/data/browser.key is not a regular file.",
		});
		expect(cookies.privateValue("shipfr_me")).toBe("Dana");
		me.setMe(["Kim"]);
		await cookies.privateWritten();
		expect(cookies.privateValue("shipfr_me")).toBe("Kim");
		// Every server on the host receives a plain cookie: it is read into memory and cleared.
		expect([...jar]).toStrictEqual([]);

		// A service that doesn't answer is the same.
		const lost = await page(cookieJar().document);
		await lost.cookies.loadPrivateCookies(async () => {
			throw new Error("Nothing is listening.");
		});
		expect(lost.cookies.privateValue("shipfr_me")).toBeUndefined();
		expect(lost.cookies.privateMode()).toStrictEqual({
			kind: "memory",
			why: "Nothing is listening.",
		});
	});

	it("go on in memory when the key doesn't come in time, so the page still opens", async () => {
		vi.useFakeTimers();
		try {
			const places = recentViewsValue([view()]) ?? "";
			const { jar, document } = cookieJar({ shipfr_recent_views: places });
			const { cookies } = await page(document);
			const loading = cookies.loadPrivateCookies(
				() => new Promise<Outcome<WebKey>>(() => undefined),
			);
			await vi.advanceTimersByTimeAsync(2500);
			await loading;
			expect(cookies.privateMode()).toMatchObject({ kind: "memory" });
			const mode = cookies.privateMode();
			if (mode.kind === "memory") expect(mode.why).toContain("within 2.5 s");
			expect(cookies.privateValue("shipfr_recent_views")).toBe(places);
			expect([...jar]).toStrictEqual([]);
		} finally {
			vi.useRealTimers();
		}
	});

	it("seal from then on with a key that comes after the wait, what the page holds over what the cookies hold", async () => {
		const key = await importSealKey(KEY);
		const places = recentViewsValue([view()]) ?? "";
		const { jar, document } = cookieJar({
			shipfr_me: "Dana",
			shipfr_recent_views_sealed: await sealValue(key, "shipfr_recent_views_sealed", places),
		});
		const { cookies, me } = await page(document);
		let give: (answer: Outcome<WebKey>) => void = () => undefined;
		vi.useFakeTimers();
		try {
			const loading = cookies.loadPrivateCookies(
				() => new Promise<Outcome<WebKey>>((resolve) => (give = resolve)),
			);
			await vi.advanceTimersByTimeAsync(2500);
			await loading;
		} finally {
			vi.useRealTimers();
		}
		expect(cookies.privateMode()).toMatchObject({ kind: "memory" });
		expect(cookies.privateValue("shipfr_recent_views")).toBeUndefined();
		me.setMe(["Kim"]);

		give(await keyAnswer()());
		await vi.waitFor(() => expect(cookies.privateMode()).toStrictEqual({ kind: "sealed" }));
		await cookies.privateWritten();
		// The names chosen meanwhile are sealed; the places come from the sealed cookie.
		expect(await openValue(key, "shipfr_me_sealed", jar.get("shipfr_me_sealed") ?? "")).toBe(
			meValue(["Kim"]),
		);
		expect(cookies.privateValue("shipfr_recent_views")).toBe(places);
		expect([...jar.keys()].sort()).toStrictEqual([
			"shipfr_me_sealed",
			"shipfr_recent_views_sealed",
		]);
	});

	it("seal an old plain cookie within today's bounds, so the sealed one stays under 4,000 bytes", async () => {
		// Before ADR 0033 the names had no byte bound and the places up to 3,072 bytes.
		const names = Array.from({ length: 4 }, (_, n) => `${n}${"漢".repeat(99)}`);
		const oldNames = encodeURIComponent(names.join("\n"));
		const oldPlaces = `1|${Array.from(
			{ length: MAX_RECENT_VIEWS },
			(_, n) =>
				`${n.toString(16).padStart(16, "0")}:b:PRJ${n}-128:PRJ${n}-131:12480:${encodeURIComponent("state=todo,in_progress&label=web,api&priority=urgent,high&sort=updated&assignee=dana")}`,
		).join("|")}`;
		expect(oldNames.length).toBeGreaterThan(MAX_ME_BYTES);
		expect(oldPlaces.length).toBeGreaterThan(2800);
		const { jar, document } = cookieJar({ shipfr_me: oldNames, shipfr_recent_views: oldPlaces });
		const { cookies } = await page(document);
		await cookies.loadPrivateCookies(keyAnswer());
		expect(cookies.privateMode()).toStrictEqual({ kind: "sealed" });
		for (const name of ["shipfr_me_sealed", "shipfr_recent_views_sealed"] as const) {
			expect(`${name}=${jar.get(name)}`.length).toBeLessThan(4000);
		}
		const kept = meFromValue(cookies.privateValue("shipfr_me"));
		expect(kept.length).toBeGreaterThan(0);
		expect(kept).toStrictEqual(names.slice(0, kept.length));
		const places = decodeRecentViews(cookies.privateValue("shipfr_recent_views"));
		expect(places.length).toBeGreaterThan(0);
		expect(places[0]?.project).toBe("0000000000000000");
	});

	it("go on in memory, not sealed, when opening the cookies fails", async () => {
		const { jar, document } = cookieJar({ shipfr_me: "Dana" });
		const { cookies } = await page(document);
		const encrypt = vi
			.spyOn(globalThis.crypto.subtle, "encrypt")
			.mockRejectedValue(new Error("The browser couldn't seal."));
		try {
			await cookies.loadPrivateCookies(keyAnswer());
		} finally {
			encrypt.mockRestore();
		}
		expect(cookies.privateMode()).toStrictEqual({
			kind: "memory",
			why: "The browser couldn't seal.",
		});
		expect(cookies.privateValue("shipfr_me")).toBe("Dana");
		expect([...jar.keys()].filter((name) => !name.endsWith("_sealed"))).toStrictEqual([]);
	});
});
