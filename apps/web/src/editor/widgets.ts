import { type EditorView, WidgetType } from "@codemirror/view";
import type { DiagramAnswer, ImageAnswer } from "./lookups.ts";

/** What is drawn in place of hidden marks, or beside the text. Each is made from the document and keeps no state. */

const element = (tag: string, className: string, text?: string): HTMLElement => {
	const node = document.createElement(tag);
	node.className = className;
	if (text !== undefined) node.textContent = text;
	return node;
};

/** A widget a click passes through, to put the cursor in the text beside it. */
abstract class Drawn extends WidgetType {
	override ignoreEvent(): boolean {
		return false;
	}
}

export class BulletWidget extends Drawn {
	readonly depth: number;
	constructor(depth: number) {
		super();
		this.depth = depth;
	}
	override eq(other: BulletWidget): boolean {
		return other.depth === this.depth;
	}
	override toDOM(): HTMLElement {
		const bullet = element(
			"span",
			"lv-lead lv-bullet",
			["•", "◦", "▪"][(this.depth - 1) % 3] ?? "•",
		);
		bullet.setAttribute("aria-hidden", "true");
		return bullet;
	}
}

/** The number Markdown renders, which may differ from the one in the file (`1.` on every item is valid). */
export class NumberWidget extends Drawn {
	readonly text: string;
	constructor(text: string) {
		super();
		this.text = text;
	}
	override eq(other: NumberWidget): boolean {
		return other.text === this.text;
	}
	override toDOM(): HTMLElement {
		return element("span", "lv-lead lv-number", this.text);
	}
}

export class CheckboxWidget extends WidgetType {
	readonly checked: boolean;
	readonly label: string;
	readonly toggle: (view: EditorView, pos: number) => void;
	constructor(checked: boolean, label: string, toggle: (view: EditorView, pos: number) => void) {
		super();
		this.checked = checked;
		this.label = label;
		this.toggle = toggle;
	}
	override eq(other: CheckboxWidget): boolean {
		return other.checked === this.checked && other.label === this.label;
	}
	override toDOM(view: EditorView): HTMLElement {
		const lead = element("span", "lv-lead lv-task");
		const box = document.createElement("input");
		box.type = "checkbox";
		box.checked = this.checked;
		// The cursor stays in the text: Mod+Enter checks from the keyboard.
		box.tabIndex = -1;
		box.setAttribute("aria-label", this.label === "" ? "Checklist item" : this.label);
		box.addEventListener("mousedown", (event) => event.preventDefault());
		box.addEventListener("click", (event) => {
			// The text decides what the box shows, so the browser's own change is dropped.
			event.preventDefault();
			this.toggle(view, view.posAtDOM(lead));
		});
		lead.append(box);
		return lead;
	}
}

export class RuleWidget extends Drawn {
	override eq(): boolean {
		return true;
	}
	override toDOM(): HTMLElement {
		const rule = element("span", "lv-rule");
		rule.setAttribute("role", "separator");
		return rule;
	}
}

/** The language of a code block, in place of its opening fence. */
export class FenceWidget extends Drawn {
	readonly language: string;
	constructor(language: string) {
		super();
		this.language = language;
	}
	override eq(other: FenceWidget): boolean {
		return other.language === this.language;
	}
	override toDOM(): HTMLElement {
		return element("span", "lv-fence", this.language);
	}
}

export class ImageWidget extends Drawn {
	readonly alt: string;
	readonly address: string;
	readonly answer: ImageAnswer;
	constructor(alt: string, address: string, answer: ImageAnswer) {
		super();
		this.alt = alt;
		this.address = address;
		this.answer = answer;
	}
	override eq(other: ImageWidget): boolean {
		return (
			other.alt === this.alt &&
			other.address === this.address &&
			JSON.stringify(other.answer) === JSON.stringify(this.answer)
		);
	}
	override toDOM(view: EditorView): HTMLElement {
		const alt = this.alt === "" ? "Image" : this.alt;
		const { answer } = this;
		if (answer === null) {
			const waiting = element("span", "lv-image-pending");
			waiting.setAttribute("role", "img");
			waiting.setAttribute("aria-label", alt);
			return waiting;
		}
		if ("refused" in answer) return this.chip(alt, answer.refused);
		const image = document.createElement("img");
		image.className = "lv-image";
		image.alt = this.alt;
		// Its size keeps its place, so the text doesn't jump as it loads.
		image.width = answer.width;
		image.height = answer.height;
		image.decoding = "async";
		image.addEventListener("load", () => view.requestMeasure());
		image.addEventListener("error", () => {
			image.replaceWith(this.chip(alt, "Couldn't be loaded"));
			view.requestMeasure();
		});
		image.src = answer.src;
		return image;
	}
	private chip(alt: string, why: string): HTMLElement {
		const chip = element("span", "lv-noimage");
		chip.title = why;
		chip.append(
			element("span", "lv-noimage-alt", alt),
			element("span", "", why),
			element("span", "lv-noimage-path", this.address),
		);
		return chip;
	}
}

/** A diagram in place of its source, while the cursor is outside it. A click goes to the source. */
export class DiagramWidget extends Drawn {
	readonly svg: SVGElement;
	constructor(svg: SVGElement) {
		super();
		this.svg = svg;
	}
	override eq(other: DiagramWidget): boolean {
		return other.svg === this.svg;
	}
	override toDOM(): HTMLElement {
		const box = element("span", "lv-diagram");
		box.append(this.svg.cloneNode(true));
		return box;
	}
}

/** Why a diagram's source is shown and not its drawing. */
export class DiagramFailedWidget extends Drawn {
	readonly why: string;
	constructor({ failed }: Extract<DiagramAnswer, { failed: string }>) {
		super();
		this.why = failed;
	}
	override eq(other: DiagramFailedWidget): boolean {
		return other.why === this.why;
	}
	override toDOM(): HTMLElement {
		const box = element("span", "lv-diagram-failed");
		box.append(
			element("span", "lv-diagram-failed-title", "Couldn't draw this diagram"),
			element("span", "lv-diagram-failed-why", this.why),
		);
		return box;
	}
}

/** The status after an issue's or a record's ID, as a rendered body shows it. Never part of the text. */
export class StatusWidget extends Drawn {
	readonly status: string;
	constructor(status: string) {
		super();
		this.status = status;
	}
	override eq(other: StatusWidget): boolean {
		return other.status === this.status;
	}
	override toDOM(): HTMLElement {
		return element("span", "lv-status", `· ${this.status}`);
	}
}

type Box = { left: number; right: number; top: number; bottom: number };

/** Where the cursor is drawn at the start or the end of a cell's text. */
function edgeOf(cell: Element, end: boolean): Box {
	const range = cell.ownerDocument.createRange();
	range.selectNodeContents(cell);
	const rects = [...range.getClientRects()].filter(({ height }) => height > 0);
	const rect = end ? rects.at(-1) : rects[0];
	if (rect !== undefined) {
		const x = end ? rect.right : rect.left;
		return { left: x, right: x, top: rect.top, bottom: rect.bottom };
	}
	const box = cell.getBoundingClientRect();
	const style = getComputedStyle(cell);
	const left = box.left + Number.parseFloat(style.paddingLeft);
	const top = box.top + Number.parseFloat(style.paddingTop);
	return { left, right: left, top, bottom: top + Number.parseFloat(style.lineHeight) };
}

/**
 * Nothing: the pipes and the padding between a table's cells, kept out of its grid by its class. A cursor at either end
 * of it is drawn in the cell there.
 */
export class BetweenWidget extends Drawn {
	override eq(): boolean {
		return true;
	}
	override toDOM(): HTMLElement {
		return element("span", "lv-between");
	}
	override coordsAt(dom: HTMLElement, pos: number): Box | null {
		const back = pos === 0;
		const next = (from: Element): Element | null =>
			back ? from.previousElementSibling : from.nextElementSibling;
		let cell = next(dom);
		while (cell !== null && !cell.classList.contains("lv-td")) cell = next(cell);
		return cell === null ? null : edgeOf(cell, back);
	}
}

/** An empty cell with no space between its pipes, which has no text to be drawn: a box to click and write in. */
export class EmptyCellWidget extends Drawn {
	readonly role: string;
	readonly place: string;
	constructor(role: string, place: string) {
		super();
		this.role = role;
		this.place = place;
	}
	override eq(other: EmptyCellWidget): boolean {
		return other.role === this.role && other.place === this.place;
	}
	override toDOM(): HTMLElement {
		const cell = element("span", "lv-td", "\u200b");
		cell.setAttribute("role", this.role);
		cell.setAttribute("style", this.place);
		return cell;
	}
	override coordsAt(dom: HTMLElement): Box {
		return edgeOf(dom, false);
	}
}
