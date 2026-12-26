import { Ellipsis } from "lucide-react";
import { type ReactElement, useState } from "react";
import { chooseIssueView } from "../issue-view.ts";
import { copyText } from "../lib/copy.ts";
import { Kbd } from "./ui/kbd.tsx";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "./ui/menu.tsx";

/** The rest of what an issue's page does: copy how it is named, go back, and show issues beside the list. */
export function IssueMenu({
	name,
	id,
	file,
	backText,
	onBack,
}: {
	/** What the issue goes by, for the button's name. */
	name: string;
	id: string | null;
	/** Its file, relative to the project; null until it is read. */
	file: string | null;
	backText: string;
	onBack: () => void;
}): ReactElement {
	return (
		<Menu>
			<MenuTrigger
				data-issue-menu=""
				aria-label={`More for ${name}`}
				className="flex size-7 items-center justify-center rounded-sm text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-solid data-popup-open:bg-muted"
			>
				<Ellipsis className="size-4" strokeWidth={1.5} aria-hidden="true" />
			</MenuTrigger>
			<MenuContent align="end" className="min-w-56">
				{id === null ? null : <CopyItem what="ID" text={() => id} />}
				<CopyItem what="link" text={() => window.location.href} />
				{file === null ? null : <CopyItem what="file path" text={() => file} />}
				<MenuSeparator />
				<MenuItem data-issue-back="" onClick={onBack}>
					<span className="flex-1">{backText}</span>
					<Kbd>Esc</Kbd>
				</MenuItem>
				<MenuItem data-issue-beside="" onClick={() => chooseIssueView("pane")}>
					Show issues beside the list
				</MenuItem>
			</MenuContent>
		</Menu>
	);
}

/** Copies and says so in its own place, so the menu stays open. */
function CopyItem({ what, text }: { what: string; text: () => string }): ReactElement {
	const [said, setSaid] = useState<string | null>(null);
	return (
		<MenuItem
			data-issue-copy={what}
			closeOnClick={false}
			onClick={() =>
				void copyText(text()).then((copied) =>
					setSaid(
						copied ? `Copied the ${what}` : `Your browser didn't let ShipFR copy the ${what}`,
					),
				)
			}
		>
			<span role="status">{said ?? `Copy the ${what}`}</span>
		</MenuItem>
	);
}
