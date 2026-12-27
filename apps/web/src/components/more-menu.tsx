import { MoreHorizontal } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { Button } from "./ui/button.tsx";
import { Menu, MenuContent, MenuTrigger } from "./ui/menu.tsx";

/**
 * The issue list's "..." menu (SHIP-433.3), only in a header under 560 px: what its toolbar shows on wider ones and has
 * no room for there. Its trigger says when a saved view has changes that aren't saved, as Save changes does elsewhere.
 */
export function MoreMenu({
	unsaved = false,
	children,
}: {
	unsaved?: boolean;
	children: ReactNode;
}): ReactElement {
	return (
		<Menu>
			<MenuTrigger
				render={
					<Button
						size="icon"
						variant="ghost"
						aria-label={unsaved ? "More options, the view has unsaved changes" : "More options"}
						data-more-menu=""
						className="relative hidden @max-[560px]/header:inline-flex"
					/>
				}
			>
				<MoreHorizontal aria-hidden="true" strokeWidth={1.5} />
				{unsaved ? (
					<span
						data-view-unsaved=""
						aria-hidden="true"
						className="absolute top-1 right-1 size-1.5 rounded-full bg-status-progress"
					/>
				) : null}
			</MenuTrigger>
			<MenuContent
				align="end"
				data-more-content=""
				className="max-h-(--available-height) min-w-56 overflow-y-auto"
			>
				{children}
			</MenuContent>
		</Menu>
	);
}
