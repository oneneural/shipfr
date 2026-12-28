import { Dialog } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import { type ReactElement, type ReactNode, useEffect, useRef, useState } from "react";
import {
	SHORTCUT_GROUP_LABEL,
	SHORTCUTS,
	type Shortcut,
	type ShortcutEntry,
	type ShortcutGroup,
	shortcutEntry,
	shortcutSteps,
	shortcutWords,
} from "../commands.ts";
import { whenKnown } from "../connection.ts";
import type { EditorShortcut } from "../editor/shortcuts.ts";
import { isPress } from "../keys.ts";
import { cn } from "../lib/cn.ts";
import { reference, useShortcuts } from "../shortcuts.ts";
import { Kbd } from "./ui/kbd.tsx";

const mac = (): boolean => /Mac|iPhone|iPad/.test(navigator.platform);

const GROUPS: readonly ShortcutGroup[] = ["general", "go", "issue", "list"];

/**
 * The shortcut reference (SHIP-299.2): every entry of the map, by group, with its keys as chips. `?` opens it, as do
 * the sidebar's Keyboard shortcuts and the palette's command; Esc or `?` closes it, and focus goes back where it was.
 */
export function ShortcutReference(): ReactElement {
	const open = reference.use();
	const returnTo = useRef<Element | null>(null);
	/** Where focus starts: the list itself, so ↑ ↓ and Page Down scroll it. */
	const body = useRef<HTMLDivElement>(null);
	useShortcuts({
		reference: () => {
			reference.set(true);
			return true;
		},
	});
	// `?` again closes it, while it is open (the map's keys are off behind a dialog), also before focus moved into it.
	useEffect(() => {
		if (!open) return;
		const onKey = (event: KeyboardEvent): void => {
			if (!isPress(shortcutEntry("reference"), event)) return;
			event.preventDefault();
			reference.set(false);
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [open]);
	// Where focus was as it opens, given back as it closes.
	useEffect(() => {
		if (open) {
			// Opened from a menu, focus is still on its item, which goes with the menu: give it back to the menu's trigger.
			const from = document.activeElement;
			const trigger = from?.closest('[role="menu"]')?.getAttribute("aria-labelledby");
			returnTo.current = (trigger ? document.getElementById(trigger) : null) ?? from;
			return;
		}
		const back = returnTo.current;
		returnTo.current = null;
		if (back instanceof HTMLElement && back.isConnected && back !== document.body) {
			back.focus({ preventScroll: true });
		}
	}, [open]);
	const onMac = mac();
	// The document editor's own keys come with the editor's files: the first load doesn't carry them.
	const [writing, setWriting] = useState<readonly EditorShortcut[] | "failed">([]);
	useEffect(() => {
		if (!open) return;
		whenKnown()
			.then(() => import("../editor/shortcuts.ts"))
			.then(
				({ EDITOR_SHORTCUTS }) => setWriting(EDITOR_SHORTCUTS),
				() => setWriting("failed"),
			);
	}, [open]);
	return (
		<Dialog.Root open={open} onOpenChange={(next) => reference.set(next)}>
			<Dialog.Portal>
				<Dialog.Backdrop className="fixed inset-0 z-50 bg-black/20 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0" />
				<Dialog.Popup
					data-shortcut-reference=""
					initialFocus={body}
					finalFocus={false}
					className={cn(
						"fixed top-[10vh] left-1/2 z-50 flex max-h-[80vh] w-[46rem] max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-col overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground text-sm shadow-popover outline-none",
						"transition-[opacity,scale] duration-150 ease-out-expo data-ending-style:duration-100 data-ending-style:ease-in",
						"data-ending-style:scale-[0.98] data-starting-style:scale-[0.98] data-ending-style:opacity-0 data-starting-style:opacity-0",
					)}
				>
					<div className="flex h-12 shrink-0 items-center gap-3 border-b px-5">
						<Dialog.Title className="flex-1 font-medium text-sm">Keyboard shortcuts</Dialog.Title>
						<Dialog.Close
							aria-label="Close (Escape)"
							className="flex size-7 items-center justify-center rounded-sm text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
						>
							<X className="size-4" strokeWidth={1.5} aria-hidden="true" />
						</Dialog.Close>
					</div>
					<Dialog.Description className="sr-only">
						Every shortcut, by group. Single keys never act while typing in a field, a menu or a
						dialog.
					</Dialog.Description>
					{/* In the tab order, so the keyboard can scroll it when the window is short (WCAG 2.1.1). */}
					<div
						ref={body}
						// biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region the keyboard must reach.
						tabIndex={0}
						className="grid min-h-0 flex-1 grid-cols-2 gap-x-8 gap-y-5 overflow-y-auto px-5 py-4 outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring max-sm:grid-cols-1"
					>
						{GROUPS.map((group) => (
							<Group
								key={group}
								id={group}
								label={SHORTCUT_GROUP_LABEL[group]}
								entries={SHORTCUTS.filter((entry) => entry.group === group)}
								mac={onMac}
								className={cn(group === "list" && "row-span-2")}
							/>
						))}
						<Group
							id="editor"
							label="Writing in a document"
							entries={writing === "failed" ? [] : writing}
							mac={onMac}
							className="col-span-full"
							columns
						>
							{writing === "failed"
								? "The editor's shortcuts couldn't be loaded. Reload the page to see them."
								: `${onMac ? "⌘K" : "Ctrl K"} is a link's while text is selected or the cursor is in a link, and the command palette's everywhere else.`}
						</Group>
					</div>
					<p className="shrink-0 border-t px-5 py-2.5 text-muted-foreground text-xs">
						J and K also go on from an open issue, through the list you came from. S, P, A and O act
						on the open issue (page or pane), else the selected one. In an issue, Enter adds a
						criterion and {onMac ? "⌘↵" : "Ctrl ↵"} sends a comment or a note. Single keys never act
						while you type in a field, a menu or a dialog. G chords take the second key within a
						second.
					</p>
				</Dialog.Popup>
			</Dialog.Portal>
		</Dialog.Root>
	);
}

/** One group of the reference: its name, its entries with their keys, and a line about them. */
function Group({
	id,
	label,
	entries,
	mac: onMac,
	className,
	columns = false,
	children,
}: {
	id: string;
	label: string;
	entries: readonly (Pick<EditorShortcut, "id" | "title" | "keys"> &
		Pick<ShortcutEntry, "listed">)[];
	mac: boolean;
	className?: string;
	/** Its entries in the dialog's two columns. */
	columns?: boolean;
	children?: ReactNode;
}): ReactElement {
	return (
		<section
			aria-labelledby={`shortcuts-${id}`}
			data-shortcut-group={id}
			{...(className === undefined ? {} : { className })}
		>
			<h3 id={`shortcuts-${id}`} className="mb-1 font-medium text-muted-foreground text-xs">
				{label}
			</h3>
			<dl className={cn("flex flex-col", columns && "block gap-x-8 sm:columns-2")}>
				{entries.map((entry) => (
					<div
						key={entry.id}
						data-shortcut-entry={entry.id}
						className="flex min-h-8 break-inside-avoid items-center gap-3 border-b border-border/60 last:border-b-0"
					>
						<dt className="min-w-0 flex-1 truncate">{entry.title}</dt>
						<dd className="flex shrink-0 items-center gap-1.5 text-muted-foreground text-xs">
							{entry.keys.slice(0, entry.listed).map((shortcut, index) => (
								// biome-ignore lint/suspicious/noArrayIndexKey: an entry's keys never move.
								<span key={index} className="flex items-center gap-1.5">
									{index === 0 ? null : <span>or</span>}
									<Keys shortcut={shortcut} mac={onMac} />
								</span>
							))}
							{entry.listed === undefined ? null : <span>…</span>}
						</dd>
					</div>
				))}
			</dl>
			{children === undefined ? null : (
				<p className="mt-2 text-muted-foreground text-xs">{children}</p>
			)}
		</section>
	);
}

/** A shortcut as chips, one per step, with "then" between a chord's steps and the words for screen readers. */
function Keys({ shortcut, mac: onMac }: { shortcut: Shortcut; mac: boolean }): ReactElement {
	const words = shortcutWords(shortcut, onMac);
	return (
		<span data-shortcut={words} className="flex items-center gap-1">
			<span className="sr-only">{words}</span>
			{shortcutSteps(shortcut, onMac).map((step, index) => (
				// biome-ignore lint/suspicious/noArrayIndexKey: a shortcut's steps never move.
				<span key={index} className="flex items-center gap-1" aria-hidden="true">
					{index === 0 ? null : <span>then</span>}
					<Kbd>{step}</Kbd>
				</span>
			))}
		</span>
	);
}
