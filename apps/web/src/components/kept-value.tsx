import type { MouseEvent, ReactElement } from "react";
import { isAway } from "../connection.ts";
import { typedIn, useUnsaved } from "../unsaved.ts";
import { Button } from "./ui/button.tsx";

/**
 * In the notice of a refused edit that can land as it is, such as one whose service couldn't check who calls
 * (ADR 0033): what the person gave, held as unsaved text is, and Try again, which gives focus back to the property.
 */
export function KeptValue({
	what,
	text,
	sending = false,
	onTryAgain,
}: {
	/** What it is a value of: "Due date". */
	what: string;
	text: string;
	/** It is on its way again. */
	sending?: boolean | undefined;
	onTryAgain: () => void;
}): ReactElement {
	useUnsaved(typedIn(what, text));
	return (
		<span className="flex flex-col items-start gap-2">
			<span className="wrap-anywhere" data-kept="">
				<span className="block text-muted-foreground">Yours:</span>
				{text}
			</span>
			<Button
				size="sm"
				variant="outline"
				data-try-again=""
				disabled={sending}
				onClick={(event: MouseEvent<HTMLElement>) => {
					// It waits here while no service would get it.
					if (isAway()) return;
					const line = event.currentTarget.closest("[data-property]");
					onTryAgain();
					line?.querySelector<HTMLElement>("[data-edit], [data-link-add]")?.focus();
				}}
			>
				Try again
			</Button>
		</span>
	);
}
