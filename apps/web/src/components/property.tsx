import type { ReactElement, ReactNode } from "react";

/** One property in a rail: its name above its value, divided from the next by a hairline. */
export function Property({
	label,
	data,
	children,
}: {
	label: string;
	data?: string;
	children: ReactNode;
}): ReactElement {
	return (
		<div
			data-property={data}
			className="flex flex-col gap-1 border-b border-border/60 py-2 last:border-b-0"
		>
			<dt className="break-all text-muted-foreground text-xs">{label}</dt>
			<dd className="min-w-0 text-sm">{children}</dd>
		</div>
	);
}
