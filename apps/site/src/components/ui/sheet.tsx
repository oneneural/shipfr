import { Dialog as SheetPrimitive } from "@base-ui/react/dialog";
import { XIcon } from "lucide-react";
import type { ComponentProps, ReactElement } from "react";
import { cn } from "../../lib/utils.ts";
import { Button } from "./button.tsx";

/**
 * shadcn/ui's Sheet on Base UI's dialog: a panel that slides in from the right over a dimmed page. Base UI traps focus
 * inside it, closes it on Escape or a click outside, and gives focus back to the trigger.
 */
export const Sheet = SheetPrimitive.Root;
export const SheetTrigger = SheetPrimitive.Trigger;

export function SheetTitle({
	className,
	...props
}: ComponentProps<typeof SheetPrimitive.Title>): ReactElement {
	return (
		<SheetPrimitive.Title
			data-slot="sheet-title"
			className={cn("m-0 font-mono text-xs font-normal lowercase text-faint", className)}
			{...props}
		/>
	);
}

export function SheetContent({
	className,
	children,
	...props
}: ComponentProps<typeof SheetPrimitive.Popup>): ReactElement {
	return (
		<SheetPrimitive.Portal>
			<SheetPrimitive.Backdrop
				data-slot="sheet-overlay"
				className="fixed inset-0 z-50 bg-black/40 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0"
			/>
			<SheetPrimitive.Popup
				data-slot="sheet-content"
				className={cn(
					"fixed inset-y-0 right-0 z-50 flex h-full w-3/4 max-w-xs flex-col gap-4 border-l border-border bg-background p-[18px] text-foreground outline-none",
					"transition-transform duration-200 ease-out data-ending-style:translate-x-full data-starting-style:translate-x-full",
					className,
				)}
				{...props}
			>
				{children}
				<SheetPrimitive.Close
					data-slot="sheet-close"
					render={
						<Button variant="ghost" size="icon" className="absolute top-[11px] right-[18px]" />
					}
				>
					<XIcon size={16} strokeWidth={1.8} aria-hidden="true" />
					<span className="sr-only">Close</span>
				</SheetPrimitive.Close>
			</SheetPrimitive.Popup>
		</SheetPrimitive.Portal>
	);
}
