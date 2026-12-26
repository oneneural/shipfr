import { Dialog } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import { type ReactElement, type ReactNode, useEffect, useRef } from "react";
import { cn } from "../../lib/cn.ts";
import { useAnyUnsaved } from "../../unsaved.ts";

/**
 * A dialog that holds one short form: a title, a close button and its body, centred near the top. Escape, the close
 * button or the form's own Cancel close it, and focus goes back where it was. Its body is rendered only while it is
 * open, so each opening starts afresh. A click outside closes it only while nothing typed would go with it.
 */
export function FormDialog({
	open,
	onOpenChange,
	title,
	marker,
	children,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	title: string;
	/** Its `data-` attribute's name, such as `new-project-dialog`. */
	marker: string;
	children: ReactNode;
}): ReactElement {
	const unsaved = useAnyUnsaved();
	const returnTo = useRef<Element | null>(null);
	useEffect(() => {
		if (open) {
			returnTo.current = document.activeElement;
			return;
		}
		const back = returnTo.current;
		returnTo.current = null;
		if (back instanceof HTMLElement && back.isConnected && back !== document.body) {
			back.focus({ preventScroll: true });
		}
	}, [open]);
	return (
		<Dialog.Root
			open={open}
			onOpenChange={(next) => onOpenChange(next)}
			disablePointerDismissal={unsaved}
		>
			<Dialog.Portal>
				<Dialog.Backdrop className="fixed inset-0 z-50 bg-black/20 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0" />
				<Dialog.Popup
					{...{ [`data-${marker}`]: "" }}
					finalFocus={false}
					className={cn(
						"fixed top-[14vh] left-1/2 z-50 flex w-[30rem] max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-col overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground text-sm shadow-popover outline-none",
						"transition-[opacity,scale] duration-150 ease-out-expo data-ending-style:duration-100 data-ending-style:ease-in",
						"data-ending-style:scale-[0.98] data-starting-style:scale-[0.98] data-ending-style:opacity-0 data-starting-style:opacity-0",
					)}
				>
					<div className="flex h-12 shrink-0 items-center gap-3 border-b px-5">
						<Dialog.Title className="flex-1 font-medium text-sm">{title}</Dialog.Title>
						<Dialog.Close
							aria-label="Close (Escape)"
							className="flex size-7 items-center justify-center rounded-sm text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
						>
							<X className="size-4" strokeWidth={1.5} aria-hidden="true" />
						</Dialog.Close>
					</div>
					<div className="px-5 py-4">{open ? children : null}</div>
				</Dialog.Popup>
			</Dialog.Portal>
		</Dialog.Root>
	);
}
