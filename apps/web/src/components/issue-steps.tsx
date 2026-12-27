import { ChevronDown, ChevronUp } from "lucide-react";
import { type ReactElement, useEffect, useRef, useState } from "react";
import { placeText, type WalkPlace } from "../issue-walk.ts";
import { cn } from "../lib/cn.ts";
import { Button } from "./ui/button.tsx";

/** The way to the next and the previous issue of the list a person came from (SHIP-433.2). */
export interface IssueSteps {
	/** Where the issue is in that list; null when it isn't in it, or the list isn't read yet. */
	readonly place: WalkPlace | null;
	/** Goes `by` issues on; false at the list's end. */
	readonly step: (by: 1 | -1) => boolean;
}

type Direction = "previous" | "next";

/** Longer than a step takes: a button pressed before that didn't lead here. */
const PRESSED_MS = 2_000;

/** The button that led to this issue: the page is another one then, and focus goes back to the same button. */
let pressed: { readonly direction: Direction; readonly at: number } | null = null;

/** Whether a page that just opened leaves focus to one of its step buttons. */
export function steppedByButton(): boolean {
	return pressed !== null && Date.now() - pressed.at < PRESSED_MS;
}

const END: Readonly<Record<Direction, string>> = {
	previous: "This is the first issue of the list",
	next: "This is the last issue of the list",
};

/** The place in the list, and its two buttons. At an end a button stays where focus is, dimmed, and says so. */
export function IssueStepButtons({
	steps,
	className,
}: {
	steps: IssueSteps;
	className?: string;
}): ReactElement {
	const { place, step } = steps;
	const buttons = {
		previous: useRef<HTMLButtonElement>(null),
		next: useRef<HTMLButtonElement>(null),
	};
	const [said, setSaid] = useState("");
	const { previous, next } = buttons;
	useEffect(() => {
		const led = steppedByButton() ? pressed?.direction : undefined;
		pressed = null;
		if (led === "previous") previous.current?.focus();
		if (led === "next") next.current?.focus();
	}, [previous, next]);
	const button = (direction: Direction): ReactElement => {
		const by = direction === "next" ? 1 : -1;
		const off =
			place === null || (direction === "next" ? place.index + 1 >= place.total : place.index === 0);
		const Icon = direction === "next" ? ChevronDown : ChevronUp;
		const name = direction === "next" ? "Next issue" : "Previous issue";
		const key = direction === "next" ? "J" : "K";
		return (
			<Button
				ref={buttons[direction]}
				size="icon"
				variant="ghost"
				data-issue-step={direction}
				aria-label={name}
				aria-keyshortcuts={key}
				aria-disabled={off}
				title={`${name} (${key})`}
				onClick={() => {
					if (off) {
						setSaid(place === null ? "This issue isn't in the list" : END[direction]);
						return;
					}
					pressed = { direction, at: Date.now() };
					if (!step(by)) pressed = null;
				}}
				className={cn("size-7 text-muted-foreground", off && "opacity-50 hover:bg-transparent")}
			>
				<Icon strokeWidth={1.5} aria-hidden="true" />
			</Button>
		);
	};
	return (
		<div className={cn("flex shrink-0 items-center gap-0.5", className)}>
			{place === null ? null : (
				<span
					data-issue-place=""
					className="mr-1.5 whitespace-nowrap text-muted-foreground text-xs tabular-nums max-sm:hidden"
				>
					{placeText(place)}
				</span>
			)}
			{button("previous")}
			{button("next")}
			<span role="status" className="sr-only">
				{said}
			</span>
		</div>
	);
}
