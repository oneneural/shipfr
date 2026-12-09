import { useQuery } from "@tanstack/react-query";
import { BookOpen, CircleHelp, Keyboard, MessageSquare } from "lucide-react";
import type { ReactElement } from "react";
import { serviceStatusQuery } from "../api.ts";
import { shortcutOf, shortcutSteps } from "../commands.ts";
import { DOCS_HREF, feedbackHref } from "../feedback.ts";
import { reference } from "../shortcuts.ts";
import { railTooltip } from "../sidebar-state.ts";
import { Kbd } from "./ui/kbd.tsx";
import { Menu, MenuContent, MenuItem, MenuLinkItem, MenuTrigger } from "./ui/menu.tsx";
import { Tooltip } from "./ui/tooltip.tsx";

const mac = (): boolean => /Mac|iPhone|iPad/.test(navigator.platform);

/** A shortcut's keys as `aria-keyshortcuts` writes them, as the sidebar's rows give them: "Shift+?". */
function ariaKeys(shortcut: ReturnType<typeof shortcutOf>): string | undefined {
	if (shortcut === null) return undefined;
	const key = (each: string): string => (each === "Mod" ? (mac() ? "Meta" : "Control") : each);
	return shortcut.map((step) => step.map(key).join("+")).join(" ");
}

/**
 * Help, at the foot of the sidebar (SHIP-366): the keyboard shortcuts, as `?` opens them (SHIP-299.2), the docs, and
 * Send feedback, GitHub's bug report form with the version filled in, as `shipfr feedback` opens it. Both links open in
 * a new tab with no referrer, so this page's address (a project's name, this machine's port) never goes with them.
 */
export function HelpMenu({ collapsed }: { collapsed: boolean }): ReactElement {
	const { data: status } = useQuery(serviceStatusQuery);
	const keys = shortcutOf("reference");
	return (
		<Menu>
			{/* The label shows beside the icon except in the icon rail, so the tooltip is for the rail only. */}
			<Tooltip content="Help" className={railTooltip(collapsed)}>
				<MenuTrigger
					data-help-menu=""
					aria-label="Help"
					className="flex h-7 w-full items-center gap-2 rounded-sm px-2 text-muted-foreground text-xs outline-none transition-colors duration-100 ease-out hover:bg-muted/70 hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring focus-visible:outline-offset-2 data-popup-open:bg-muted data-popup-open:text-foreground rail:justify-center"
				>
					<CircleHelp className="size-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
					<span className="flex-1 text-left rail:hidden">Help</span>
				</MenuTrigger>
			</Tooltip>
			<MenuContent side="top" className="min-w-52">
				<MenuItem
					data-open-shortcuts=""
					aria-keyshortcuts={ariaKeys(keys)}
					onClick={() => reference.set(true)}
				>
					<Keyboard className="size-4 text-muted-foreground" strokeWidth={1.5} aria-hidden="true" />
					<span className="flex-1">Keyboard shortcuts</span>
					{keys === null ? null : (
						<Kbd aria-hidden="true">{shortcutSteps(keys, mac()).join(" ")}</Kbd>
					)}
				</MenuItem>
				<MenuLinkItem
					data-help-docs=""
					href={DOCS_HREF}
					target="_blank"
					rel="noopener noreferrer"
					closeOnClick
				>
					<BookOpen className="size-4 text-muted-foreground" strokeWidth={1.5} aria-hidden="true" />
					Docs
				</MenuLinkItem>
				<MenuLinkItem
					data-send-feedback=""
					href={feedbackHref(status?.version)}
					target="_blank"
					rel="noopener noreferrer"
					closeOnClick
				>
					<MessageSquare
						className="size-4 text-muted-foreground"
						strokeWidth={1.5}
						aria-hidden="true"
					/>
					Send feedback
				</MenuLinkItem>
			</MenuContent>
		</Menu>
	);
}
