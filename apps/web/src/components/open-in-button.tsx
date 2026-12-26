import { ExternalLink } from "lucide-react";
import type { ReactElement } from "react";
import { cn } from "../lib/cn.ts";
import { openIn } from "../shortcuts.ts";
import { Button } from "./ui/button.tsx";
import { Kbd } from "./ui/kbd.tsx";

// The buttons that open an issue's Open in menu (SHIP-418). The menu is one for the page (`open-in.tsx`), so a row's
// button is only a button. `data-open-in` holds the issue's ref: the palette finds the button to open beside by it.

interface OpenInProps {
	/** The project's ref in URLs. */
	readonly project: string;
	/** The issue's ref, as its list or URL names it. */
	readonly issue: string;
	/** What the issue goes by: its ID. */
	readonly name: string;
}

/** In an open issue's bar, on its page and in the pane. */
export function OpenInButton({ project, issue, name }: OpenInProps): ReactElement {
	return (
		<Button
			variant="outline"
			size="sm"
			data-open-in={issue}
			aria-haspopup="menu"
			aria-keyshortcuts="O"
			onClick={(event) => openIn.set({ project, issue, anchor: event.currentTarget })}
			title={`Open ${name} in a tool`}
			className="data-popup-open:bg-muted max-sm:w-7 max-sm:px-0"
		>
			<ExternalLink strokeWidth={1.5} aria-hidden="true" />
			<span className="max-sm:sr-only">
				Open in<span className="sr-only"> a tool: {name}</span>
			</span>
			<Kbd aria-hidden="true" className="max-sm:hidden">
				O
			</Kbd>
		</Button>
	);
}

/**
 * At a row's end or a card's corner: there on hover, on focus and while its menu is open, over what the row says there.
 * Only the selected row's is in the Tab order, as its link is.
 */
export function RowOpenIn({
	project,
	issue,
	name,
	tabbable,
	className,
}: OpenInProps & { readonly tabbable: boolean; readonly className?: string }): ReactElement {
	return (
		<button
			type="button"
			data-open-in={issue}
			aria-haspopup="menu"
			aria-label={`Open in a tool: ${name}`}
			title={`Open ${name} in a tool`}
			tabIndex={tabbable ? 0 : -1}
			// The press starts no drag of the row.
			onPointerDown={(event) => event.stopPropagation()}
			onClick={(event) => openIn.set({ project, issue, anchor: event.currentTarget })}
			className={cn(
				"absolute z-10 flex size-7 cursor-default items-center justify-center rounded-sm bg-muted text-muted-foreground opacity-0 outline-none transition-opacity duration-100 ease-out",
				"hover:text-foreground focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring data-popup-open:text-foreground data-popup-open:opacity-100",
				"group-hover/pick:opacity-100 group-focus-within/pick:opacity-100",
				className,
			)}
		>
			<ExternalLink className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
		</button>
	);
}

/**
 * Asks for the issue in the person's default tool (O, SHIP-420): `open-in.tsx` opens it, or the menu. False when there
 * is no button of the issue's to open the menu beside. While one is being read, another press does nothing.
 */
export function openInDefault(project: string, issue: string): boolean {
	const anchor = openInAnchor(issue);
	if (anchor === null) return false;
	if (openIn.get() !== null) return true;
	const at = document.activeElement;
	openIn.set({
		project,
		issue,
		anchor,
		byDefault: "tool",
		...(at instanceof HTMLElement && at !== document.body ? { from: at } : {}),
	});
	return true;
}

/** The button the palette and the shortcut open an issue's menu beside: the open issue's own, else its row's or card's. */
export function openInAnchor(issue: string): HTMLElement | null {
	const buttons = [...document.querySelectorAll<HTMLElement>("[data-open-in]")].filter(
		(button) => button.dataset.openIn === issue,
	);
	return (
		buttons.find((button) => button.closest("[data-open-issue]") !== null) ?? buttons[0] ?? null
	);
}
