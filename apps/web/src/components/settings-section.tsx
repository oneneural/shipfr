import type { ReactElement, ReactNode } from "react";
import { InlineCommand } from "./copy-command.tsx";

/** A section with its heading, as the overview's: a hairline under the title, then its rows. */
export function Section({
	id,
	title,
	description,
	action,
	children,
}: {
	id: string;
	title: string;
	description?: ReactNode;
	/** A control at the heading's end. */
	action?: ReactNode;
	children: ReactNode;
}): ReactElement {
	const heading = `settings-${id}`;
	return (
		<section aria-labelledby={heading} data-settings-section={id} className="flex flex-col gap-3">
			<div className="flex items-end gap-3 border-b pb-2">
				<div className="flex min-w-0 flex-1 flex-col gap-0.5">
					<h2 id={heading} className="font-semibold text-sm">
						{title}
					</h2>
					{description === undefined ? null : (
						<p className="text-muted-foreground text-xs">{description}</p>
					)}
				</div>
				{action}
			</div>
			{children}
		</section>
	);
}

/** Rows of a section: a name on the left, its value and how to change it on the right. */
export function Rows({ children }: { children: ReactNode }): ReactElement {
	return <dl className="flex flex-col">{children}</dl>;
}

export function Row({
	label,
	help,
	data,
	command,
	children,
}: {
	label: ReactNode;
	help?: string;
	data?: string;
	/** The command that changes it, when the web can't. */
	command?: string | undefined;
	children: ReactNode;
}): ReactElement {
	return (
		<div
			data-setting={data}
			className="grid grid-cols-[180px_minmax(0,1fr)] gap-x-6 gap-y-1 border-b border-border/60 py-2.5 text-sm last:border-b-0 @max-[560px]/content:grid-cols-1"
		>
			<dt className="flex min-w-0 flex-col gap-0.5">
				<span className="text-muted-foreground">{label}</span>
				{help === undefined ? null : (
					<span className="text-muted-foreground/90 text-xs">{help}</span>
				)}
			</dt>
			<dd className="flex min-w-0 flex-col items-start gap-1.5">
				<div className="min-w-0 max-w-full break-words">{children}</div>
				{command === undefined ? null : <InlineCommand command={command} />}
			</dd>
		</div>
	);
}
