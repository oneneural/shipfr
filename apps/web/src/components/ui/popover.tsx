import { Popover as BasePopover } from "@base-ui/react/popover";
import type { ComponentProps, ReactElement } from "react";
import { cn } from "../../lib/cn.ts";

export const Popover = BasePopover.Root;
export const PopoverTrigger = BasePopover.Trigger;
export const PopoverTitle = BasePopover.Title;

/** A floating panel from its trigger: fades and scales in, 4 px towards where it opens (150 ms in, 100 ms out). */
export function PopoverContent({
	className,
	side = "bottom",
	align = "start",
	sideOffset = 6,
	...props
}: ComponentProps<typeof BasePopover.Popup> & {
	side?: "top" | "bottom";
	align?: "start" | "center" | "end";
	sideOffset?: number;
}): ReactElement {
	return (
		<BasePopover.Portal>
			<BasePopover.Positioner
				className="z-50 outline-none"
				side={side}
				align={align}
				sideOffset={sideOffset}
			>
				<BasePopover.Popup
					data-slot="popover-content"
					className={cn(
						"origin-(--transform-origin) rounded-md border border-border bg-popover p-3 text-popover-foreground text-sm shadow-popover outline-none",
						"transition-[opacity,scale,translate] duration-150 ease-out-expo data-ending-style:duration-100 data-ending-style:ease-in",
						"data-starting-style:-translate-y-1 data-[side=top]:data-starting-style:translate-y-1 data-starting-style:scale-[0.98] data-starting-style:opacity-0 data-ending-style:scale-[0.98] data-ending-style:opacity-0",
						className,
					)}
					{...props}
				/>
			</BasePopover.Positioner>
		</BasePopover.Portal>
	);
}
