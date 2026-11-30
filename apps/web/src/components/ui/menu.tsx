import { Menu as BaseMenu } from "@base-ui/react/menu";
import type { ComponentProps, ReactElement } from "react";
import { cn } from "../../lib/cn.ts";

export const Menu = BaseMenu.Root;
export const MenuTrigger = BaseMenu.Trigger;

/** The floating list: fades and scales in from its trigger (150 ms in, 100 ms out). */
export function MenuContent({
	className,
	align = "start",
	sideOffset = 4,
	...props
}: ComponentProps<typeof BaseMenu.Popup> & {
	align?: "start" | "center" | "end";
	sideOffset?: number;
}): ReactElement {
	return (
		<BaseMenu.Portal>
			<BaseMenu.Positioner className="z-50 outline-none" align={align} sideOffset={sideOffset}>
				<BaseMenu.Popup
					data-slot="menu-content"
					className={cn(
						"min-w-(--anchor-width) origin-(--transform-origin) rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-popover outline-none",
						"transition-[opacity,scale,translate] duration-150 ease-out-expo data-ending-style:duration-100 data-ending-style:ease-in",
						"data-starting-style:-translate-y-1 data-starting-style:scale-[0.98] data-starting-style:opacity-0 data-ending-style:scale-[0.98] data-ending-style:opacity-0",
						className,
					)}
					{...props}
				/>
			</BaseMenu.Positioner>
		</BaseMenu.Portal>
	);
}

export function MenuItem({
	className,
	...props
}: ComponentProps<typeof BaseMenu.Item>): ReactElement {
	return (
		<BaseMenu.Item
			data-slot="menu-item"
			className={cn(
				"flex h-8 cursor-default select-none items-center gap-2 rounded-sm px-2 text-sm outline-none data-highlighted:bg-muted",
				className,
			)}
			{...props}
		/>
	);
}

export function MenuLabel({ className, ...props }: ComponentProps<"div">): ReactElement {
	return (
		<div
			className={cn("px-2 pt-1.5 pb-1 font-medium text-muted-foreground text-xs", className)}
			{...props}
		/>
	);
}
