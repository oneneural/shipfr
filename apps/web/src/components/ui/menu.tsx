import { Menu as BaseMenu } from "@base-ui/react/menu";
import { Check, ChevronRight } from "lucide-react";
import type { ComponentProps, ReactElement } from "react";
import { cn } from "../../lib/cn.ts";

export const Menu = BaseMenu.Root;
export const MenuTrigger = BaseMenu.Trigger;
export const MenuRadioGroup = BaseMenu.RadioGroup;
export const MenuSubmenu = BaseMenu.SubmenuRoot;

/** An item that opens a submenu beside it (→, Enter or hover), with a chevron. */
export function MenuSubmenuTrigger({
	className,
	children,
	...props
}: ComponentProps<typeof BaseMenu.SubmenuTrigger>): ReactElement {
	return (
		<BaseMenu.SubmenuTrigger
			data-slot="menu-submenu-trigger"
			className={cn(
				"flex h-8 cursor-default select-none items-center gap-2 rounded-sm px-2 text-sm outline-none data-highlighted:item-highlight data-popup-open:bg-muted",
				className,
			)}
			{...props}
		>
			{children}
			<ChevronRight
				className="ml-auto size-3.5 text-muted-foreground"
				strokeWidth={1.5}
				aria-hidden="true"
			/>
		</BaseMenu.SubmenuTrigger>
	);
}

/** The floating list: fades and scales in from its trigger, 4 px towards where it opens (150 ms in, 100 ms out). */
export function MenuContent({
	className,
	side = "bottom",
	align = "start",
	sideOffset = 4,
	anchor,
	...props
}: ComponentProps<typeof BaseMenu.Popup> & {
	/** For a menu with no trigger of its own: the element it opens beside. */
	anchor?: Element | null;
	/** `inline-end` for a submenu, beside its item. */
	side?: "top" | "bottom" | "inline-end";
	align?: "start" | "center" | "end";
	sideOffset?: number;
}): ReactElement {
	return (
		<BaseMenu.Portal>
			<BaseMenu.Positioner
				className="z-50 outline-none"
				side={side}
				align={align}
				sideOffset={sideOffset}
				{...(anchor === undefined ? {} : { anchor })}
			>
				<BaseMenu.Popup
					data-slot="menu-content"
					className={cn(
						"min-w-(--anchor-width) origin-(--transform-origin) rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-popover outline-none",
						"transition-[opacity,scale,translate] duration-150 ease-out-expo data-ending-style:duration-100 data-ending-style:ease-in",
						"data-starting-style:-translate-y-1 data-[side=top]:data-starting-style:translate-y-1 data-starting-style:scale-[0.98] data-starting-style:opacity-0 data-ending-style:scale-[0.98] data-ending-style:opacity-0",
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
				"flex h-8 cursor-default select-none items-center gap-2 rounded-sm px-2 text-sm outline-none data-highlighted:item-highlight",
				className,
			)}
			{...props}
		/>
	);
}

/** A link in a menu, styled as an item: an `<a>`, so it opens as a link does (a new tab with `target`). */
export function MenuLinkItem({
	className,
	...props
}: ComponentProps<typeof BaseMenu.LinkItem>): ReactElement {
	return (
		<BaseMenu.LinkItem
			data-slot="menu-item"
			className={cn(
				"flex h-8 cursor-default select-none items-center gap-2 rounded-sm px-2 text-sm outline-none data-highlighted:item-highlight",
				className,
			)}
			{...props}
		/>
	);
}

/** One of a few choices: the chosen one is checked, and picking one closes the menu. */
export function MenuRadioItem({
	className,
	children,
	closeOnClick = true,
	...props
}: ComponentProps<typeof BaseMenu.RadioItem>): ReactElement {
	return (
		<BaseMenu.RadioItem
			data-slot="menu-radio-item"
			closeOnClick={closeOnClick}
			className={cn(
				"flex h-8 cursor-default select-none items-center gap-2 rounded-sm px-2 text-sm outline-none data-highlighted:item-highlight",
				className,
			)}
			{...props}
		>
			{children}
			<BaseMenu.RadioItemIndicator className="ml-auto flex text-foreground">
				<Check className="size-4" strokeWidth={1.5} aria-hidden="true" />
			</BaseMenu.RadioItemIndicator>
		</BaseMenu.RadioItem>
	);
}

/** One of several choices that can be on at once: a check shows when it is, and picking it leaves the menu open. */
export function MenuCheckboxItem({
	className,
	children,
	closeOnClick = false,
	...props
}: ComponentProps<typeof BaseMenu.CheckboxItem>): ReactElement {
	return (
		<BaseMenu.CheckboxItem
			data-slot="menu-checkbox-item"
			closeOnClick={closeOnClick}
			className={cn(
				"flex h-8 cursor-default select-none items-center gap-2 rounded-sm px-2 text-sm outline-none data-highlighted:item-highlight",
				className,
			)}
			{...props}
		>
			{children}
			<BaseMenu.CheckboxItemIndicator className="ml-auto flex text-foreground">
				<Check className="size-4" strokeWidth={1.5} aria-hidden="true" />
			</BaseMenu.CheckboxItemIndicator>
		</BaseMenu.CheckboxItem>
	);
}

export function MenuSeparator({
	className,
	...props
}: ComponentProps<typeof BaseMenu.Separator>): ReactElement {
	return <BaseMenu.Separator className={cn("-mx-1 my-1 h-px bg-border", className)} {...props} />;
}

export function MenuLabel({ className, ...props }: ComponentProps<"div">): ReactElement {
	return (
		<div
			className={cn("px-2 pt-1.5 pb-1 font-medium text-muted-foreground text-xs", className)}
			{...props}
		/>
	);
}
