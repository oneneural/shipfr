import { Pencil } from "lucide-react";
import { type ReactElement, type RefObject, useCallback, useEffect, useRef, useState } from "react";
import type { Shown } from "../screens/issue-detail.tsx";
import { keepFocus, useShortcuts } from "../shortcuts.ts";
import { placeInSource } from "../text-place.ts";
import { AddLine } from "./add-line.tsx";
import { DESCRIPTION, PartEditor, type PartEditorProps } from "./part-editor.tsx";
import { Button } from "./ui/button.tsx";
import { Kbd } from "./ui/kbd.tsx";

type FullShown = Extract<Shown, { kind: "full" }>;

/** Editing an issue's description where it stands (SHIP-427): whether it is open, and what starts it. */
export interface DescriptionEditing {
	/** Open, with where the cursor starts in the text; null while the description is read. */
	readonly open: { readonly at: number } | null;
	/** Whether it may be edited now: a whole read of a valid file in a project that is written. */
	readonly can: boolean;
	readonly start: (at?: number) => void;
	readonly close: () => void;
	/**
	 * The issue as it was read last, while the editor is open: an issue that is gone, or a service that stopped, never
	 * takes the text off the page.
	 */
	readonly kept: FullShown | null;
}

/** The page's and the pane's one description: E, the button and a click in the text all start it here. */
export function useDescriptionEditing(shown: Shown | null, editable: boolean): DescriptionEditing {
	const [open, setOpen] = useState<{ readonly at: number } | null>(null);
	const full = shown?.kind === "full" ? shown : null;
	const last = useRef(full);
	if (full !== null) last.current = full;
	const can = editable && full !== null && full.issue.body !== null;
	const start = useCallback((at = 0): void => setOpen((now) => now ?? { at }), []);
	const close = useCallback((): void => setOpen(null), []);
	useShortcuts({
		"text.edit": () => {
			if (!can || open !== null) return false;
			start();
			return true;
		},
	});
	// Reading goes on from the description, so the next key and a screen reader start there.
	const was = useRef(open);
	useEffect(() => {
		if (was.current !== null && open === null) {
			document.getElementById("description")?.focus({ preventScroll: true });
			keepFocus();
		}
		was.current = open;
	}, [open]);
	return { open, can, start, close, kept: open === null ? null : last.current };
}

/** Edit, at the end of the title's row, with its key; only its icon where there is no room. */
export function EditDescriptionButton({
	description,
}: {
	description: DescriptionEditing;
}): ReactElement | null {
	if (!description.can || description.open !== null) return null;
	return (
		<Button
			size="sm"
			variant="ghost"
			data-description-edit=""
			aria-keyshortcuts="E"
			onClick={() => description.start()}
			className="shrink-0 gap-2 max-sm:px-1.5"
		>
			<Pencil className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
			<span className="max-sm:sr-only">
				Edit<span className="sr-only"> the description</span>
			</span>
			<Kbd aria-hidden="true" className="max-sm:hidden">
				E
			</Kbd>
		</Button>
	);
}

/** The place to start where an issue has no description. */
export function AddDescription({ onStart }: { onStart: () => void }): ReactElement {
	return (
		<AddLine data-description-add="" onClick={onStart} className="self-start">
			Add a description
		</AddLine>
	);
}

/** What takes a click itself: a link, a box, a button, a fold, a picture or a diagram, and an ID the page explains. */
const OWN_CLICK =
	"a, button, input, label, select, textarea, summary, img, svg, figure, [role=img], [role=button], [data-diagram], [data-issue-ref], [data-record-ref], [data-wiki-broken], [data-image-chip]";

/** Two clicks this close are one double click, which selects a word; a press this long is a phone's selection. */
const DOUBLE_MS = 250;
const LONG_MS = 450;
/** How far the pointer moves before a press is a drag. */
const DRAG_PX = 4;

const selecting = (): boolean => window.getSelection()?.isCollapsed === false;

/** What is drawn in `root` before the point clicked, without what the page adds for a screen reader. */
function drawnBefore(root: HTMLElement, x: number, y: number): string {
	const caret = document.caretPositionFromPoint?.(x, y);
	const older = caret === undefined ? document.caretRangeFromPoint?.(x, y) : null;
	const node = caret?.offsetNode ?? older?.startContainer;
	if (node === undefined || !root.contains(node)) return "";
	const range = document.createRange();
	range.setStart(root, 0);
	range.setEnd(node, caret?.offset ?? older?.startOffset ?? 0);
	const drawn = range.cloneContents();
	for (const added of drawn.querySelectorAll(".sr-only, button, svg")) added.remove();
	// Two blocks stand apart in the source, and their words here would run together.
	for (const block of drawn.querySelectorAll("p, li, h1, h2, h3, h4, h5, h6, pre, td, th"))
		block.append("\n");
	return (drawn.textContent ?? "").replace(/\n$/, "");
}

/**
 * Starts editing at the word clicked, on a plain click in the text only: never on something that takes the click
 * itself, nor on a double click, a drag, a long press or a click that ends a selection.
 */
export function useClickToEdit(
	root: RefObject<HTMLElement | null>,
	source: string,
	start: ((at: number) => void) | null,
): void {
	const latest = useRef({ source, start });
	latest.current = { source, start };
	const on = start !== null;
	useEffect(() => {
		const element = root.current;
		if (element === null || !on) return;
		let pressed: { x: number; y: number; at: number; selected: boolean } | null = null;
		let waiting = 0;
		const down = (event: PointerEvent): void => {
			window.clearTimeout(waiting);
			const { clientX: x, clientY: y, timeStamp: at } = event;
			pressed = { x, y, at, selected: selecting() };
		};
		const click = (event: MouseEvent): void => {
			const from = pressed;
			pressed = null;
			window.clearTimeout(waiting);
			const { target, clientX: x, clientY: y } = event;
			if (from === null || event.button !== 0 || event.detail !== 1 || event.defaultPrevented)
				return;
			if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
			if (from.selected || event.timeStamp - from.at > LONG_MS) return;
			if (Math.hypot(x - from.x, y - from.y) > DRAG_PX) return;
			if (!(target instanceof Element) || target.closest(OWN_CLICK) !== null) return;
			const at = placeInSource(latest.current.source, drawnBefore(element, x, y));
			waiting = window.setTimeout(() => {
				if (!selecting()) latest.current.start?.(at);
			}, DOUBLE_MS);
		};
		element.addEventListener("pointerdown", down);
		element.addEventListener("click", click);
		return () => {
			window.clearTimeout(waiting);
			element.removeEventListener("pointerdown", down);
			element.removeEventListener("click", click);
		};
	}, [root, on]);
}

/**
 * The description in the documents' editor, where it stands (SHIP-427, decision-97's mockup): the text keeps its place
 * and size in the shared box (`PartEditor`).
 */
export function DescriptionEditor({
	description,
	...issue
}: Omit<PartEditorProps, "part" | "at" | "onClose" | "className" | "notice"> & {
	description: DescriptionEditing;
}): ReactElement {
	return (
		<PartEditor
			{...issue}
			part={DESCRIPTION}
			at={description.open?.at ?? 0}
			onClose={description.close}
			className="-mx-[17px] -my-[13px] max-sm:-mx-3"
		/>
	);
}
