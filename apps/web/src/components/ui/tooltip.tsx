import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import type { ReactElement, ReactNode } from "react";
import { cn } from "../../lib/cn.ts";

export const TooltipProvider = BaseTooltip.Provider;

/** A short label for an icon-only control, shown on hover and keyboard focus. */
export function Tooltip({
	content,
	children,
	className,
}: {
	content: ReactNode;
	children: ReactElement;
	/** For the popup, such as `md:hidden` for a control whose label shows beside its icon on wider screens. */
	className?: string | undefined;
}): ReactElement {
	return (
		<BaseTooltip.Root>
			<BaseTooltip.Trigger render={children} />
			<BaseTooltip.Portal>
				<BaseTooltip.Positioner sideOffset={6} className="z-50">
					<BaseTooltip.Popup
						className={cn(
							"origin-(--transform-origin) rounded-sm bg-foreground px-2 py-1 text-background text-xs transition-[opacity,scale] duration-150 ease-out-expo data-ending-style:scale-[0.98] data-ending-style:opacity-0 data-starting-style:scale-[0.98] data-starting-style:opacity-0",
							className,
						)}
					>
						{content}
					</BaseTooltip.Popup>
				</BaseTooltip.Positioner>
			</BaseTooltip.Portal>
		</BaseTooltip.Root>
	);
}
