import { type AnyRouter, useRouter } from "@tanstack/react-router";
import { type RefObject, useCallback, useLayoutEffect, useRef, useState } from "react";
import { ListPlace } from "./list-place.ts";
import { keepFocus, useShortcuts } from "./shortcuts.ts";

// J, K and Enter in every list (SHIP-433.3): the one hook behind them. A list gives its rows' keys in the order shown and
// spreads `row(key)` on each row; the rules are `list-place.ts`, and the keys come from the shortcut map, so none fires
// while the person types or a menu or dialog is open.

/** What a row spreads on its link, or on the element that holds its link. */
export interface RowProps {
	readonly ref: (element: HTMLElement | null) => void;
	readonly onFocus: () => void;
	/** Set on the selected row: its look (`data-selected:item-highlight`), and Enter's way to the list. */
	readonly "data-selected": "" | undefined;
}

export interface ListKeysOptions {
	/** The page the selection is kept for, so going back to it finds the same row. Not with `held`. */
	readonly page?: string;
	/** The rows' keys, in the order shown: only rows that open something. */
	readonly keys: readonly string[];
	/** The arrows, Home and End move the selection too. Left out, they scroll the page. */
	readonly arrows?: boolean;
	/** The first row counts as selected until another is. */
	readonly first?: boolean;
	/** What the person chose the rows by (a filter, a layout), in text: rows gone by it leave the selection alone. */
	readonly shownBy?: string;
	/** The row to start from while none is selected: the one the page shows open. */
	readonly start?: string | null;
	/**
	 * Opens the selected row; false leaves Enter to the browser. Left out, the row is pressed: the link or button it is,
	 * or the link in it marked `data-row-open`.
	 */
	readonly open?: (key: string, event: KeyboardEvent) => boolean;
	/** Asked before a key moves or opens: true or false answers for the list (a page over it), null goes on. */
	readonly before?: (event: KeyboardEvent) => boolean | null;
	/** A list that keeps its own selection, draws its rows in steps or has a board: the issue list. */
	readonly held?: {
		readonly selected: string | null;
		readonly select: (key: string) => void;
		readonly focus: (key: string) => void;
		readonly rows: RefObject<Map<string, HTMLElement>>;
		/** Whether a live update may move the selection now: not while an issue is open. */
		readonly follows: boolean;
		/** The row a key goes to, when it isn't simply the next (a board); null for none. */
		readonly step?: ((event: KeyboardEvent) => string | null) | undefined;
	};
}

/** The look of a selected row, on the element `row` is spread on. */
export const SELECTED_ROW = "data-selected:item-highlight data-selected:hover:bg-muted";

/** The same on a card with controls of its own, which keep their look. */
export const SELECTED_CARD = "data-selected:item-highlight";

/** The same on an element that holds the row's link, such as an entry with several links. */
export const HOLDS_SELECTED = "has-data-selected:item-highlight";

/** The selection each page left, by its key, so coming back selects the same row. */
const remembered = new Map<string, string>();

/** The selection over a page's rows, and the keys that move and open it. */
export function useListKeys(options: ListKeysOptions): {
	readonly selected: string | null;
	/** The one row Tab reaches, in a list that has one: the selected, else the first. */
	readonly tabbable: string | null;
	readonly row: (key: string) => RowProps;
	/** `row`'s ref alone, with one identity for good: for rows that are memoised. */
	readonly rowRef: (key: string, element: HTMLElement | null) => void;
} {
	const { page = "", keys, first = false, shownBy = "", held } = options;
	const router = useRouter();
	const [own, setOwn] = useState(() => ({ page, selected: remembered.get(page) ?? null }));
	const place = useRef<ListPlace>(null);
	place.current ??= new ListPlace(held === undefined ? own.selected : held.selected);
	const restored = useRef(false);
	if (held === undefined && own.page !== page) {
		// Another page of the same screen (another project's list): its own rows and place.
		const selected = remembered.get(page) ?? null;
		place.current = new ListPlace(selected);
		restored.current = false;
		setOwn({ page, selected });
	}
	const list = place.current;
	const mine = useRef(new Map<string, HTMLElement>());
	const rows = held?.rows ?? mine;
	const latest = useRef(options);
	latest.current = options;

	const kept = held === undefined ? list.selected : held.selected;
	const selected = kept ?? (first ? (keys[0] ?? null) : null);

	const show = (key: string): void => {
		const to = latest.current.held;
		if (to !== undefined) {
			to.select(key);
			return;
		}
		remembered.set(page, key);
		setOwn({ page, selected: key });
	};
	const focus = (key: string): void => {
		const to = latest.current.held;
		if (to !== undefined) {
			to.focus(key);
			return;
		}
		const row = rows.current.get(key);
		row?.focus({ preventScroll: true });
		row?.scrollIntoView({ block: "nearest" });
	};

	/** The row that had focus, itself or in it, as it left the page: Chrome sends no event for that. */
	const lost = useRef<string | null>(null);
	const rowRef = useCallback(
		(key: string, element: HTMLElement | null): void => {
			if (element !== null) {
				rows.current.set(key, element);
				if (lost.current === key) lost.current = null;
				return;
			}
			if (rows.current.get(key)?.contains(document.activeElement) === true) lost.current = key;
			rows.current.delete(key);
		},
		[rows],
	);

	// The rows changed: the selection follows its row, or goes to the next when a live update took it, with focus when it
	// was there. Before paint, so no frame shows a list without its selection.
	useLayoutEffect(() => {
		if (held !== undefined && held.selected !== list.selected) list.select(held.selected);
		const before = list.selected;
		if (held?.follows === false) {
			// The rows are known, and nothing moves.
			list.show(keys, `${shownBy} held`, performance.now());
			lost.current = null;
			return;
		}
		const next = list.show(keys, shownBy, performance.now());
		if (next !== null) {
			show(next);
			if (lost.current === before && onPage()) focus(next);
		}
		lost.current = null;
	});

	// Back on the page: the row left selected takes focus again when focus fell to the page.
	useLayoutEffect(() => {
		if (held !== undefined || restored.current || kept === null || !keys.includes(kept)) return;
		restored.current = true;
		if (!onPage()) return;
		const row = rows.current.get(kept);
		row?.focus({ preventScroll: true });
		row?.scrollIntoView({ block: "nearest" });
	});

	/** With nothing chosen yet, a list whose first row counts as selected starts from it. */
	const start = (): void => {
		if (list.selected !== null) return;
		const { start: at = null, first: fromFirst, keys: all } = latest.current;
		if (at !== null && all.includes(at)) list.select(at);
		else if (fromFirst === true) list.select(all[0] ?? null);
	};
	const move = (event: KeyboardEvent): boolean => {
		const now = latest.current;
		const said = now.before?.(event) ?? null;
		if (said !== null) return said;
		if (now.arrows !== true && !/^[jk]$/i.test(event.key)) return false;
		start();
		const step = now.held?.step;
		const key = step === undefined ? list.step(event.key) : step(event);
		if (key === null) return false;
		list.select(key);
		show(key);
		focus(key);
		return true;
	};
	useShortcuts({
		"list.down": move,
		"list.up": move,
		"list.first": move,
		"list.last": move,
		"list.open": (event) => {
			const now = latest.current;
			const said = now.before?.(event) ?? null;
			if (said !== null) return said;
			start();
			const at = performance.now();
			// The selection just moved by itself: the press was for the row that left, so it does nothing.
			if (list.settling(at)) return true;
			const key = list.opens(at);
			if (key === null) return false;
			return now.open === undefined ? follow(router, rows.current.get(key)) : now.open(key, event);
		},
	});

	return {
		selected,
		tabbable: selected !== null && keys.includes(selected) ? selected : (keys[0] ?? null),
		row: (key) => ({
			ref: (element) => rowRef(key, element),
			onFocus: () => {
				if (list.focused(key)) show(key);
			},
			"data-selected": key === selected ? "" : undefined,
		}),
		rowRef,
	};
}

/**
 * The keys over the issues of a planning page (a milestone, an epic, a cycle, a release): each issue's row by its file.
 * An issue with no ID and no UID has no page, so its row is passed over.
 */
export function usePlanRows(
	page: string,
	issues: readonly {
		readonly id: string | null;
		readonly uid: string | null;
		readonly file: string;
	}[],
): (issue: { readonly file: string }) => RowProps {
	const list = useListKeys({
		page,
		keys: issues.flatMap(({ id, uid, file }) => (id === null && uid === null ? [] : [file])),
	});
	return (issue) => list.row(issue.file);
}

/** Whether nothing the person chose has focus: it is on the page itself, or on the main view after a shortcut. */
function onPage(): boolean {
	const active = document.activeElement;
	return active === null || active === document.body || active.tagName === "MAIN";
}

/** Waits for the page the last followed link goes to. */
let arriving: (() => void) | null = null;

/** Follows a row's link as a click does, with what it carries, then keeps focus in the view it opens. */
function follow(router: AnyRouter, row: HTMLElement | undefined): boolean {
	const link = row?.matches("a[href], button")
		? row
		: row?.querySelector<HTMLElement>("a[data-row-open]");
	if (link === null || link === undefined) return false;
	// A folder of the tree opens in place: no page comes.
	if (!link.matches("a[href]")) {
		link.click();
		return true;
	}
	arriving?.();
	arriving = router.subscribe("onRendered", () => {
		arriving?.();
		arriving = null;
		keepFocus();
	});
	link.click();
	return true;
}
