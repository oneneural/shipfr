import type { ReactElement, ReactNode } from "react";
import { cn } from "../lib/cn.ts";

/**
 * Every empty screen and section (ADR 0034, DESIGN.md): a title, one short sentence that says what shows here, and the
 * next step. The step is a button or a link when the web can take it, else the command to copy (`CopyCommand`).
 *
 * - `page` fills a screen with nothing else in it, centred a little above the middle;
 * - `section` sits in a page's section or panel, which has its own heading, so its title is optional.
 *
 * Its `name` is `data-empty-state`, and any other `data-` attribute is passed on, so tests and styles can find it.
 */
export function EmptyState({
	name,
	title,
	sentence,
	children,
	variant = "page",
	...data
}: {
	name: string;
	title?: string;
	/** One short sentence: what shows here, and how something comes to. */
	sentence: ReactNode;
	/** The next step: a `CopyCommand`, or buttons and links in a row (`EmptyButtons`); rarely two. */
	children?: ReactNode;
	variant?: "page" | "section";
	[attribute: `data-${string}`]: string | undefined;
}): ReactElement {
	const body = (
		<>
			{title === undefined ? null : variant === "page" ? (
				<h2 className="font-semibold text-xl">{title}</h2>
			) : (
				<p className="font-medium">{title}</p>
			)}
			<p className="text-muted-foreground">{sentence}</p>
			{children === undefined ? null : (
				<div data-empty-action="" className="flex flex-col gap-2 self-stretch">
					{children}
				</div>
			)}
		</>
	);
	if (variant === "section") {
		return (
			<div
				data-empty-state={name}
				{...data}
				className="flex max-w-xl flex-col items-start gap-2 text-sm animate-in fade-in duration-200"
			>
				{body}
			</div>
		);
	}
	return (
		<div className="min-h-0 flex-1 overflow-y-auto px-6">
			<div
				data-empty-state={name}
				{...data}
				className={cn(
					"mx-auto mt-[12vh] flex max-w-[520px] flex-col items-start gap-3 pb-10",
					"animate-in fade-in slide-in-from-bottom-1 duration-200",
				)}
			>
				{body}
			</div>
		</div>
	);
}

/** Buttons and links side by side as an empty state's step, each its own width. */
export function EmptyButtons({ children }: { children: ReactNode }): ReactElement {
	return <div className="flex flex-wrap items-center gap-2">{children}</div>;
}

/** The look of a link that is an empty state's step: plain text, underlined, so it reads as the way on. */
export const EMPTY_LINK =
	"text-foreground text-sm underline underline-offset-4 outline-none hover:text-foreground/80 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
