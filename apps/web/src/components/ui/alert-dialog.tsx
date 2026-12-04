import { AlertDialog as BaseAlertDialog } from "@base-ui/react/alert-dialog";
import type { ComponentProps, ReactElement } from "react";
import { cn } from "../../lib/cn.ts";

export const AlertDialog = BaseAlertDialog.Root;
export const AlertDialogTitle = BaseAlertDialog.Title;
export const AlertDialogDescription = BaseAlertDialog.Description;
export const AlertDialogClose = BaseAlertDialog.Close;

/**
 * A modal question that needs an answer before anything else: over a dimmed page, centred, fading and scaling in as
 * the popover does. A click outside never answers it; Escape closes it (Base UI's alert dialog).
 */
export function AlertDialogContent({
	className,
	...props
}: ComponentProps<typeof BaseAlertDialog.Popup>): ReactElement {
	return (
		<BaseAlertDialog.Portal>
			<BaseAlertDialog.Backdrop className="fixed inset-0 z-50 bg-black/30 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0" />
			<BaseAlertDialog.Popup
				data-slot="alert-dialog"
				className={cn(
					"fixed top-1/2 left-1/2 z-50 w-[28rem] max-w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 rounded-md border border-border bg-popover p-4 text-popover-foreground text-sm shadow-popover outline-none",
					"transition-[opacity,scale] duration-150 ease-out-expo data-ending-style:duration-100 data-ending-style:ease-in",
					"data-ending-style:scale-[0.98] data-starting-style:scale-[0.98] data-ending-style:opacity-0 data-starting-style:opacity-0",
					className,
				)}
				{...props}
			/>
		</BaseAlertDialog.Portal>
	);
}
