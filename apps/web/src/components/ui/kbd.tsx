import type { ComponentProps, ReactElement } from "react";
import { cn } from "../../lib/cn.ts";

/** A keyboard shortcut chip, so people learn shortcuts where they see actions. */
export function Kbd({ className, ...props }: ComponentProps<"kbd">): ReactElement {
	return (
		<kbd
			data-slot="kbd"
			className={cn(
				"inline-flex h-5 min-w-5 select-none items-center justify-center gap-0.5 rounded-[4px] border border-border bg-background px-1 font-mono text-[11px] text-muted-foreground",
				className,
			)}
			{...props}
		/>
	);
}
