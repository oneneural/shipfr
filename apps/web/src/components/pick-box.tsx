import type { ReactElement } from "react";
import { cn } from "../lib/cn.ts";

/**
 * A row's or card's box for a bulk edit (ADR 0031, SHIP-337.10): it shows on hover and whenever anything is picked,
 * and a click picks the issue, with Shift from the anchor. It stays out of the Tab order and never takes focus, so the
 * row keeps it: from the keyboard, X picks the focused row.
 */
export function PickBox({
	label,
	checked,
	shown,
	onPick,
	className,
}: {
	/** What the issue goes by: its ID, else its title. */
	label: string;
	checked: boolean;
	/** Shown even without hover: something is picked. */
	shown: boolean;
	onPick: (range: boolean) => void;
	className?: string;
}): ReactElement {
	return (
		<input
			type="checkbox"
			tabIndex={-1}
			aria-label={`Select ${label}`}
			data-pick=""
			checked={checked}
			// Focus stays on the row, and the press starts no drag of it.
			onMouseDown={(event) => event.preventDefault()}
			onPointerDown={(event) => event.stopPropagation()}
			onClick={(event) => {
				event.stopPropagation();
				onPick(event.shiftKey);
			}}
			onChange={() => {}}
			className={cn(
				"absolute z-10 size-3.5 cursor-pointer accent-primary transition-opacity duration-100 ease-out",
				checked || shown
					? "opacity-100"
					: "opacity-0 group-hover/pick:opacity-100 group-focus-within/pick:opacity-100",
				className,
			)}
		/>
	);
}
