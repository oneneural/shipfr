import { AlertTriangle, ChevronRight, type LucideIcon } from "lucide-react";
import {
	type ReactElement,
	type ReactNode,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import type { RecordLine, RecordName } from "../issue-records.ts";
import { cn } from "../lib/cn.ts";
import { useStable } from "../lib/hooks.ts";

/**
 * One of an issue's records on one line (SHIP-433.2): its name, a few words and whatever needs the person, opening in
 * place. Its content is drawn when it first opens and then stays, so what was typed in it is kept when it folds. The
 * browser's find opens a folded record it finds text in, once the record has been opened (`hidden="until-found"`).
 */
export function IssueRecord({
	name,
	label,
	icon: Icon,
	line,
	open,
	onOpenChange,
	action,
	children,
}: {
	name: RecordName;
	label: string;
	icon: LucideIcon;
	line: RecordLine;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	/** A button at the line's end; it only leads into the record, never decides anything (a plan's Review). */
	action?: ReactNode;
	children: ReactNode;
}): ReactElement {
	const id = useId();
	const content = useRef<HTMLDivElement>(null);
	const [drawn, setDrawn] = useState(open);
	if (open && !drawn) setDrawn(true);
	const found = useStable(() => onOpenChange(true));

	// React writes `hidden` as a boolean only, so the value the browser's find needs is set here.
	useLayoutEffect(() => {
		const element = content.current;
		if (!drawn || element === null) return;
		if (open) element.removeAttribute("hidden");
		else element.setAttribute("hidden", "until-found");
	}, [open, drawn]);
	useEffect(() => {
		const element = content.current;
		if (!drawn || element === null) return;
		element.addEventListener("beforematch", found);
		return () => element.removeEventListener("beforematch", found);
	}, [drawn, found]);

	return (
		<li data-record={name} data-record-open={open} className="border-b border-border/60">
			<div className="flex min-h-9 items-center gap-2">
				<button
					type="button"
					id={`${id}-line`}
					aria-expanded={open}
					aria-controls={drawn ? `${id}-content` : undefined}
					data-record-toggle={name}
					onClick={() => onOpenChange(!open)}
					className="flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded-sm text-left text-sm outline-none focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-solid"
				>
					<ChevronRight
						className={cn(
							"size-3.5 shrink-0 text-muted-foreground transition-transform duration-100 ease-out motion-reduce:transition-none",
							open && "rotate-90",
						)}
						strokeWidth={1.5}
						aria-hidden="true"
					/>
					<Icon
						className="size-3.5 shrink-0 text-muted-foreground"
						strokeWidth={1.5}
						aria-hidden="true"
					/>
					<span className="w-16 shrink-0">{label}</span>
					<span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2">
						{line.text === "" ? null : (
							<span data-record-text="" className="min-w-0 truncate text-muted-foreground">
								{line.text}
							</span>
						)}
						{line.warnings.length === 0 ? null : (
							<span data-record-warning="" className="inline-flex items-center gap-1.5">
								<AlertTriangle
									className="size-3.5 shrink-0 text-status-progress"
									strokeWidth={1.5}
									aria-hidden="true"
								/>
								<span className="sr-only">Warning: </span>
								{line.warnings.join(", ")}
							</span>
						)}
					</span>
				</button>
				{action}
			</div>
			{drawn ? (
				<section
					ref={content}
					id={`${id}-content`}
					aria-labelledby={`${id}-line`}
					data-record-content={name}
					className="flex flex-col gap-3 pt-1 pb-4 pl-[22px] max-sm:pl-0"
				>
					{children}
				</section>
			) : null}
		</li>
	);
}
