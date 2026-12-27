import { syntaxTree } from "@codemirror/language";
import { describe, expect, it } from "vitest";
import { matching, whyNot } from "../src/editor/formats.ts";
import { draw } from "../src/editor/live-view.ts";
import { type DiagramAnswer, NO_LOOKUPS } from "../src/editor/lookups.ts";
import { byPlace, EDITOR_SHORTCUTS } from "../src/editor/shortcuts.ts";
import { stateOf } from "./editor-press.ts";

describe("the editor's shortcuts matched by the key's place", () => {
	const press = (code: string, held: string): Parameters<typeof byPlace>[0] => ({
		code,
		ctrlKey: held.includes("ctrl"),
		metaKey: held.includes("meta"),
		altKey: held.includes("alt"),
		shiftKey: held.includes("shift"),
	});

	it("are the platform's own key with Shift", () => {
		expect(byPlace(press("Digit7", "ctrl shift"), false)).toBe("task");
		expect(byPlace(press("Digit8", "ctrl shift"), false)).toBe("bullet");
		expect(byPlace(press("Digit9", "ctrl shift"), false)).toBe("number");
		expect(byPlace(press("Backslash", "ctrl shift"), false)).toBe("block");
		expect(byPlace(press("Digit7", "meta shift"), true)).toBe("task");
		expect(byPlace(press("Digit7", "ctrl shift"), true)).toBeNull();
		expect(byPlace(press("Digit7", "meta shift"), false)).toBeNull();
	});

	it("are never one with AltGr, without Shift, or on another key", () => {
		for (const code of ["Digit7", "Digit8", "Digit9", "Backslash"]) {
			expect(byPlace(press(code, "ctrl alt"), false)).toBeNull();
			expect(byPlace(press(code, "ctrl alt shift"), false)).toBeNull();
			expect(byPlace(press(code, "ctrl"), false)).toBeNull();
			expect(byPlace(press(code, "shift"), false)).toBeNull();
		}
		expect(byPlace(press("Digit6", "ctrl shift"), false)).toBeNull();
	});

	it("have an ID and keys of their own", () => {
		const ids = EDITOR_SHORTCUTS.map(({ id }) => id);
		const keys = EDITOR_SHORTCUTS.flatMap((each) => each.keys.map((key) => JSON.stringify(key)));
		expect(new Set(ids).size).toBe(ids.length);
		expect(new Set(keys).size).toBe(keys.length);
	});
});

describe("the menu's search", () => {
	const found = (query: string): string[] => matching(query).map(({ id }) => id);

	it("finds a block by the start of a word", () => {
		expect(found("")).toHaveLength(11);
		expect(found("head")).toEqual(["h1", "h2", "h3"]);
		expect(found("H2")).toEqual(["h2"]);
		expect(found("mermaid")).toEqual(["diagram"]);
		expect(found("able")).toEqual([]);
		expect(found("xyz")).toEqual([]);
	});
});

describe("why a command does nothing", () => {
	it("names where the cursor is", () => {
		expect(whyNot(stateOf("```\na|\n```\n"))).toBe("not in code");
		expect(whyNot(stateOf("---\nti|tle: a\n---\n"))).toBe("not in frontmatter");
	});
});

describe("an HTML block", () => {
	const blocks = (text: string): string[] => {
		const names: string[] = [];
		syntaxTree(stateOf(`${text}|`)).iterate({
			enter: ({ name, node }) => {
				if (node.parent?.name === "Document") names.push(name);
			},
		});
		return names;
	};

	it("ends at a blank line, with CRLF too", () => {
		const text = "<div>\na\n\n# b\n";
		expect(blocks(text)).toEqual(["HTMLBlock", "ATXHeading1"]);
		expect(blocks(text.replaceAll("\n", "\r\n"))).toEqual(["HTMLBlock", "ATXHeading1"]);
	});
});

describe("a diagram", () => {
	const text = "a\n\n```mermaid\nflowchart LR\n  A --> B\n```\n\nb\n";
	/** What each line is drawn as with the cursor at `at`, and the texts asked for. */
	const drawn = (
		at: number,
		answer: DiagramAnswer,
		doc = text,
	): { lines: string; asked: string[] } => {
		const state = stateOf(`${doc.slice(0, at)}|${doc.slice(at)}`);
		const asked: string[] = [];
		const found: string[] = [];
		for (const { value } of draw(state, { from: 0, to: state.doc.length }, "touched", {
			...NO_LOOKUPS,
			diagram: (source) => {
				asked.push(source);
				return answer;
			},
		}).decorations) {
			const name = value.spec.class ?? value.spec.widget?.constructor.name;
			if (typeof name === "string" && /lv-drawn|lv-collapsed|Diagram/.test(name)) found.push(name);
		}
		return { lines: found.join(" "), asked };
	};
	// No page here to make a real one in, and only the widget reads it.
	const svg = {} as SVGElement;

	it("takes its block's place while the cursor is outside it, and its source shows inside", () => {
		expect(drawn(0, { svg }).lines).toContain("DiagramWidget");
		expect(drawn(0, { svg }).asked).toEqual(["flowchart LR\n  A --> B\n"]);
		expect(drawn(text.indexOf("LR"), { svg })).toEqual({ lines: "", asked: [] });
	});

	it("shows its source until it is drawn, and with the reason when it can't be", () => {
		expect(drawn(0, null).lines).toBe("");
		const failed = drawn(0, { failed: "Parse error" }).lines;
		expect(failed).toContain("DiagramFailedWidget");
		expect(failed).not.toContain("lv-collapsed");
	});

	it("is asked for only in a mermaid block", () => {
		expect(drawn(0, { svg }, text.replace("mermaid", "ts")).asked).toEqual([]);
	});
});
