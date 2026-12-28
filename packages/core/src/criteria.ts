import {
	CRITERIA_PREFIX,
	CRITERIA_SECTION_LABEL,
	CRITERIA_SECTIONS,
	type CriteriaAction,
	type CriteriaEdit,
	type CriteriaEditInput,
	type CriteriaList,
	type CriteriaSection,
	type Criterion,
	type CriterionRefusal,
	type Diagnostic,
	type IssueCriteria,
	type Outcome,
} from "@shipfr/contracts";
import {
	applyBodyLines,
	type BodyLineEdit,
	bodyLines,
	openFenceIn,
	withoutClosingHashes,
} from "@shipfr/markdown";
import { text } from "./edit-values.ts";
import { failure, success } from "./outcome.ts";

/** One item as read from the body, with where it is, for planning edits. */
interface ReadItem {
	readonly section: CriteriaSection;
	/** Which heading of its kind it is under, from 0: the same heading may appear twice. */
	readonly heading: number;
	readonly id: string | null;
	/** The ID's number; null without a valid ID. */
	readonly number: number | null;
	readonly text: string;
	readonly checked: boolean;
	readonly removed: boolean;
	/** The 0-based line in the body. */
	readonly line: number;
	/** Where the trimmed text, `~~` included, starts and ends on its line. */
	readonly textStart: number;
	readonly textEnd: number;
	/** The line after the item's own lines: it and the indented lines under it. */
	readonly after: number;
}

/** The criteria sections of a body as ADR 0012 reads them. */
export interface ReadCriteria {
	readonly items: readonly ReadItem[];
	/** Each section heading's 0-based line, in body order. */
	readonly headings: readonly { readonly section: CriteriaSection; readonly line: number }[];
	/** The body's lines, for planning: the text of each. */
	readonly lines: readonly string[];
}

/** A box is the character between the brackets: `- [x]`. */
const BOX_COLUMN = 3;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const SECTION_HEADING = /^## (.*)$/;
const ENDING_HEADING = /^ {0,3}#{1,2}(?:[ \t]|$)/;
const ITEM = /^[-*+] \[([ xX])\] (.*)$/;
const ITEM_ID = /^(AC|DOD)-([1-9][0-9]*):? (.*)$/;
const STRUCK = /^~~(.+)~~$/;
const TITLES: Readonly<Record<string, CriteriaSection>> = {
	"acceptance criteria": "acceptance_criteria",
	"definition of done": "definition_of_done",
};

/**
 * Reads the acceptance criteria and Definition of Done sections of a body (ADR 0012): a level-2 heading `## ` at the
 * start of a line, outside fenced code, whose trimmed text (closing `#`s aside) is the section's name in any case,
 * running to the next level-1 or level-2 heading; in it, items starting at column 0 with `-`, `*` or `+`, a space, a
 * box and a space. Indented lines belong to the item above. Other lines mean nothing.
 */
export function readCriteria(body: string): ReadCriteria {
	const lines = bodyLines(body).map((line) => body.slice(line.start, line.end));
	const items: ReadItem[] = [];
	const headings: { section: CriteriaSection; line: number }[] = [];
	const count: Record<CriteriaSection, number> = { acceptance_criteria: 0, definition_of_done: 0 };
	let fence: string | null = null;
	let section: CriteriaSection | null = null;
	let heading = 0;
	// The index of the item whose indented lines may follow.
	let last: number | null = null;

	const extend = (i: number, line: string): void => {
		// An indented line goes with the item above; anything else ends it.
		const item = last === null ? undefined : items[last];
		if (last !== null && item !== undefined && /^[ \t]/.test(line) && line.trim() !== "") {
			items[last] = { ...item, after: i + 1 };
		} else {
			last = null;
		}
	};

	lines.forEach((line, i) => {
		const opener = FENCE.exec(line)?.[1];
		if (fence !== null) {
			if (opener !== undefined && opener[0] === fence[0] && opener.length >= fence.length) {
				if (line.slice(line.indexOf(opener) + opener.length).trim() === "") fence = null;
			}
			extend(i, line);
			return;
		}
		if (opener !== undefined) {
			fence = opener;
			extend(i, line);
			return;
		}
		const titled = SECTION_HEADING.exec(line);
		if (titled !== null) {
			const title = withoutClosingHashes(titled[1] ?? "")
				.trim()
				.toLowerCase();
			// Only the table's own names: `## Constructor` or `## __proto__` is no section (ADR 0037 C7).
			const found = Object.hasOwn(TITLES, title) ? TITLES[title] : undefined;
			last = null;
			if (found !== undefined) {
				section = found;
				heading = count[found];
				count[found] += 1;
				headings.push({ section: found, line: i });
				return;
			}
			section = null;
			return;
		}
		if (ENDING_HEADING.test(line)) {
			section = null;
			last = null;
			return;
		}
		if (section === null) return;
		const item = ITEM.exec(line);
		if (item === null) {
			extend(i, line);
			return;
		}
		const rest = item[2] ?? "";
		const prefix = CRITERIA_PREFIX[section];
		const id = ITEM_ID.exec(rest);
		const own = id !== null && id[1] === prefix;
		const raw = own ? (id[3] ?? "") : rest;
		const restStart = line.length - rest.length;
		const rawStart = restStart + (rest.length - raw.length);
		const trimmed = raw.trim();
		const textStart = rawStart + (raw.length - raw.trimStart().length);
		const struck = STRUCK.exec(trimmed);
		items.push({
			section,
			heading,
			id: own ? `${prefix}-${id[2]}` : null,
			number: own ? Number(id[2]) : null,
			text: struck === null ? trimmed : (struck[1] ?? ""),
			checked: item[1] !== " ",
			removed: struck !== null,
			line: i,
			textStart,
			textEnd: textStart + trimmed.length,
			after: i + 1,
		});
		last = items.length - 1;
	});
	return { items, headings, lines };
}

/** The sections and their progress, items located by file line (`bodyLine` is the line the body starts on). */
export function criteriaOf(read: ReadCriteria, bodyLine: number): IssueCriteria {
	const list = (section: CriteriaSection): CriteriaList => {
		const items = read.items
			.filter((item) => item.section === section)
			.map((item) => criterion(item, bodyLine));
		const live = items.filter((item) => !item.removed);
		return { items, checked: live.filter((item) => item.checked).length, total: live.length };
	};
	return {
		acceptance_criteria: list("acceptance_criteria"),
		definition_of_done: list("definition_of_done"),
		checked_is_self_reported: true,
	};
}

function criterion(item: ReadItem, bodyLine: number): Criterion {
	return {
		id: item.id,
		text: item.text,
		checked: item.checked,
		removed: item.removed,
		line: bodyLine + item.line,
	};
}

/** A note for each item without a valid ID, and a warning for each ID held by more than one item (ADR 0012). */
export function criteriaDiagnostics(read: ReadCriteria, bodyLine: number): Diagnostic[] {
	const diagnostics: Diagnostic[] = [];
	for (const item of read.items) {
		if (item.id !== null) continue;
		const label = CRITERIA_SECTION_LABEL[item.section];
		diagnostics.push({
			code: "criteria.missing_id",
			severity: "note",
			message: `An item under ${label} has no ID such as ${CRITERIA_PREFIX[item.section]}-1, so commands can't name it; it still counts by its box.`,
			line: bodyLine + item.line,
		});
	}
	for (const section of CRITERIA_SECTIONS) {
		const seen = new Map<string, ReadItem>();
		const reported = new Set<string>();
		for (const item of read.items) {
			if (item.section !== section || item.id === null) continue;
			const first = seen.get(item.id);
			if (first === undefined) {
				seen.set(item.id, item);
				continue;
			}
			if (reported.has(item.id)) continue;
			reported.add(item.id);
			diagnostics.push({
				code: "criteria.duplicate_id",
				severity: "warning",
				message: `${item.id} is the ID of more than one item (lines ${bodyLine + first.line} and ${bodyLine + item.line}), so commands refuse it until one is renumbered by hand.`,
				line: bodyLine + item.line,
			});
		}
	}
	return diagnostics;
}

/** A criteria command as checked before anything is read: IDs as `AC-2`, texts as written. */
export type CriteriaAsk =
	| {
			readonly section: CriteriaSection;
			readonly action: "add";
			readonly texts: readonly string[];
	  }
	| {
			readonly section: CriteriaSection;
			readonly action: Exclude<CriteriaAction, "add">;
			readonly ids: readonly string[];
	  };

const ACTIONS: readonly CriteriaAction[] = ["add", "check", "uncheck", "remove"];
const ANY_ID = /^(AC|DOD)-0*([1-9][0-9]*)$/i;

/** Checks a criteria command's form: the section, the action, and IDs of the section's kind or texts it can write. */
export function parseCriteriaAsk(given: CriteriaEditInput): Outcome<CriteriaAsk> {
	if (typeof given !== "object" || given === null) {
		return failure("invalid_input", "`criteria` must name a section and an action.", {
			details: { field: "criteria" },
		});
	}
	const { section, action } = given;
	if (!CRITERIA_SECTIONS.includes(section)) {
		return failure(
			"invalid_input",
			`${JSON.stringify(section)} is not a section: use ${CRITERIA_SECTIONS.join(" or ")}.`,
			{ details: { field: "criteria.section", value: section, allowed: CRITERIA_SECTIONS } },
		);
	}
	if (!ACTIONS.includes(action)) {
		return failure(
			"invalid_input",
			`${JSON.stringify(action)} is not a criteria action: use ${ACTIONS.join(", ")}.`,
			{ details: { field: "criteria.action", value: action, allowed: ACTIONS } },
		);
	}
	if (action === "add") {
		if (given.ids !== undefined) return wrongList("ids", "add");
		const texts = given.texts;
		if (!Array.isArray(texts) || texts.length === 0) {
			return failure("invalid_input", "Give the text of at least one item to add.", {
				details: { field: "criteria.texts" },
			});
		}
		for (const entry of texts) {
			const checked = typeof entry === "string" ? text("criteria.texts", entry, "item text") : null;
			if (checked === null || !checked.ok) {
				return (
					checked ??
					failure("invalid_input", "An item's text must be a string.", {
						details: { field: "criteria.texts", value: entry },
					})
				);
			}
			if (STRUCK.test(entry)) {
				return failure(
					"invalid_input",
					`${JSON.stringify(entry)} would read as a removed item: don't wrap new text in ~~.`,
					{
						hint: "Write the item without them. Removing an item is what strikes it through.",
						details: { field: "criteria.texts", value: entry },
					},
				);
			}
		}
		return success({ section, action, texts });
	}
	if (given.texts !== undefined) return wrongList("texts", action);
	const ids = given.ids;
	if (!Array.isArray(ids) || ids.length === 0) {
		return failure(
			"invalid_input",
			`Name at least one item to ${action}, such as ${CRITERIA_PREFIX[section]}-1.`,
			{
				details: { field: "criteria.ids" },
			},
		);
	}
	const prefix = CRITERIA_PREFIX[section];
	const parsed: string[] = [];
	for (const entry of ids) {
		const match = typeof entry === "string" ? ANY_ID.exec(entry.trim()) : null;
		if (match === null || (match[1] ?? "").toUpperCase() !== prefix) {
			return failure(
				"invalid_input",
				`${JSON.stringify(entry)} is not an item of ${CRITERIA_SECTION_LABEL[section]}: name one as ${prefix}-1.`,
				{ details: { field: "criteria.ids", value: entry } },
			);
		}
		const id = `${prefix}-${match[2]}`;
		if (!parsed.includes(id)) parsed.push(id);
	}
	return success({ section, action, ids: parsed });
}

function wrongList(list: "ids" | "texts", action: CriteriaAction): Outcome<never> {
	return failure(
		"invalid_input",
		action === "add"
			? "Adding items takes their texts, not IDs."
			: `To ${action} items, name their IDs, not texts.`,
		{ details: { field: `criteria.${list}` } },
	);
}

/** What a criteria command will do to the body: the line edits, and which IDs it changes or finds already so. */
export interface CriteriaPlan {
	readonly lines: readonly BodyLineEdit[];
	/** The IDs it adds, checks, unchecks or removes, in the order given. */
	readonly changed: readonly string[];
	/** The IDs already in the asked state. */
	readonly already: readonly string[];
}

/**
 * Plans a criteria command against the body as read under the lock (ADR 0012): check and uncheck change the box's one
 * character, remove wraps the text in `~~`, add writes `- [ ] AC-<n> <text>` lines numbered from one more than the
 * highest number of the section's kind, removed items included. An ID no item has, a removed item, or an ID two
 * items share is `not_found.criterion` with the reason.
 */
export function planCriteria(
	read: ReadCriteria,
	ask: CriteriaAsk,
	shown: string,
): Outcome<CriteriaPlan> {
	if (ask.action === "add") return success(planAdd(read, ask.section, ask.texts));
	const lines: BodyLineEdit[] = [];
	const changed: string[] = [];
	const already: string[] = [];
	for (const id of ask.ids) {
		const held = read.items.filter((item) => item.section === ask.section && item.id === id);
		const reason: CriterionRefusal | null =
			held.length === 0
				? "missing"
				: held.length > 1
					? "duplicate"
					: held[0]?.removed
						? "removed"
						: null;
		if (reason !== null) return notFound(shown, ask.section, id, reason, held);
		const item = held[0] as ReadItem;
		if (ask.action === "remove") {
			const struck = `~~${read.lines[item.line]?.slice(item.textStart, item.textEnd) ?? ""}~~`;
			lines.push({
				kind: "splice",
				line: item.line,
				start: item.textStart,
				end: item.textEnd,
				text: struck,
			});
			changed.push(id);
			continue;
		}
		const want = ask.action === "check";
		if (item.checked === want) {
			already.push(id);
			continue;
		}
		lines.push({
			kind: "splice",
			line: item.line,
			start: BOX_COLUMN,
			end: BOX_COLUMN + 1,
			text: want ? "x" : " ",
		});
		changed.push(id);
	}
	return success({ lines, changed, already });
}

function notFound(
	shown: string,
	section: CriteriaSection,
	id: string,
	reason: CriterionRefusal,
	held: readonly ReadItem[],
): Outcome<never> {
	const label = CRITERIA_SECTION_LABEL[section];
	const message = {
		missing: `${shown} has no item ${id} under ${label}. Nothing was written.`,
		removed: `${shown}'s ${id} was removed (struck through), so it can't be changed. Nothing was written.`,
		duplicate: `${shown} has more than one item ${id}, so ShipFR won't guess which one. Nothing was written.`,
	}[reason];
	const hint = {
		missing: `\`shipfr issue show ${shown}\` lists its items.`,
		removed: "Add the item again if it is needed: it gets a new ID.",
		duplicate: `Renumber one of them by hand (lines ${held.map((item) => item.line + 1).join(", ")} of the body), then try again.`,
	}[reason];
	return failure("not_found.criterion", message, { hint, details: { id, section, reason } });
}

function planAdd(
	read: ReadCriteria,
	section: CriteriaSection,
	texts: readonly string[],
): CriteriaPlan {
	const prefix = CRITERIA_PREFIX[section];
	const highest = read.items.reduce(
		(max, item) =>
			item.section === section && item.number !== null && item.number > max ? item.number : max,
		0,
	);
	const ids = texts.map((_, i) => `${prefix}-${highest + i + 1}`);
	const added = texts.map((entry, i) => `- [ ] ${ids[i]} ${entry}`);
	return { lines: [insertItems(read, section, added)], changed: ids, already: [] };
}

const blank = (line: string | undefined): boolean => line !== undefined && line.trim() === "";

/**
 * Where new items go: after the last item of the first section of the kind; after its heading and one blank line when
 * it has none (a blank line kept before a paragraph that follows); with no section, a new heading and the items at the
 * end of the body after a blank line, Acceptance criteria before an existing Definition of Done.
 */
function insertItems(
	read: ReadCriteria,
	section: CriteriaSection,
	added: readonly string[],
): BodyLineEdit {
	const { lines } = read;
	const first = read.headings.find((heading) => heading.section === section);
	if (first !== undefined) {
		const items = read.items.filter((item) => item.section === section && item.heading === 0);
		const last = items[items.length - 1];
		if (last !== undefined) return { kind: "insert", before: last.after, lines: added };
		const next = first.line + 1;
		if (blank(lines[next])) {
			const after = lines[next + 1];
			const trailing = after !== undefined && !blank(after) ? [""] : [];
			return { kind: "insert", before: next + 1, lines: [...added, ...trailing] };
		}
		const trailing = lines[next] !== undefined ? [""] : [];
		return { kind: "insert", before: next, lines: ["", ...added, ...trailing] };
	}
	const heading = `## ${CRITERIA_SECTION_LABEL[section]}`;
	const done = read.headings.find((found) => found.section === "definition_of_done");
	if (section === "acceptance_criteria" && done !== undefined) {
		const above = lines[done.line - 1];
		const leading = above !== undefined && !blank(above) ? [""] : [];
		return { kind: "insert", before: done.line, lines: [...leading, heading, "", ...added, ""] };
	}
	// After a blank line: one ending the text above, or one after the closing `---` when the body is empty.
	const end = lines[lines.length - 1];
	const leading = end === undefined || !blank(end) ? [""] : [];
	return { kind: "insert", before: lines.length, lines: [...leading, heading, "", ...added] };
}

/**
 * Whether a new body changes any item's checked state (ADR 0012's fence): an item matched by kind and ID, or by kind
 * and text when it has no ID, whose box differs, or a checked item that wasn't there.
 */
export function flipsABox(before: ReadCriteria, after: ReadCriteria): CriteriaSection[] {
	const key = (item: ReadItem): string => `${item.section}\u0000${item.id ?? `text:${item.text}`}`;
	const was = new Map<string, boolean>();
	for (const item of before.items) if (!item.removed) was.set(key(item), item.checked);
	const flipped = new Set<CriteriaSection>();
	for (const item of after.items) {
		if (item.removed) continue;
		const previous = was.get(key(item));
		if (previous === undefined ? item.checked : previous !== item.checked)
			flipped.add(item.section);
	}
	return CRITERIA_SECTIONS.filter((section) => flipped.has(section));
}

/** Whether the body after a plan reads back with exactly the change asked: a safety net before anything is written. */
export function planHolds(after: ReadCriteria, ask: CriteriaAsk, plan: CriteriaPlan): boolean {
	return plan.changed.every((id) => {
		const held = after.items.filter((item) => item.section === ask.section && item.id === id);
		const item = held[0];
		if (held.length !== 1 || item === undefined) return false;
		if (ask.action === "remove") return item.removed;
		return !item.removed && item.checked === (ask.action === "check");
	});
}

/** What a criteria command did, read from the body after it (or as it is, when nothing changed). */
export function criteriaEditOf(
	body: string,
	bodyLine: number,
	ask: CriteriaAsk,
	plan: CriteriaPlan,
): CriteriaEdit {
	const read = readCriteria(body);
	const pick = (ids: readonly string[]): Criterion[] =>
		ids.flatMap((id) => {
			const item = read.items.find((found) => found.section === ask.section && found.id === id);
			return item === undefined ? [] : [criterion(item, bodyLine)];
		});
	return {
		section: ask.section,
		action: ask.action,
		changed: pick(plan.changed),
		already: pick(plan.already),
		list: criteriaOf(read, bodyLine)[ask.section],
	};
}

/** The body a new issue gets (ADR 0012): its acceptance criteria, then the project's Definition of Done. */
export function newIssueBody(
	body: string,
	criteria: readonly string[],
	definitionOfDone: readonly string[],
): string {
	let next = body;
	for (const [section, texts] of [
		["acceptance_criteria", criteria],
		["definition_of_done", definitionOfDone],
	] as const) {
		if (texts.length === 0) continue;
		const plan = planAdd(readCriteria(next), section, texts);
		const applied = applyBodyLines(next, plan.lines, "\n");
		if (applied.ok) next = applied.body;
	}
	return next;
}

/**
 * The line of the code block that hides criteria added after a body (`newIssueBody`): one the body opens and never
 * closes, counted from 1 in the body. Null when every added item reads back, as when they go above the block.
 */
export function hidesAdded(body: string, after: string, added: number): number | null {
	if (readCriteria(after).items.length >= readCriteria(body).items.length + added) return null;
	return openFenceIn(body)?.line ?? null;
}
