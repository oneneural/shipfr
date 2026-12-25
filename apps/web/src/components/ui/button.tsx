import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps, ReactElement } from "react";
import { cn } from "../../lib/cn.ts";

/** A button's classes, for a link that looks like one. */
export const buttonVariants = cva(
	"inline-flex shrink-0 select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-sm font-medium text-sm transition-colors duration-100 ease-out disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
	{
		variants: {
			variant: {
				default: "bg-primary text-primary-foreground hover:bg-primary/90",
				outline: "border border-input bg-background hover:bg-muted",
				ghost: "text-muted-foreground hover:bg-muted hover:text-foreground",
				destructive: "bg-destructive text-white hover:bg-destructive/90",
			},
			size: {
				sm: "h-7 px-2.5",
				default: "h-8 px-3",
				icon: "size-7",
			},
		},
		defaultVariants: { variant: "default", size: "default" },
	},
);

export function Button({
	className,
	variant,
	size,
	type = "button",
	...props
}: ComponentProps<"button"> & VariantProps<typeof buttonVariants>): ReactElement {
	return (
		<button
			type={type}
			data-slot="button"
			className={cn(buttonVariants({ variant, size }), className)}
			{...props}
		/>
	);
}
