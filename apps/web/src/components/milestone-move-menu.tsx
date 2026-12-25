import { ArrowDown, ArrowDownToLine, ArrowUp, ArrowUpToLine, Ellipsis } from "lucide-react";
import type { ReactElement } from "react";
import { shortcutOf, shortcutSteps } from "../commands.ts";
import { Kbd } from "./ui/kbd.tsx";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "./ui/menu.tsx";

const MOVES = [
	{ id: "top", label: "Move to top", shortcut: "order.top", icon: ArrowUpToLine },
	{ id: "up", label: "Move up", shortcut: "order.up", icon: ArrowUp },
	{ id: "down", label: "Move down", shortcut: "order.down", icon: ArrowDown },
	{ id: "bottom", label: "Move to bottom", shortcut: "order.bottom", icon: ArrowDownToLine },
] as const;

/**
 * A milestone row's moves (SHIP-347.2), for a pointer that can't drag (touch) and for anyone who doesn't know the keys,
 * which each item shows. `index` is the row's place among the `count` open milestones, from 0.
 */
export function MilestoneMoveMenu({
	name,
	index,
	count,
	onMove,
}: {
	name: string;
	index: number;
	count: number;
	onMove: (to: number) => void;
}): ReactElement {
	const mac = /Mac|iPhone|iPad/.test(navigator.platform);
	const target = { top: 0, up: index - 1, down: index + 1, bottom: count - 1 };
	return (
		<Menu>
			<MenuTrigger
				data-milestone-menu=""
				aria-label={`Move ${name}`}
				title={`Move ${name}`}
				className="flex size-7 shrink-0 cursor-default items-center justify-center rounded-sm text-muted-foreground outline-none transition-colors duration-100 ease-out hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring data-popup-open:bg-muted data-popup-open:text-foreground"
			>
				<Ellipsis className="size-4" strokeWidth={1.5} aria-hidden="true" />
			</MenuTrigger>
			<MenuContent align="end" className="min-w-52">
				{MOVES.map(({ id, label, shortcut, icon: Icon }) => {
					const keys = shortcutOf(shortcut);
					const up = id === "top" || id === "up";
					return (
						<MenuItem
							key={id}
							data-milestone-move={id}
							disabled={up ? index === 0 : index === count - 1}
							onClick={() => onMove(target[id])}
							className="data-disabled:opacity-50"
						>
							<Icon className="size-4 text-muted-foreground" strokeWidth={1.5} aria-hidden="true" />
							{label}
							{keys === null ? null : (
								<Kbd className="ml-auto" aria-hidden="true">
									{shortcutSteps(keys, mac).join(" ")}
								</Kbd>
							)}
						</MenuItem>
					);
				})}
			</MenuContent>
		</Menu>
	);
}
