import { describe, expect, it } from "vitest";
import { SHORTCUTS, type ShortcutEntry, shortcutSteps, shortcutWords } from "../src/commands.ts";
import { CHORD_MS, isPress, type KeyPress, keyReader, pressMatches } from "../src/keys.ts";

const press = (key: string, over: Partial<KeyPress> = {}): KeyPress => ({
	key,
	metaKey: false,
	ctrlKey: false,
	altKey: false,
	shiftKey: false,
	...over,
});

const entry = (id: string): ShortcutEntry => {
	const found = SHORTCUTS.find((each) => each.id === id);
	if (found === undefined) throw new Error(`no ${id}`);
	return found;
};

const matched = (reading: ReturnType<ReturnType<typeof keyReader>["read"]>): string | null =>
	reading.kind === "match" ? reading.entry.id : reading.kind;

describe("the shortcut map (SHIP-299.2)", () => {
	it("names each entry once, and no two entries share a shortcut", () => {
		const ids = SHORTCUTS.map((each) => each.id);
		expect(new Set(ids).size).toBe(ids.length);
		const keys = SHORTCUTS.flatMap((each) => each.keys.map((shortcut) => JSON.stringify(shortcut)));
		expect(new Set(keys).size).toBe(keys.length);
	});

	it("takes ⌘ or Ctrl only in ⌘K and ⌘⇧P, which fire anywhere, and ⌘A, ⌘Z and ⌘⇧Z, which never do while typing; every other key is plain or Alt and an arrow", () => {
		const notTyping = ["select.all", "move.undo", "move.redo"];
		for (const each of SHORTCUTS) {
			for (const shortcut of each.keys) {
				const mod = shortcut.some((step) => step.includes("Mod"));
				expect(mod).toBe(each.anywhere === true || notTyping.includes(each.id));
				if (shortcut.some((step) => step.includes("Alt"))) {
					expect(shortcut[0]?.at(-1)).toMatch(/^Arrow/);
				}
			}
		}
	});

	it("writes arrows, Enter and Escape as glyphs, and in words", () => {
		expect(shortcutSteps([["Alt", "Shift", "ArrowUp"]], true)).toStrictEqual(["⌥⇧↑"]);
		expect(shortcutSteps([["Escape"]], false)).toStrictEqual(["Esc"]);
		expect(shortcutWords([["?"]], true)).toBe("Question mark");
		expect(shortcutWords([["Alt", "ArrowLeft"]], false)).toBe("Alt Left arrow");
		// A key named after a name every object inherits is written as it is.
		for (const key of ["constructor", "__proto__", "toString"]) {
			expect(shortcutSteps([[key]], true)).toStrictEqual([key]);
			expect(shortcutWords([[key]], false)).toBe(key);
		}
	});
});

describe("reading presses (SHIP-299.2)", () => {
	it("matches a letter whatever its case, but not with Shift, ⌘, Ctrl or Alt held", () => {
		expect(pressMatches(["C"], press("c"))).toBe(true);
		expect(pressMatches(["C"], press("C"))).toBe(true); // Caps Lock
		expect(pressMatches(["C"], press("C", { shiftKey: true }))).toBe(false);
		expect(pressMatches(["C"], press("c", { metaKey: true }))).toBe(false); // ⌘C copies
		expect(pressMatches(["C"], press("c", { ctrlKey: true }))).toBe(false);
		expect(pressMatches(["C"], press("ç", { altKey: true }))).toBe(false);
	});

	it("matches a symbol by its character, whatever Shift took to type it", () => {
		expect(pressMatches(["?"], press("?", { shiftKey: true }))).toBe(true);
		expect(pressMatches(["/"], press("/", { shiftKey: true }))).toBe(true); // a layout with / on Shift+7
		expect(pressMatches(["/"], press("/", { metaKey: true }))).toBe(false);
	});

	it("takes ⌘ or Ctrl for Mod, never both, and needs Shift and Alt exactly", () => {
		expect(pressMatches(["Mod", "K"], press("k", { metaKey: true }))).toBe(true);
		expect(pressMatches(["Mod", "K"], press("k", { ctrlKey: true }))).toBe(true);
		expect(pressMatches(["Mod", "K"], press("k", { ctrlKey: true, metaKey: true }))).toBe(false);
		expect(pressMatches(["Mod", "K"], press("K", { metaKey: true, shiftKey: true }))).toBe(false);
		expect(pressMatches(["Mod", "Shift", "P"], press("P", { metaKey: true, shiftKey: true }))).toBe(
			true,
		);
		expect(pressMatches(["Alt", "ArrowUp"], press("ArrowUp", { altKey: true }))).toBe(true);
		expect(
			pressMatches(["Alt", "ArrowUp"], press("ArrowUp", { altKey: true, shiftKey: true })),
		).toBe(false);
		expect(pressMatches(["ArrowUp"], press("ArrowUp", { altKey: true }))).toBe(false);
	});

	it("reads G then a key within a second as a chord, and the second key alone after it", () => {
		const reader = keyReader(SHORTCUTS);
		expect(matched(reader.read(press("g"), 0))).toBe("pending");
		expect(matched(reader.read(press("b"), 500))).toBe("go.backlog");
		// B alone is back to the previous selection.
		expect(matched(reader.read(press("b"), 600))).toBe("back");
		reader.read(press("g"), 1000);
		expect(matched(reader.read(press("b"), 1000 + CHORD_MS + 1))).toBe("back");
		// A second key that finishes no chord is read on its own: G then J moves the selection.
		reader.read(press("g"), 5000);
		expect(matched(reader.read(press("j"), 5100))).toBe("list.down");
		reader.read(press("g"), 6000);
		expect(matched(reader.read(press("s"), 6100))).toBe("go.search");
		expect(matched(reader.read(press("s"), 6200))).toBe("issue.status");
		expect(matched(reader.read(press("q"), 6300))).toBe("none");
	});

	it("forgets a waiting chord on reset (typing in a field between)", () => {
		const reader = keyReader(SHORTCUTS);
		reader.read(press("g"), 0);
		reader.reset();
		expect(matched(reader.read(press("d"), 10))).toBe("none");
	});

	it("reads each of an entry's shortcuts: J or ↓", () => {
		const reader = keyReader(SHORTCUTS);
		expect(matched(reader.read(press("ArrowDown"), 0))).toBe("list.down");
		expect(matched(reader.read(press("j"), 0))).toBe("list.down");
		expect(isPress(entry("reference"), press("?", { shiftKey: true }))).toBe(true);
		expect(isPress(entry("reference"), press("/"))).toBe(false);
	});
});
