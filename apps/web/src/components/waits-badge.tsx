import type { IssueListItem } from "@shipfr/contracts";
import { Hourglass } from "lucide-react";
import type { ReactElement } from "react";
import { waitsText } from "../issues.ts";

/**
 * The list's and the board's mark of an issue that waits on others (SHIP-433.3), beside its title: the one it waits on, or
 * how many, with every ID on hover. Quieter than Blocked: nobody has to act on it here.
 */
export function WaitsBadge({ waits }: { waits: IssueListItem["waits_on"] }): ReactElement | null {
	const said = waitsText(waits);
	if (said === null) return null;
	return (
		<span
			data-waits-badge=""
			title={said.all}
			className="inline-flex shrink-0 items-center gap-1 rounded-sm border px-1.5 text-muted-foreground text-xs leading-5"
		>
			<Hourglass className="size-3 shrink-0" strokeWidth={1.5} aria-hidden="true" />
			{said.text}
		</span>
	);
}
