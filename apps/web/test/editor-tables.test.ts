import { deleteCharBackward, deleteCharForward, undo } from "@codemirror/commands";
import { EditorSelection, EditorState, type StateCommand } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { insertBlock } from "../src/editor/blocks.ts";
import { backspace, enter } from "../src/editor/editing.ts";
import { matching } from "../src/editor/formats.ts";
import { hasText, setLink, toggleInline } from "../src/editor/inline.ts";
import { deleteLines, moveLinesDown, moveLinesUp } from "../src/editor/lines.ts";
import { draw } from "../src/editor/live-view.ts";
import { writing } from "../src/editor/markdown-editor.ts";
import {
	addColumnAfter,
	addColumnBefore,
	addRowAbove,
	addRowBelow,
	breakCell,
	deleteColumn,
	deleteRows,
	deleteTable,
	enterCell,
	leaveTable,
	nextCell,
	wholeLines,
} from "../src/editor/table-editing.ts";
import { placeAt, sayPlace, tableAt } from "../src/editor/tables.ts";
import { run, type } from "./editor-press.ts";

/** Tables, by keys and commands. In these texts `¦` is the cursor, and two are a selection. */

function open(text: string, newline = "\n"): EditorState {
	const source = text.replaceAll("\n", newline);
	const from = source.indexOf("¦");
	const last = source.lastIndexOf("¦");
	return EditorState.create({
		doc: source.replaceAll("¦", ""),
		selection: EditorSelection.single(from, last === from ? from : last - 1),
		extensions: writing,
	});
}

function told(state: EditorState): string {
	const { from, to, empty } = state.selection.main;
	const text = state.doc.toString();
	const shown = empty
		? `${text.slice(0, from)}¦${text.slice(from)}`
		: `${text.slice(0, from)}¦${text.slice(from, to)}¦${text.slice(to)}`;
	return shown.replaceAll("\r\n", "\n");
}

type Act = (state: EditorState) => EditorState | null;
const key =
	(command: StateCommand): Act =>
	(state) =>
		run(state, command);
const typed =
	(text: string): Act =>
	(state) =>
		type(state, text);
const pasted =
	(insert: string): Act =>
	(state) => {
		const { from, to } = state.selection.main;
		return state.update({
			changes: { from, to, insert: state.toText(insert) },
			selection: EditorSelection.cursor(from + insert.length),
			userEvent: "input.paste",
		}).state;
	};
const cut: Act = (state) =>
	state.update({ changes: state.selection.main, userEvent: "delete.cut" }).state;
const erase: Act = (state) =>
	run(state, backspace) ?? run(state, deleteCharBackward as unknown as StateCommand);
const eraseForward: Act = (state) => run(state, deleteCharForward as unknown as StateCommand);

/** Each case in LF and in CRLF, and one undo of a command that wrote gives every byte back. */
function cases(
	all: readonly (readonly [name: string, before: string, act: Act, after: string])[],
): void {
	for (const [name, before, act, after] of all)
		it(name, () => {
			for (const newline of ["\n", "\r\n"]) {
				const start = open(before, newline);
				const next = act(start);
				expect(next === null ? "not taken" : told(next), newline === "\n" ? "LF" : "CRLF").toBe(
					after,
				);
				if (next === null) continue;
				let back = next;
				for (let at = 0; at < 20 && back.doc.toString() !== start.doc.toString(); at++)
					back = run(back, undo) ?? back;
				expect(back.doc.toString()).toBe(start.doc.toString());
			}
		});
}

const T = "| a | b |\n| - | - |\n| 1 | 2 |\n";

describe("typing in a cell", () => {
	cases([
		[
			"changes that cell",
			"| a¦ | b |\n| - | - |\n| 1 | 2 |\n",
			typed("x y"),
			"| ax y¦ | b |\n| - | - |\n| 1 | 2 |\n",
		],
		["escapes a pipe", T.replace("1", "1¦"), typed("|x"), T.replace("1", "1\\|x¦")],
		["escapes a pipe in code", T.replace("1", "`1¦`"), typed("|x"), T.replace("1", "`1\\|x¦`")],
		["leaves a pipe a person escaped", T.replace("1", "1\\¦"), typed("|"), T.replace("1", "1\\|¦")],
		[
			"keeps a backslash off the pipe with a space",
			"|a¦|b|\n|-|-|\n",
			typed("\\"),
			"|a\\¦ |b|\n|-|-|\n",
		],
		[
			"fills an empty cell",
			"|  |  |\n| - | - |\n| ¦ |  |\n",
			typed("x"),
			"|  |  |\n| - | - |\n| x¦ |  |\n",
		],
		[
			"fills a cell with nothing between its pipes",
			"|a|b|\n|-|-|\n|¦||\n",
			typed("x"),
			"|a|b|\n|-|-|\n|x¦||\n",
		],
		[
			"writes a cell the row was short of",
			"| a | b |\n| - | - |\n| 1 |¦\n",
			typed("x"),
			"| a | b |\n| - | - |\n| 1 | x¦ |\n",
		],
		[
			"keeps the row of a table without outer pipes",
			"a | b\n--- | ---\n1 | ¦2¦\n",
			typed("x"),
			"a | b\n--- | ---\n1 | x¦\n",
		],
		[
			"puts pasted lines on one, with pipes escaped",
			T.replace("1", "¦"),
			pasted("x | y\nz\n"),
			T.replace("1", "x \\| y z¦"),
		],
	]);

	// What the cell says is what was typed, in words and in code, whatever comes after the backslash.
	cases([
		[
			"a backslash before padding stays as typed",
			T.replace("1", "1¦"),
			typed("\\"),
			T.replace("1", "1\\¦"),
		],
		[
			"a backslash typed in code at its end",
			"|`a¦`|b|\n|-|-|\n",
			typed("\\"),
			"|`a\\¦`|b|\n|-|-|\n",
		],
		[
			"a backslash before an escaped pipe in code",
			"|`a¦\\|`|b|\n|-|-|\n",
			typed("\\"),
			"|`a\\¦ \\|`|b|\n|-|-|\n",
		],
		[
			"a backslash left before the pipe by a deletion",
			"|a\\¦b|c|\n|-|-|\n",
			(state) => eraseForward(state),
			"|a\\¦ |c|\n|-|-|\n",
		],
		[
			"a backslash in a cell the row was short of",
			"|a|b|\n|-|-|\n|1|¦\n",
			typed("\\"),
			"|a|b|\n|-|-|\n|1|\\¦ |\n",
		],
	]);
});

describe("rows pasted into a table", () => {
	const three = "| 5 | 6 |\n| 7 | 8 |\n";
	cases([
		[
			"go under the cursor's row",
			T.replace("1", "1¦"),
			pasted(three),
			`${T}| 5 | 6 |\n| 7 | 8¦ |\n`,
		],
		[
			"go under the header's dashes",
			T.replace("a", "a¦"),
			pasted("| 5 | 6 |"),
			"| a | b |\n| - | - |\n| 5 | 6¦ |\n| 1 | 2 |\n",
		],
		[
			"as they are copied, without the first and last pipe",
			T.replace("1", "1¦"),
			pasted("5 | 6 |\n| 7 | 8"),
			`${T}| 5 | 6 |\n| 7 | 8¦ |\n`,
		],
		[
			"leave out a table's dashes",
			T.replace("1", "1¦"),
			pasted("| x | y |\n|---|---|\n| 5 | 6 |\n"),
			`${T}| x | y |\n| 5 | 6¦ |\n`,
		],
		[
			"are filled up to the table's columns",
			T.replace("1", "1¦"),
			pasted("| 5 |\n"),
			`${T}| 5 |  ¦|\n`.replace("  ¦|", " ¦ |"),
		],
		[
			"are refused with more columns",
			T.replace("1", "1¦"),
			pasted("| 5 | 6 | 7 |\n"),
			T.replace("1", "1¦"),
		],
		["are refused over a selection", T.replace("1", "¦1¦"), pasted(three), T.replace("1", "¦1¦")],
		[
			"keep the table's quote",
			"> | a | b |\n> | - | - |\n> | 1¦ | 2 |\n",
			pasted(three),
			"> | a | b |\n> | - | - |\n> | 1 | 2 |\n> | 5 | 6 |\n> | 7 | 8¦ |\n",
		],
		[
			"a line of text with a pipe is text",
			T.replace("1", "¦"),
			pasted("cat x | grep y"),
			T.replace("1", "cat x \\| grep y¦"),
		],
	]);

	it("a row cut as a line comes back where it was", () => {
		const start = open("| a |\n| - |\n| 1 |\n| ¦2 |\n");
		const back = start.update({
			changes: { from: 12, insert: "| x |\n" },
			selection: { anchor: 18 },
			userEvent: "input.paste",
		}).state;
		expect(back.doc.toString()).toBe("| a |\n| - |\n| x |\n| 1 |\n| 2 |\n");
	});

	it("whole rows are copied with their outer pipes, and part of one as it is", () => {
		const copied = (text: string): string => {
			const state = open(text);
			const { from, to } = state.selection.main;
			return state
				.facet(EditorView.clipboardOutputFilter)
				.reduce((now, filter) => filter(now, state), state.sliceDoc(from, to));
		};
		expect(copied(T.replace("1 | 2", "¦1 | 2¦"))).toBe("| 1 | 2 |");
		expect(copied("a | b\n-- | --\n¦1 | 2\n3 | 4¦\n")).toBe("| 1 | 2\n3 | 4 |");
		expect(copied(T.replace("b |\n", "¦b |\n").replace("1", "1¦"))).toBe("b |\n| - | - |\n| 1");
	});
});

describe("deleting in a cell", () => {
	cases([
		["takes a character", T.replace("1", "12¦"), erase, T.replace("1", "1¦")],
		["stops at the cell's start", T.replace("2", "¦2"), erase, T.replace("2", "¦2")],
		["stops at the cell's end", T.replace("1", "1¦"), eraseForward, T.replace("1", "1¦")],
		[
			"stops at the first cell of a row without outer pipes",
			"a | b\n-- | --\n¦1 | 2\n",
			erase,
			"a | b\n-- | --\n¦1 | 2\n",
		],
		["takes an escaped pipe whole", T.replace("1", "x\\|¦"), erase, T.replace("1", "x¦")],
		[
			"takes an escaped pipe whole, forward",
			T.replace("1", "x¦\\|"),
			eraseForward,
			T.replace("1", "x¦"),
		],
		[
			"gives an emptied first cell the pipe it needs",
			"a | b\n-- | --\n1¦ | 2\n",
			erase,
			"a | b\n-- | --\n| ¦ | 2\n",
		],
		[
			"goes to the table's last cell from under it",
			`${T}\n¦after\n`,
			erase,
			`${T.replace("2", "2¦")}\nafter\n`,
		],
	]);
});

describe("a selection over cells", () => {
	const two = "| a | b |\n| - | - |\n| 1 | 2 |\n| 3 | 4 |\n";
	cases([
		[
			"empties each of them",
			two.replace("1 | 2", "¦1 | 2¦"),
			cut,
			two.replace("1 | 2", "¦ |  ").replace("|   |", "|  |"),
		],
		[
			"over rows empties each cell and keeps the rows",
			two.replace("2", "¦2").replace("3", "3¦"),
			cut,
			"| a | b |\n| - | - |\n| 1 | ¦ |\n|  | 4 |\n",
		],
		[
			"puts what is typed in the first",
			two.replace("1 | 2", "¦1 | 2¦"),
			typed("x"),
			two.replace("1 | 2", "x¦ | ").replace("|  |\n| 3", "|  |\n| 3"),
		],
		[
			"from every first cell to every last takes the table",
			`x\n\n${two.replace("a", "¦a").replace("4", "4¦")}\ny\n`,
			cut,
			"x\n\n¦\n\ny\n",
		],
	]);
});

describe("a selection over a table's edge", () => {
	const page = `before\n\n${T}\nafter\n`;
	cases([
		[
			"from text above empties the header it reaches",
			page.replace("before", "be¦fore").replace("a |", "a¦ |"),
			cut,
			`be¦\n\n${T.replace("a", "")}\nafter\n`,
		],
		[
			"to text below takes the rows it covers",
			page.replace("1", "¦1").replace("after", "af¦ter"),
			cut,
			"before\n\n| a | b¦ |\n| - | - |\n\nter\n",
		],
		[
			"to text below empties a row it is only partly on",
			page.replace("2", "¦2").replace("after", "af¦ter"),
			cut,
			"before\n\n| a | b |\n| - | - |\n| 1 | ¦ |\n\nter\n",
		],
		[
			"from above to below takes the table",
			page.replace("before", "be¦fore").replace("after", "af¦ter"),
			cut,
			"be¦ter\n",
		],
		[
			"pasted over puts the text where the selection started",
			page.replace("before", "be¦fore").replace("a |", "a¦ |"),
			pasted("x"),
			`bex¦\n\n${T.replace("a", "")}\nafter\n`,
		],
		[
			"pasted over from a cell puts it there on one line",
			page.replace("2", "¦2").replace("after", "af¦ter"),
			pasted("x\ny|z"),
			"before\n\n| a | b |\n| - | - |\n| 1 | x y\\|z¦ |\n\nter\n",
		],
		[
			"is only deleted by Enter",
			page.replace("2", "¦2").replace("after", "af¦ter"),
			key(enterCell),
			"before\n\n| a | b |\n| - | - |\n| 1 | ¦ |\n\nter\n",
		],
	]);

	it("a list item left empty right above a table is kept apart from it", () => {
		const start = open(`¦\n${T}`);
		const typed1 = typed("-")(start) ?? start;
		expect((typed(" ")(typed1) ?? typed1).doc.toString()).toBe(`- \n\n${T}`);
	});

	it("from the first cell to under the table takes its outer pipes too", () => {
		const state = open(`x\n\n${T.replace("a", "¦a")}¦\ny\n`);
		expect(cut(state)?.doc.toString()).toBe("x\n\n\ny\n");
	});

	it("over all of the text takes all of it", () => {
		expect(cut(open(`¦${page}¦`))?.doc.toString()).toBe("");
	});

	it("over an open quote or list never joins their text to a row", () => {
		const state = cut(open("> | a | b |\n> | - | - |\n> | 1 | ¦2 |\n>\n> te¦xt\n"));
		expect(state?.doc.toString()).toBe("> | a | b |\n> | - | - |\n> | 1 |  |\n>\n> xt\n");
	});
});

describe("text beside a table", () => {
	cases([
		["typed right under it stays out of it", `${T}¦`, typed("x"), `${T}\nx¦`],
		["never joins it", `${T}¦\nafter\n`, eraseForward, `${T}¦\nafter\n`],
	]);
});

describe("Enter, Tab and out of a table", () => {
	cases([
		["Enter goes to the cell below", T.replace("b", "b¦"), key(enterCell), T.replace("2", "2¦")],
		["Enter in the last row adds one", T.replace("2", "2¦"), key(enterCell), `${T}|  | ¦ |\n`],
		[
			"Enter in an empty last row of the file leaves the table and the row",
			`${T}| ¦ |  |\n`,
			key(enterCell),
			`${T}|  |  |\n\n¦\n`,
		],
		[
			"Enter keeps the row in its quote",
			"> | a |\n> | - |\n> | 1¦ |\n",
			key(enterCell),
			"> | a |\n> | - |\n> | 1 |\n> | ¦ |\n",
		],
		[
			"Enter keeps the row in its list item",
			"- | a |\n  | - |\n  | 1¦ |\n",
			key(enterCell),
			"- | a |\n  | - |\n  | 1 |\n  | ¦ |\n",
		],
		["Enter outside is not a table's", "x¦\n", key(enterCell), "not taken"],
		["Shift+Enter writes nothing", T.replace("1", "1¦"), key(breakCell), T.replace("1", "1¦")],
		[
			"Tab goes to the next cell's end",
			T.replace("a", "a¦"),
			key(nextCell(false)),
			T.replace("b", "b¦"),
		],
		[
			"Tab goes on to the first row under the dashes",
			T.replace("b", "b¦"),
			key(nextCell(false)),
			T.replace("1", "1¦"),
		],
		[
			"Tab in the last cell adds a row",
			T.replace("2", "2¦"),
			key(nextCell(false)),
			`${T}| ¦ |  |\n`,
		],
		["Shift+Tab goes back", T.replace("1", "1¦"), key(nextCell(true)), T.replace("b", "b¦")],
		[
			"Shift+Tab in the first cell goes nowhere",
			T.replace("a", "a¦"),
			key(nextCell(true)),
			"not taken",
		],
		[
			"Mod+Enter goes to the text after it",
			`${T.replace("a", "a¦")}\nafter\n`,
			key(leaveTable),
			`${T}\n¦after\n`,
		],
		[
			"Mod+Enter makes a paragraph where nothing follows",
			T.replace("a", "a¦"),
			key(leaveTable),
			`${T}\n¦`,
		],
	]);

	it("Enter takes back an empty row that Enter or Tab made, and only on this visit", () => {
		const press = (state: EditorState, ...all: readonly StateCommand[]): EditorState =>
			all.reduce((now, each) => run(now, each) ?? now, state);
		const start = open(T.replace("2", "2¦"));
		expect(told(press(start, enterCell, enterCell))).toBe(`${T}\n¦\n`);
		expect(told(press(start, nextCell(false), nextCell(false), enterCell))).toBe(`${T}\n¦\n`);
		// Once the cursor has been out of the table, the row is as any other.
		const left = press(start, enterCell).update({ selection: { anchor: T.length + 8 } }).state;
		const back = left.update({ selection: { anchor: T.length + 2 } }).state;
		expect(told(press(back, enterCell))).toBe(`${T}|  |  |\n\n¦\n`);
	});

	it("Enter goes from the dashes a person has just written into a new row", () => {
		let state = type(open("a | b¦"), "");
		state = run(state, enter) ?? state;
		expect(state.doc.toString()).toBe("a | b\n\n");
		const dashes = open("a | b\n--- | ---¦");
		expect(told(run(dashes, enterCell) ?? dashes)).toBe("a | b\n--- | ---\n| ¦ |  |");
	});
});

describe("rows and columns", () => {
	const lined = "| Name | N |\n| :--- | -: |\n| x    | 1 |\n";
	const tight = "|a|b|\n|-|-|\n|1|2|\n";
	const bare = "a | b\n--- | ---\n1 | 2\n";
	cases([
		[
			"a row below",
			T.replace("a", "a¦"),
			key(addRowBelow),
			"| a | b |\n| - | - |\n| ¦ |  |\n| 1 | 2 |\n",
		],
		[
			"a row above",
			T.replace("2", "2¦"),
			key(addRowAbove),
			"| a | b |\n| - | - |\n|  | ¦ |\n| 1 | 2 |\n",
		],
		["no row above the header", T.replace("a", "a¦"), key(addRowAbove), "not taken"],
		["a row in a tight table", tight.replace("1", "1¦"), key(addRowBelow), `${tight}|¦ | |\n`],
		[
			"a column after",
			lined.replace("x", "x¦"),
			key(addColumnAfter),
			"| Name |  | N |\n| :--- | --- | -: |\n| x    | ¦ | 1 |\n",
		],
		[
			"a column before the first",
			lined.replace("x", "x¦"),
			key(addColumnBefore),
			"|  | Name | N |\n| --- | :--- | -: |\n| ¦ | x    | 1 |\n",
		],
		[
			"a column at the end of a tight table",
			tight.replace("2", "2¦"),
			key(addColumnAfter),
			"|a|b| |\n|-|-|---|\n|1|2|¦ |\n",
		],
		[
			"a column in one without outer pipes",
			bare.replace("1", "1¦"),
			key(addColumnAfter),
			"a |  | b\n--- | --- | ---\n1 | ¦ | 2\n",
		],
		[
			"a column at its end",
			bare.replace("2", "2¦"),
			key(addColumnAfter),
			"a | b |  |\n--- | --- | ---\n1 | 2 | ¦ |\n",
		],
		[
			"a short row stays short",
			"| a | b |\n| - | - |\n| 1 |\n".replace("b", "b¦"),
			key(addColumnAfter),
			"| a | b | ¦ |\n| - | - | --- |\n| 1 |\n",
		],
		[
			"delete the row",
			`${T.replace("1", "1¦")}| 3 | 4 |\n`,
			key(deleteRows),
			"| a | b |\n| - | - |\n| 3¦ | 4 |\n",
		],
		["delete the last row", T.replace("2", "2¦"), key(deleteRows), "| a | b¦ |\n| - | - |\n"],
		[
			"delete the selected rows",
			`${T.replace("1", "¦1")}| 3 | 4¦ |\n| 5 | 6 |\n`,
			key(deleteRows),
			"| a | b |\n| - | - |\n| 5¦ | 6 |\n",
		],
		["never the header", T.replace("a", "a¦"), key(deleteRows), "not taken"],
		["delete the column", lined.replace("x", "x¦"), key(deleteColumn), "| N |\n| -: |\n| 1¦ |\n"],
		[
			"delete one of two without outer pipes",
			bare.replace("1", "1¦"),
			key(deleteColumn),
			"| b |\n| --- |\n| 2¦ |\n",
		],
		[
			"delete the last of three without outer pipes",
			"a | b | c\n-- | -- | --\n1 | 2 | 3¦\n",
			key(deleteColumn),
			"a | b\n-- | --\n1 | 2¦\n",
		],
		["never the only column", "| a¦ |\n| - |\n", key(deleteColumn), "not taken"],
		["delete the table", `x\n\n${T.replace("1", "1¦")}\ny\n`, key(deleteTable), "x\n\n¦\n\ny\n"],
	]);

	it("keep a file's CRLF and its last line without a break", () => {
		const state = run(open("| a |\r\n| - |\r\n| 1¦ |"), addRowBelow);
		expect(state?.doc.toString()).toBe("| a |\r\n| - |\r\n| 1 |\r\n|  |");
	});
});

describe("whole lines", () => {
	const three = "| a |\n| - |\n| 1 |\n| 2 |\n";
	cases([
		[
			"a row moves down",
			three.replace("1", "1¦"),
			key(wholeLines("move", moveLinesDown)),
			"| a |\n| - |\n| 2 |\n| 1¦ |\n",
		],
		[
			"never over the dashes",
			three.replace("1", "1¦"),
			key(wholeLines("move", moveLinesUp)),
			three.replace("1", "1¦"),
		],
		[
			"never the header",
			three.replace("a", "a¦"),
			key(wholeLines("delete", deleteLines)),
			three.replace("a", "a¦"),
		],
		[
			"a row goes",
			three.replace("1", "1¦"),
			key(wholeLines("delete", deleteLines)),
			"| a |\n| - |\n| 2¦ |\n",
		],
		[
			"text never moves into a table",
			`x¦\n${three}`,
			key(wholeLines("move", moveLinesDown)),
			`x¦\n${three}`,
		],
	]);
});

describe("formats in cells", () => {
	cases([
		[
			"bold for the words selected",
			T.replace("1", "¦one¦"),
			key(toggleInline("bold")),
			T.replace("1", "**¦one¦**"),
		],
		[
			"each cell its own marks",
			T.replace("1 | 2", "¦1 | 2¦"),
			key(toggleInline("bold")),
			T.replace("1 | 2", "**¦1** | **2¦**"),
		],
		[
			"code around an escaped pipe",
			T.replace("1", "¦x \\| y¦"),
			key(toggleInline("code")),
			T.replace("1", "`¦x \\| y¦`"),
		],
		[
			"a link, its address's pipe escaped",
			T.replace("1", "¦one¦"),
			key(setLink("a|b")),
			T.replace("1", "[¦one¦](a\\|b)"),
		],
		[
			"typed next, with a pipe",
			T.replace("1", "¦"),
			(state) => type(run(state, toggleInline("code")) ?? state, "|"),
			T.replace("1", "`\\|¦`"),
		],
		[
			"typed next in a cell the row was short of",
			"| a | b |\n| - | - |\n| 1 |¦\n",
			(state) => type(run(state, toggleInline("bold")) ?? state, "x"),
			"| a | b |\n| - | - |\n| 1 | **x¦** |\n",
		],
	]);

	it("the toolbar comes for text in a cell", () => {
		const state = open(T.replace("1", "¦1¦"));
		expect(hasText(state, state.selection.main.from, state.selection.main.to)).toBe(true);
	});
});

describe("how a table is read and drawn", () => {
	it("the menu's table puts the cursor in its first cell", () => {
		const item = matching("table")[0];
		const state = run(open("¦"), item?.run ?? insertBlock("table"));
		const place = state === null ? null : placeAt(state, state.selection.main.head);
		expect([place?.row, place?.column, place?.table.columns, place?.table.rows.length]).toEqual([
			0, 0, 3, 4,
		]);
	});

	it("one that isn't well formed stays text", () => {
		for (const text of ["| a¦ | b |\n| - |\n", "| a¦ | b |\n", "| a¦ |\n\n| - |\n"])
			expect(tableAt(open(text), 2)).toBeNull();
	});

	it("each row has an element for each of its cells, whatever is in it", () => {
		const state = open("¦\n\n| **a** | b |\n| - | -: |\n| 1 | |\n|x||\n|y|\n");
		const { cells, decorations } = draw(state, { from: 0, to: state.doc.length }, "none");
		const empty = decorations.filter(
			({ value }) => value.spec.widget?.constructor.name === "EmptyCellWidget",
		);
		// Eight cells; one has nothing between its pipes, and one is missing.
		expect([cells.length, empty.length]).toEqual([6, 2]);
		expect(cells.map(({ from, to }) => state.sliceDoc(from, to).trim())).toEqual([
			"**a**",
			"b",
			"1",
			"",
			"x",
			"y",
		]);
	});

	it("says a cell by its column's name and its row", () => {
		const said = (text: string): string => {
			const state = open(text);
			const place = placeAt(state, state.selection.main.head);
			return place === null ? "" : sayPlace(state, place);
		};
		expect(said(T.replace("a", "**Na\\|me¦**"))).toBe("Na|me, header, column 1 of 2");
		expect(said(T.replace("2", "2¦"))).toBe("b, row 1 of 1");
		expect(said(T.replace("| a |", "|  |").replace("1", "¦"))).toBe("Column 1, row 1 of 1, empty");
	});

	it("a move that would end on a pipe goes on to the next cell", () => {
		const state = open(T.replace("a", "a¦"));
		const go = (from: EditorState, by: number): EditorState =>
			from.update({ selection: { anchor: from.selection.main.head + by }, userEvent: "select" })
				.state;
		expect(told(go(state, 1))).toBe(T.replace("b", "¦b"));
		expect(told(go(go(state, 1), -1))).toBe(T.replace("a", "a¦"));
		expect(told(go(open(T.replace("b", "b¦")), 1))).toBe(T.replace("1", "¦1"));
	});
});
