import type { ReactElement, ReactNode } from "react";
import { cn } from "../lib/cn.ts";

/**
 * The top of a page, one line (SHIP-433.1): what it is in (`trail`, the project's name first on a project's page), then
 * the page's name as its heading, with a `note` such as a count, its controls (`children`) and its one `action` at the
 * end. When room runs short the project's name is cut first and the page's name last.
 *
 * Controls never shrink into each other (SHIP-299.6). In a header under 900 px, a page with both controls and an action
 * puts the controls on a second line; under 500 px that line scrolls sideways, unless it holds something that must be
 * seen (`data-header-wrap`: a changed view's Save, a refusal), and then it wraps. Key chips go under 640 px
 * (`@max-[640px]/header:`).
 *
 * A page whose controls fold (`folds`, SHIP-433.3) stays on one line under 560 px instead: its controls join the page's
 * name and action, those that would not fit move into its "..." menu (`MoreMenu`), and only what must be seen (a filter
 * that is on, a refusal) takes a line of its own (`order-last`).
 */
export function ViewHeader({
	trail,
	title,
	heading = true,
	note,
	action,
	folds = false,
	children,
}: {
	/** What the page is in, outermost first: names, or links to them. */
	trail: readonly (string | ReactElement)[];
	title: ReactNode;
	/** False on a page whose own content has its heading: the name here is then only the way there. */
	heading?: boolean;
	note?: ReactNode;
	action?: ReactNode;
	/** Under 560 px the controls share the first line; the page hides those its "..." menu then holds. */
	folds?: boolean;
	children?: ReactNode;
}): ReactElement {
	const controls = children !== undefined && children !== null;
	const both = controls && action !== undefined && action !== null;
	return (
		<header className="@container/header shrink-0">
			<div className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-2.5 border-b px-6 py-2 @max-[560px]/header:px-4">
				<nav
					aria-label="Breadcrumb"
					className={cn(
						"min-w-24",
						!controls && "flex-1",
						both && "max-w-[35%] @max-[900px]/header:max-w-none @max-[900px]/header:flex-1",
						!both && "max-w-full",
						folds && "@max-[560px]/header:flex-1",
					)}
				>
					<ol className="flex min-w-0 items-baseline gap-1.5 text-muted-foreground text-sm">
						{trail.map((part, i) => (
							<li
								// biome-ignore lint/suspicious/noArrayIndexKey: a place in the trail is what a part is.
								key={i}
								className={cn(
									"flex min-w-9 items-baseline gap-1.5 @max-[500px]/header:min-w-7",
									i === 0 ? "shrink-[10000]" : "shrink-[100]",
									i === 0 && controls && "max-w-72",
								)}
							>
								<span className="truncate" title={typeof part === "string" ? part : undefined}>
									{part}
								</span>
								<span aria-hidden="true">/</span>
							</li>
						))}
						<li aria-current="page" className="flex min-w-0 items-baseline gap-2">
							{heading ? (
								<h1 className="min-w-0 truncate font-semibold text-base text-foreground">
									{title}
								</h1>
							) : (
								<span className="truncate font-mono text-[13px] text-foreground">{title}</span>
							)}
							{note === undefined || note === null ? null : (
								<span className="min-w-0 shrink-[10000] truncate *:not-first:ml-2">{note}</span>
							)}
						</li>
					</ol>
				</nav>
				{controls ? (
					<div
						data-header-controls=""
						className={cn(
							// Positioned, so a screen reader's hidden label scrolls with it and never widens the page.
							"relative flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2",
							both &&
								"flex-1 @max-[900px]/header:order-last @max-[900px]/header:w-full @max-[900px]/header:flex-none",
							// Room for a focus ring inside what scrolls.
							folds
								? "@max-[560px]/header:contents"
								: "@max-[500px]/header:-m-1 @max-[500px]/header:max-w-[calc(100%+0.5rem)] @max-[500px]/header:flex-nowrap @max-[500px]/header:overflow-x-auto @max-[500px]/header:overscroll-x-none @max-[500px]/header:p-1 @max-[500px]/header:[scrollbar-width:none] @max-[500px]/header:*:shrink-0",
							!folds && "@max-[500px]/header:has-data-header-wrap:flex-wrap",
						)}
					>
						{children}
					</div>
				) : null}
				{action === undefined || action === null ? null : (
					<div className="ml-auto flex shrink-0 items-center">{action}</div>
				)}
			</div>
		</header>
	);
}
