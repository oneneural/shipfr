import { undo } from "@codemirror/commands";
import { Compartment, EditorSelection, EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { random } from "../../../test/markdown-samples.ts";
import { place, setPlace } from "../src/editor/beside.ts";
import {
	type Lookups,
	lookups,
	NO_LOOKUPS,
	type Suggester,
	type Suggestion,
} from "../src/editor/lookups.ts";
import { writing } from "../src/editor/markdown-editor.ts";
import { activeOf, suggesting, suggestMenu, written } from "../src/editor/suggest.ts";
import { marked, type } from "./editor-press.ts";

/** When the menu of issues, records and documents opens, what Enter would take, and what is written (SHIP-431). */

const option = (text: string | null, title: string): Suggestion => ({
	key: title,
	kind: "issue",
	id: null,
	title,
	detail: null,
	text,
	sure: true,
});
const ALL = [
	option("SHIP-4", "Edit a table"),
	option("SHIP-42", "Paste an image"),
	option("decision-4", "Tables stay text"),
	option("[[guide]]", "The guide"),
	option(null, "Piped"),
];

/** A host with a few things to name, by the start of a word. */
const suggest: Suggester = {
	ask: () => {},
	find: ({ by, text }) => {
		const wanted = text.toLowerCase();
		if (by === "id" && !/^(?:ship|decision)-/.test(wanted)) return null;
		const options = ALL.filter((each) =>
			by === "id"
				? each.text?.toLowerCase().startsWith(wanted)
				: ` ${each.title} ${each.text}`.toLowerCase().includes(` ${wanted.trim()}`),
		);
		return { options, total: options.length, note: null };
	},
};

function open(text: string, by: Suggester = suggest): EditorState {
	const from = text.indexOf("¦");
	const state = EditorState.create({
		doc: text.replace("¦", ""),
		selection: EditorSelection.cursor(from),
		extensions: [place, suggestMenu, writing, lookups.of({ ...NO_LOOKUPS, suggest: by })],
	});
	return state.update({ effects: setPlace.of("text") }).state;
}

/** What the menu shows, and which row is marked, after typing at `¦`. */
function shown(text: string, typed: string): string {
	const now = type(open(text), typed).field(suggesting);
	if (now === null || now.tip === null) return "closed";
	const active = activeOf(now);
	return `${now.found.options.length}${active === null ? "" : ` ${active.title}`}`;
}

function take(state: EditorState, title: string): EditorState {
	const wanted = ALL.find((each) => each.title === title);
	if (wanted === undefined) throw new Error(title);
	const tr = written(state, wanted);
	if (tr === null) throw new Error("not written");
	return tr.state;
}

describe("when the menu opens", () => {
	it("opens for an ID's first digit, `[[` and `@`, wherever words can start", () => {
		for (const text of ["¦", "a ¦", "(¦", "- ¦", "> ¦", "# ¦", "**¦**", "- [ ] ¦", "a, ¦."]) {
			expect(shown(text, "SHIP-4"), text).toBe("2");
			expect(shown(text, "ship-4"), text).toBe("2");
			expect(shown(text, "@tab"), text).toBe("2 Edit a table");
			expect(shown(text, "[[gui"), text).toBe("1 The guide");
		}
		expect(shown("a¦", "[[gui")).toBe("1 The guide");
	});

	it("marks no row that matches in the middle of a word", () => {
		const [table = expect.fail()] = ALL;
		const unsure = {
			...suggest,
			find: () => ({ options: [{ ...table, sure: false }], total: 1, note: null }),
		};
		const now = type(open("¦", unsure), "@able").field(suggesting) ?? expect.fail();
		expect(now.tip).not.toBeNull();
		expect(activeOf(now)).toBeNull();
	});

	it("marks nothing for Enter in an ID, before the first letter and after a space", () => {
		for (const typed of ["SHIP-4", "SHIP-42", "decision-4"])
			expect(shown("¦", typed), typed).toMatch(/^\d$/);
		for (const typed of ["@", "[[", "@table ", "[[guide "])
			expect(shown("¦", typed), typed).toMatch(/^\d$/);
		expect(shown("¦", "@table z")).toBe("closed");
	});

	it("stays closed in code, addresses, HTML, frontmatter and definitions, closed or still open", () => {
		const places = [
			"`¦`",
			"`a ¦",
			"``a ` ¦",
			"```\n¦\n```",
			"```\n¦",
			"\n    ¦",
			"[a](¦)",
			"[a](¦",
			'[a](b "¦',
			"![a](¦)",
			"<¦>",
			'<a href="¦">',
			'<a href="¦',
			"<div>\n¦\n</div>",
			"<!-- ¦ -->",
			"---\ntitle: ¦\n---\n",
			"[a]: ¦",
			"[[a ¦]]",
		];
		for (const text of places)
			for (const typed of ["SHIP-4", "@tab"]) expect(shown(text, typed), text).toBe("closed");
		for (const text of places.filter((each) => !each.startsWith("[[")))
			expect(shown(text, "[[gui"), text).toBe("closed");
	});

	it("stays closed in e-mail addresses, paths, escapes and longer words", () => {
		for (const [text, typed] of [
			["me¦", "@tab"],
			["docs/¦", "@tab"],
			["docs/¦", "SHIP-4"],
			["x-¦", "SHIP-4"],
			["https://a.b/¦", "SHIP-4"],
			["\\¦", "@tab"],
			["\\¦", "[[gui"],
			["!¦", "[[gui"],
			["¦le", "@tab"],
			["¦", "utf-8"],
			["¦", "@ tab"],
			["¦", "[[ -f"],
			["¦", "SHIP-0"],
		] as const)
			expect(shown(text, typed), `${text} ${typed}`).toBe("closed");
	});

	it("reads a long line of backslashes or brackets once, not once for each", () => {
		// CPU time of the key that opens the menu, against the same key after as many letters, in the same run. Read
		// again from each backslash or bracket, such a line takes about a second.
		const long = 60_000;
		const cost = (before: string, key: string): number => {
			const state = open(`${before}¦`);
			const start = process.cpuUsage();
			const now = type(state, key).field(suggesting);
			const { user, system } = process.cpuUsage(start);
			if (now === null) throw new Error("closed");
			return (user + system) / 1000;
		};
		const limit = cost(`${"a".repeat(long)} [`, "[") + 400;
		expect(cost(`${"\\".repeat(long)}x [`, "[")).toBeLessThan(limit);
		expect(cost(`${"[".repeat(long)}] `, "@")).toBeLessThan(limit);
	});

	it("knows an escape by the backslashes before it, and an open wiki link by its brackets", () => {
		for (const [text, typed, expected] of [
			["\\¦", "[[", "closed"],
			["\\\\¦", "[[", "5"],
			["\\\\\\¦", "[[", "closed"],
			["[[a ¦", "@", "closed"],
			["[[[a ¦", "@", "closed"],
			["[[a] ¦", "@", "5"],
			["[[a]] [[b ¦", "@", "closed"],
		] as const)
			expect(shown(text, typed), `${text} ${typed}`).toBe(expected);
	});

	it("isn't opened by what is pasted, undone or composed", () => {
		for (const event of ["input.paste", "undo", "input.type.compose", "input.drop"]) {
			const state = open("¦").update({
				changes: { from: 0, insert: "@" },
				selection: { anchor: 1 },
				userEvent: event,
			}).state;
			expect(state.field(suggesting), event).toBeNull();
		}
	});

	it("hides while nothing matches, comes back with Backspace, and ends with the cursor or a space", () => {
		const back = (state: EditorState): EditorState => {
			const { head } = state.selection.main;
			return state.update({ changes: { from: head - 1, to: head }, userEvent: "delete.backward" })
				.state;
		};
		const typo = type(open("¦"), "@tabx");
		expect(typo.field(suggesting)?.tip).toBeNull();
		expect(back(typo).field(suggesting)?.tip).not.toBeNull();
		expect(type(typo, " ").field(suggesting)).toBeNull();
		const word = type(open("¦"), "@tab");
		expect(word.update({ selection: { anchor: 1 } }).state.field(suggesting)).toBeNull();
		expect(back(back(back(back(word)))).field(suggesting)).toBeNull();
		expect(word.update({ effects: setPlace.of("none") }).state.field(suggesting)).toBeNull();
	});

	it("hides while an input method composes", () => {
		const word = type(open("¦"), "@t");
		const composing = word.update({
			changes: { from: 2, insert: "ab" },
			selection: { anchor: 4 },
			userEvent: "input.type.compose",
		}).state;
		expect(composing.field(suggesting)?.tip).toBeNull();
		expect(type(composing, "l").field(suggesting)?.query).toBe("tabl");
	});

	it("follows what the host learns: a list that comes, a better match, and an ID of no series", () => {
		const looks = new Compartment();
		const knows = (options: readonly Suggestion[] | null, note: string | null = null): Lookups => ({
			...NO_LOOKUPS,
			suggest: {
				ask: () => {},
				find: () => options && { options, total: options.length, note },
			},
		});
		const start = (first: Lookups, typed: string): EditorState =>
			type(
				EditorState.create({
					extensions: [place, suggestMenu, writing, looks.of(lookups.of(first))],
				}).update({ effects: setPlace.of("text") }).state,
				typed,
			);
		const learn = (state: EditorState, next: Lookups): EditorState =>
			state.update({ effects: looks.reconfigure(lookups.of(next)) }).state;
		const [table = expect.fail(), image = expect.fail()] = ALL;

		const loading = start(knows([], "Loading"), "@t");
		expect(loading.field(suggesting)?.tip).not.toBeNull();
		const loaded = learn(loading, knows([table]));
		expect(activeOf(loaded.field(suggesting) ?? expect.fail())).toBe(table);
		// The row a person is about to take stays the marked one.
		const better = learn(loaded, knows([image, table]));
		expect(activeOf(better.field(suggesting) ?? expect.fail())).toBe(table);
		const crowded = learn(loaded, knows([image, option("SHIP-9", "Another")]));
		expect(activeOf(crowded.field(suggesting) ?? expect.fail())).toBe(table);
		// The person has gone on: nothing opens.
		const gone = loading.update({ selection: { anchor: 0 } }).state;
		expect(learn(gone, knows([table])).field(suggesting)).toBeNull();

		const word = start(knows([], "Loading"), "utf-8");
		expect(word.field(suggesting)?.tip).toBeNull();
		expect(learn(word, knows(null)).field(suggesting)).toBeNull();
	});
});

describe("what is written", () => {
	it("is the plain reference, in place of what was typed, and one undo gives that back", () => {
		for (const [text, typed, title, wanted] of [
			["see ¦.", "@tab", "Edit a table", "see SHIP-4|."],
			["see ¦.", "ship-4", "Paste an image", "see SHIP-42|."],
			["see ¦.", "@gui", "The guide", "see [[guide]]|."],
			["see ¦.", "[[gui", "The guide", "see [[guide]]|."],
			["see ¦]].", "[[gui", "The guide", "see [[guide]]|."],
			["- ¦\r\n- b", "@tab", "Tables stay text", "- decision-4|\r\n- b"],
		] as const) {
			const before = type(open(text), typed);
			const after = take(before, title);
			expect(marked(after)).toBe(wanted);
			expect(after.field(suggesting)).toBeNull();
			let undone = after;
			undo({
				state: after,
				dispatch: (tr) => {
					undone = tr.state;
				},
			});
			expect(undone.doc.toString()).toBe(before.doc.toString());
			expect(undone.field(suggesting)).toBeNull();
		}
	});

	it("changes nothing when the ID is there as typed", () => {
		const tr = written(type(open("¦"), "SHIP-4"), ALL[0] ?? expect.fail());
		expect(tr?.docChanged).toBe(false);
		expect(tr?.state.field(suggesting)).toBeNull();
	});

	it("goes through the table's guard: only the cell changes, and what it would write another way is not written", () => {
		const table = "|a|b|\n|-|-|\n|¦||\n";
		expect(marked(take(type(open(table), "@tab"), "Edit a table"))).toBe(
			"|a|b|\n|-|-|\n|SHIP-4|||\n",
		);
		expect(marked(take(type(open(table), "[[gui"), "The guide"))).toBe(
			"|a|b|\n|-|-|\n|[[guide]]|||\n",
		);
		const state = type(open("| a | b |\n| - | - |\n| ¦ | x |\n"), "@tab");
		const piped = written(state, option("A|B", "A pipe"));
		expect(piped).toBeNull();
		const plain = type(open("| a | b |\n| - | - |\n| 1 | 2 |\n\n¦"), "@tab");
		expect(take(plain, "Edit a table").doc.toString()).toBe(
			"| a | b |\n| - | - |\n| 1 | 2 |\n\nSHIP-4",
		);
	});

	it("isn't written where it wouldn't read as a link", () => {
		const state = type(open("a ¦"), "[[gui");
		expect(written(state, option("[[a]b]]", "Broken"))).toBeNull();
		expect(written(state, option(null, "Piped"))).toBeNull();
	});
});

describe("ordinary writing", () => {
	const PIECES = [
		"me@example.com",
		"@angular/core",
		"@param x",
		"SHIP-4",
		"see SHIP-42, then",
		"utf-8",
		"docs/decision-4.md",
		"[[ -f x ]]",
		"a[0][1]",
		"[x](b)",
		"@ 5 pm",
		"thanks @table ",
		"1-2",
		"`@tab`",
	];

	it("has the same bytes with the menu and without it, and no row marked at an ID or a word's end", () => {
		const rnd = random(431);
		for (let round = 0; round < 150; round++) {
			const text = Array.from({ length: 4 }, () => rnd.pick(PIECES)).join(
				rnd.pick([" ", "\n", ", "]),
			);
			const bare = EditorState.create({ extensions: writing });
			const state = type(open("¦"), text);
			expect(state.doc.toString(), text).toBe(type(bare, text).doc.toString());
		}
		for (const text of PIECES.filter((each) => !each.startsWith("@param"))) {
			const now = type(open("¦"), text).field(suggesting);
			expect(now === null || now.tip === null || activeOf(now) === null, text).toBe(true);
		}
	});
});
