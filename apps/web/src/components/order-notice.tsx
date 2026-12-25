import { AlertTriangle, X } from "lucide-react";
import type { ReactElement } from "react";

/** Why a move didn't land (SHIP-289.3): the list is back in the stored order. */
export function OrderNotice({
	message,
	onDismiss,
}: {
	message: string;
	onDismiss: () => void;
}): ReactElement {
	return (
		<div
			role="alert"
			data-order-notice=""
			className="mx-4 mt-2 flex items-start gap-2 rounded-sm border px-2.5 py-2 text-[13px] animate-in fade-in [animation-duration:150ms]"
		>
			<AlertTriangle
				className="mt-0.5 size-3.5 shrink-0 text-destructive"
				strokeWidth={1.5}
				aria-hidden="true"
			/>
			<span className="min-w-0 flex-1">{message}</span>
			<button
				type="button"
				onClick={onDismiss}
				aria-label="Dismiss"
				className="rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2 focus-visible:outline-solid"
			>
				<X className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
			</button>
		</div>
	);
}
