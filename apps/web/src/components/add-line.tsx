import { Plus } from "lucide-react";
import type { ComponentProps, ReactElement } from "react";
import { cn } from "../lib/cn.ts";

/** The quiet way to start what an issue doesn't have yet: a plus and a few words, on a line of its own or in a row. */
export function AddLine({ className, children, ...props }: ComponentProps<"button">): ReactElement {
	return (
		<button
			type="button"
			className={cn(
				"-mx-1.5 flex h-7 items-center gap-1.5 rounded-sm px-1.5 text-muted-foreground text-sm transition-colors duration-100 ease-out hover:bg-muted hover:text-foreground",
				className,
			)}
			{...props}
		>
			<Plus className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
			{children}
		</button>
	);
}
