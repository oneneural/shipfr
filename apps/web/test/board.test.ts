import { SIMPLE_WORKFLOW, SOFTWARE_WORKFLOW } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import {
	acceptsDrop,
	boardColumns,
	boardStep,
	layoutFromCookie,
	movedToText,
	statusStep,
} from "../src/board.ts";
import { NO_FILTER } from "../src/issues.ts";

const simple = SIMPLE_WORKFLOW.states;
const software = SOFTWARE_WORKFLOW.states;

interface Card {
	readonly id: string;
	readonly status: string | null;
	readonly blocked: boolean;
}
const card = (id: string, status: string | null, blocked = false): Card => ({
	id,
	status,
	blocked,
});

describe("boardColumns: one column per workflow state (SHIP-289.4)", () => {
	it("keeps every state in workflow order, empty ones too, with the cards in the order given", () => {
		const columns = boardColumns(
			[card("A-3", "todo"), card("A-1", "done"), card("A-2", "todo")],
			simple,
			NO_FILTER,
		);
		expect(
			columns.map((column) => [column.status, column.issues.map((each) => each.id)]),
		).toStrictEqual([
			["todo", ["A-3", "A-2"]],
			["in_progress", []],
			["review", []],
			["done", ["A-1"]],
			["canceled", []],
		]);
		expect(columns[0]?.label).toBe("To Do");
	});

	it("adds a status the workflow lacks, then No status, only when they hold cards", () => {
		const columns = boardColumns(
			[card("A-1", "parked"), card("A-2", null), card("A-3", "todo")],
			simple,
			NO_FILTER,
		);
		expect(columns.map((column) => column.status)).toStrictEqual([
			"todo",
			"in_progress",
			"review",
			"done",
			"canceled",
			"parked",
			null,
		]);
		expect(columns.at(-1)?.label).toBe("No status");
	});

	it("narrows the columns to a status filter's states, keeping the cards it is given", () => {
		const columns = boardColumns([card("A-2", "todo"), card("A-3", "done")], simple, {
			states: ["done", "todo"],
		});
		expect(
			columns.map((column) => [column.status, column.issues.map((each) => each.id)]),
		).toStrictEqual([
			["todo", ["A-2"]],
			["done", ["A-3"]],
		]);
	});
});

describe("acceptsDrop: the columns a card may be dropped on (ADR 0020)", () => {
	it("accepts the states the card's state's next allows, never its own column or one outside the workflow", () => {
		expect(acceptsDrop(software, "ready", "in_progress")).toBe(true);
		expect(acceptsDrop(software, "ready", "specification")).toBe(true);
		expect(acceptsDrop(software, "ready", "done")).toBe(false);
		expect(acceptsDrop(software, "ready", "ready")).toBe(false);
		expect(acceptsDrop(software, "ready", null)).toBe(false);
		expect(acceptsDrop(software, "ready", "parked")).toBe(false);
	});

	it("accepts every state from one the workflow lacks, or none, so it can come back in", () => {
		expect(acceptsDrop(software, "parked", "triage")).toBe(true);
		expect(acceptsDrop(software, null, "done")).toBe(true);
		expect(acceptsDrop(simple, "todo", "done")).toBe(true);
	});
});

describe("statusStep: where Alt and ← or → moves a card", () => {
	const columns = software.map((state) => state.slug);

	it("goes to the nearest column that way whose state the workflow allows", () => {
		expect(statusStep(software, columns, "ready", "next")).toBe("in_progress");
		expect(statusStep(software, columns, "ready", "previous")).toBe("specification");
		// Review's next is validation, in_progress or canceled: → passes nothing, ← skips nothing it may not enter.
		expect(statusStep(software, columns, "review", "next")).toBe("validation");
		expect(statusStep(software, columns, "review", "previous")).toBe("in_progress");
		// Done may only go back to Ready, past Validation, Review and In Progress.
		expect(statusStep(software, columns, "done", "previous")).toBe("ready");
	});

	it("gives null when no column that way is allowed", () => {
		expect(statusStep(software, columns, "done", "next")).toBeNull();
		expect(statusStep(software, columns, "triage", "previous")).toBeNull();
		expect(statusStep(simple, ["todo", "done"], "todo", "previous")).toBeNull();
	});

	it("only steps between the columns shown, and from a column the workflow lacks to the nearest shown", () => {
		expect(statusStep(simple, ["todo", "done"], "todo", "next")).toBe("done");
		expect(statusStep(simple, ["todo", "review", "parked"], "parked", "previous")).toBe("review");
		expect(statusStep(simple, ["todo", "review", null], null, "previous")).toBe("review");
		expect(statusStep(simple, ["todo", "review", null], null, "next")).toBeNull();
	});
});

describe("boardStep: moving focus between cards", () => {
	// Three columns: two cards, none, three.
	const columns = [["A-1", "A-2"], [], ["A-3", "A-4", "A-5"]];

	it("moves within a column with ↑ ↓ and J K, stopping at its ends", () => {
		expect(boardStep(columns, "A-1", "ArrowDown")).toBe("A-2");
		expect(boardStep(columns, "A-2", "j")).toBe("A-2");
		expect(boardStep(columns, "A-4", "ArrowUp")).toBe("A-3");
		expect(boardStep(columns, "A-4", "K")).toBe("A-3");
		expect(boardStep(columns, "A-3", "Home")).toBe("A-3");
		expect(boardStep(columns, "A-3", "End")).toBe("A-5");
	});

	it("moves for no other key, a name every object inherits too", () => {
		for (const key of ["x", "constructor", "__proto__", "toString", "valueOf"]) {
			expect(boardStep(columns, "A-1", key), key).toBeNull();
		}
	});

	it("moves across columns with ← → and H L, skipping empty ones, to the card nearest in place", () => {
		expect(boardStep(columns, "A-2", "ArrowRight")).toBe("A-4");
		expect(boardStep(columns, "A-5", "ArrowLeft")).toBe("A-2");
		expect(boardStep(columns, "A-1", "l")).toBe("A-3");
		expect(boardStep(columns, "A-3", "H")).toBe("A-1");
		expect(boardStep(columns, "A-1", "ArrowLeft")).toBe("A-1");
		expect(boardStep(columns, "A-5", "ArrowRight")).toBe("A-5");
	});

	it("starts at the first card when none is selected, and ignores other keys", () => {
		expect(boardStep(columns, null, "ArrowDown")).toBe("A-1");
		expect(boardStep(columns, "missing", "ArrowRight")).toBe("A-1");
		expect(boardStep(columns, "A-1", "x")).toBeNull();
		expect(boardStep([[], []], null, "ArrowDown")).toBeNull();
	});
});

describe("the layout switch and a column move's words", () => {
	it("is the board when the cookie says exactly board, otherwise the list", () => {
		expect(layoutFromCookie("a=1; shipfr_issues_layout=board")).toBe("board");
		expect(layoutFromCookie("shipfr_issues_layout=Board")).toBe("list");
		expect(layoutFromCookie("")).toBe("list");
	});

	it("announces the new status", () => {
		expect(movedToText("ATL-44", "Review")).toBe("ATL-44 moved to Review.");
	});
});
