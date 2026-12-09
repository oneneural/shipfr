import { Button as ButtonPrimitive } from "@base-ui/react/button";
import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps, ReactElement } from "react";
import { cn } from "../../lib/utils.ts";

/**
 * shadcn/ui's Button on Base UI, in the site's sizes (docs/design/website, mockups): the accent button, the ghost button
 * with a strong border, and the phone nav's 34 px icon button. Links that look like buttons take `buttonVariants` in
 * Astro markup, so they ship no JavaScript.
 */
export const buttonVariants = cva(
	"inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 whitespace-nowrap border font-semibold transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0",
	{
		variants: {
			variant: {
				default: "border-transparent bg-primary text-primary-foreground hover:bg-primary/90",
				ghost: "border-border-strong bg-transparent text-foreground hover:bg-muted",
			},
			size: {
				default: "h-10 rounded-lg px-[18px] text-sm",
				sm: "h-8 rounded-md px-3 text-[13px]",
				icon: "size-[34px] rounded-lg p-0",
			},
		},
		defaultVariants: { variant: "default", size: "default" },
	},
);

export function Button({
	className,
	variant,
	size,
	...props
}: ComponentProps<typeof ButtonPrimitive> & VariantProps<typeof buttonVariants>): ReactElement {
	return (
		<ButtonPrimitive
			data-slot="button"
			className={cn(buttonVariants({ variant, size }), className)}
			{...props}
		/>
	);
}
