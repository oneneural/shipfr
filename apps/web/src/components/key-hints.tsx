import { type ReactElement, useLayoutEffect, useRef, useState } from "react";
import { shortcutEntry, shortcutSteps, shortcutWords } from "../commands.ts";
import { fitHints, type HintFit, sameFit } from "../hints.ts";
import { cn } from "../lib/cn.ts";
import { Kbd } from "./ui/kbd.tsx";

/** One hint of the bar: the map's keys for these entries (its `which`th shortcut of each), then what they do. */
export interface HintSpec {
	readonly id: string;
	readonly ids: readonly string[];
	/** Which of each entry's shortcuts: ↓ is list.down's second. */
	readonly which?: number;
	readonly label: string;
	/** Higher stays longer when the bar is short of room (`hints.ts`). */
	readonly rank: number;
	readonly keep?: true;
}

/**
 * Wireframe 01's footer: the keys that work here, on one line whatever the width (SHIP-299.6, SHIP-303). A hidden copy
 * gives each hint's width with and without its label; the bar then shows what `fitHints` says fits, dropping the hints
 * worth least first, and keys alone only when even the kept ones don't fit. A dropped label stays for screen readers.
 */
export function KeyHints({ hints }: { hints: readonly HintSpec[] }): ReactElement {
	const bar = useRef<HTMLDivElement>(null);
	const measure = useRef<HTMLDivElement>(null);
	const [fit, setFit] = useState<HintFit>(() => ({
		labels: true,
		shown: hints.map((hint) => hint.id),
	}));
	const latest = useRef(hints);
	latest.current = hints;
	const ids = hints.map((hint) => hint.id).join(" ");
	// biome-ignore lint/correctness/useExhaustiveDependencies: the hints are read through `latest`; `ids` says when they change.
	useLayoutEffect(() => {
		const element = bar.current;
		const copy = measure.current;
		if (element === null || copy === null) return;
		const update = (): void => {
			const sizes = [...copy.children].flatMap((child, i) => {
				const hint = latest.current[i];
				if (hint === undefined) return [];
				return [
					{
						id: hint.id,
						rank: hint.rank,
						keep: hint.keep === true,
						full: child.getBoundingClientRect().width,
						keys: child.querySelector("kbd")?.getBoundingClientRect().width ?? 0,
					},
				];
			});
			const style = getComputedStyle(element);
			const available =
				element.clientWidth -
				Number.parseFloat(style.paddingLeft) -
				Number.parseFloat(style.paddingRight);
			const next = fitHints(available, sizes, Number.parseFloat(style.columnGap) || 0);
			setFit((prev) => (sameFit(prev, next) ? prev : next));
		};
		update();
		// The bar's width, and the copy's when the fonts arrive.
		const observer = new ResizeObserver(update);
		observer.observe(element);
		observer.observe(copy);
		return () => observer.disconnect();
	}, [ids]);
	return (
		<div
			ref={bar}
			data-key-hints=""
			data-hint-labels={fit.labels ? "" : undefined}
			className="relative flex h-10 shrink-0 items-center gap-6 overflow-hidden border-t px-4 text-muted-foreground text-xs max-md:hidden"
		>
			{hints.map((hint) =>
				fit.shown.includes(hint.id) ? <Hint key={hint.id} hint={hint} label={fit.labels} /> : null,
			)}
			{/* A box of no size, so the copy inside never widens the bar or its scroll width. */}
			<div
				aria-hidden="true"
				className="pointer-events-none invisible absolute size-0 overflow-hidden"
			>
				<div ref={measure} className="flex w-max gap-6">
					{hints.map((hint) => (
						<Hint key={hint.id} hint={hint} label measuring />
					))}
				</div>
			</div>
		</div>
	);
}

function Hint({
	hint,
	label,
	measuring = false,
}: {
	hint: HintSpec;
	label: boolean;
	measuring?: boolean;
}): ReactElement {
	const mac = /Mac|iPhone|iPad/.test(navigator.platform);
	const shortcuts = hint.ids.flatMap((id) => {
		const shortcut = shortcutEntry(id)?.keys[hint.which ?? 0];
		return shortcut === undefined ? [] : [shortcut];
	});
	return (
		<span
			data-hint={measuring ? undefined : hint.id}
			className="flex shrink-0 items-center gap-2 whitespace-nowrap"
		>
			<Kbd aria-label={shortcuts.map((shortcut) => shortcutWords(shortcut, mac)).join(", ")}>
				{shortcuts.map((shortcut) => shortcutSteps(shortcut, mac).join(" ")).join(" ")}
			</Kbd>
			<span className={cn(!label && "sr-only")}>{hint.label}</span>
		</span>
	);
}
