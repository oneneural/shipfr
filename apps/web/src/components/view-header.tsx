import type { ReactElement, ReactNode } from "react";

/**
 * The top of the main view: where you are (the breadcrumb), then the page's heading and its controls. The controls
 * never shrink into each other (SHIP-299.6): in a narrow header their key chips go (`@max-[640px]/header:`), and the
 * row wraps onto a second line as a last resort.
 */
export function ViewHeader({
	trail,
	title,
	children,
}: {
	trail: readonly string[];
	title: ReactNode;
	children?: ReactNode;
}): ReactElement {
	return (
		<header className="shrink-0">
			<div className="flex h-12 items-center border-b px-6">
				<nav aria-label="Breadcrumb">
					<ol className="flex items-center gap-1.5 text-muted-foreground text-sm">
						{trail.map((part, i) => (
							<li key={trail.slice(0, i + 1).join("\n")} className="flex items-center gap-1.5">
								{i === 0 ? null : <span aria-hidden="true">/</span>}
								<span aria-current={i === trail.length - 1 ? "page" : undefined}>{part}</span>
							</li>
						))}
					</ol>
				</nav>
			</div>
			<div className="@container/header flex min-h-14 flex-wrap items-center gap-x-3 gap-y-2 border-b px-6 py-3">
				<h1 className="font-semibold text-base">{title}</h1>
				{children}
			</div>
		</header>
	);
}
