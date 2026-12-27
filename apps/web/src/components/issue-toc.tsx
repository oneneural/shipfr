import { useNavigate } from "@tanstack/react-router";
import { type ReactElement, type RefObject, useEffect, useRef, useState } from "react";
import { cn } from "../lib/cn.ts";

/** A section of the issue as the page draws it: `data-toc` names it, and `data-toc-count` says what it counts. */
interface Section {
	/** The ID its link goes to. */
	readonly id: string;
	readonly label: string;
	readonly count: string | null;
}

/** How far under the top of the scrolling area a section still counts as reached. */
const SECTION_LINE = 24;

function sectionsIn(root: HTMLElement): readonly Section[] {
	return [...root.querySelectorAll<HTMLElement>("[data-toc]")].flatMap((element) => {
		const id = element.id || element.getAttribute("aria-labelledby");
		return id === null || id === ""
			? []
			: [{ id, label: element.dataset.toc ?? "", count: element.dataset.tocCount ?? null }];
	});
}

/**
 * On this page (SHIP-433.2): the issue's sections with what each counts, the one being read marked as the text scrolls.
 * It is read from what is drawn, as parts come and go while an agent writes. With one section there is nothing to list.
 */
export function IssueToc({
	scroller,
}: {
	/** The scrolling area that holds the issue. */
	scroller: RefObject<HTMLElement | null>;
}): ReactElement | null {
	const navigate = useNavigate();
	const [sections, setSections] = useState<readonly Section[]>([]);
	const [current, setCurrent] = useState<string | null>(null);
	/** The section last asked for: at the end of the page it is the current one, though it can't reach the top. */
	const asked = useRef<string | null>(null);

	useEffect(() => {
		const area = scroller.current;
		if (area === null) return;
		let frame = 0;
		const measure = (): void => {
			frame = 0;
			const found = sectionsIn(area);
			setSections((was) => (JSON.stringify(was) === JSON.stringify(found) ? was : found));
			const view = area.getBoundingClientRect();
			let at: string | null = found[0]?.id ?? null;
			for (const { id } of found) {
				const box = document.getElementById(id)?.getBoundingClientRect();
				if (box === undefined) continue;
				if (box.top - view.top <= SECTION_LINE) at = id;
				else if (id === asked.current && atEnd(area) && box.bottom <= view.bottom) at = id;
			}
			setCurrent(at);
		};
		const soon = (): void => {
			if (frame === 0) frame = requestAnimationFrame(measure);
		};
		// In the next frame: measuring here would lay the page out once more while it is being put together.
		soon();
		const changes = new MutationObserver(soon);
		changes.observe(area, {
			subtree: true,
			childList: true,
			attributeFilter: ["data-toc-count", "hidden"],
		});
		const size = new ResizeObserver(soon);
		size.observe(area);
		area.addEventListener("scroll", soon, { passive: true });
		return () => {
			cancelAnimationFrame(frame);
			changes.disconnect();
			size.disconnect();
			area.removeEventListener("scroll", soon);
		};
	}, [scroller]);

	if (sections.length < 2) return null;
	return (
		<nav
			aria-labelledby="on-this-page"
			data-issue-toc=""
			className="flex flex-col border-t border-border/60 py-2.5"
		>
			<h2 id="on-this-page" className="py-1 font-medium text-muted-foreground text-xs">
				On this page
			</h2>
			{sections.map(({ id, label, count }) => (
				<a
					key={id}
					href={`#${id}`}
					aria-current={id === current ? "location" : undefined}
					data-toc-link={id}
					onClick={(event) => {
						if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
						event.preventDefault();
						asked.current = id;
						const heading = document.getElementById(id);
						if (heading === null) return;
						heading.scrollIntoView({ block: "start" });
						if (!heading.hasAttribute("tabindex")) heading.setAttribute("tabindex", "-1");
						heading.focus({ preventScroll: true });
						// In place of this entry, so Back and Esc still leave the page, and next and previous keep their list.
						void navigate({
							to: ".",
							hash: id,
							search: true,
							state: true,
							replace: true,
							resetScroll: false,
							hashScrollIntoView: false,
						});
					}}
					className={cn(
						"flex min-h-7 items-center justify-between gap-2 rounded-sm px-2 text-muted-foreground text-sm outline-none transition-colors duration-100 ease-out hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-solid",
						id === current && "item-highlight text-foreground",
					)}
				>
					<span className="truncate">{label}</span>
					{count === null ? null : (
						<span className="font-mono text-muted-foreground text-xs tabular-nums">{count}</span>
					)}
				</a>
			))}
		</nav>
	);
}

function atEnd(area: HTMLElement): boolean {
	return area.scrollTop + area.clientHeight >= area.scrollHeight - 2;
}
