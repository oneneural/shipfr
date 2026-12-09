import type { ReactElement } from "react";
import { cn } from "../lib/cn.ts";
import { stepParts } from "../next-step.ts";
import { CopyButton } from "./copy-command.tsx";

/**
 * An error's next step under its message (SHIP-357.12, DESIGN.md): the service's words in `muted-foreground`, through
 * `CodedText`. Every form and notice that shows a refusal's hint shows it through this. Found by `data-hint`.
 */
export function Hint({ text, className }: { text: string; className?: string }): ReactElement {
	return (
		<p data-hint="" className={cn("text-muted-foreground", className)}>
			<CodedText text={text} />
		</p>
	);
}

/**
 * The service's words as a person reads them in the page: each backticked span as inline code, and a `shipfr` command
 * with a small copy button after it, so no refusal's message or hint shows a raw backtick. Inline: it goes in the
 * element that colours the text. `copy={false}` leaves the buttons out, for a one-line place such as the status bar.
 */
export function CodedText({ text, copy = true }: { text: string; copy?: boolean }): ReactElement {
	return (
		<>
			{stepParts(text).map((part, index) =>
				part.kind === "text" ? (
					// biome-ignore lint/suspicious/noArrayIndexKey: the parts of one fixed text, never reordered
					<span key={index}>{part.text}</span>
				) : (
					// One unit, so a command and its button move to the next line together; one longer than the line wraps.
					// biome-ignore lint/suspicious/noArrayIndexKey: the parts of one fixed text, never reordered
					<span key={index} className="inline-block max-w-full">
						<code className="rounded-[4px] bg-muted px-1 py-px font-mono text-[0.92em] text-foreground [overflow-wrap:anywhere]">
							{part.text}
						</code>
						{copy && part.command ? <CopyButton command={part.text} small /> : null}
					</span>
				),
			)}
		</>
	);
}
