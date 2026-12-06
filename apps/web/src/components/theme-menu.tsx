import { type LucideIcon, Monitor, Moon, Sun } from "lucide-react";
import type { ReactElement } from "react";
import { railTooltip } from "../sidebar-state.ts";
import { THEMES, type Theme, useTheme } from "../theme.ts";
import {
	Menu,
	MenuContent,
	MenuLabel,
	MenuRadioGroup,
	MenuRadioItem,
	MenuTrigger,
} from "./ui/menu.tsx";
import { Tooltip } from "./ui/tooltip.tsx";

const THEME: Readonly<Record<Theme, { label: string; icon: LucideIcon }>> = {
	light: { label: "Light", icon: Sun },
	dark: { label: "Dark", icon: Moon },
	system: { label: "System", icon: Monitor },
};

/** Light, Dark or System, at the foot of the sidebar; the mark of the current choice only, in the icon rail. */
export function ThemeMenu({ collapsed }: { collapsed: boolean }): ReactElement {
	const [theme, choose] = useTheme();
	const { label, icon: Icon } = THEME[theme];
	return (
		<Menu>
			{/* The label shows beside the icon except in the icon rail, so the tooltip is for the rail only. */}
			<Tooltip content={`Theme: ${label}`} className={railTooltip(collapsed)}>
				<MenuTrigger
					aria-label={`Theme: ${label}`}
					className="flex h-7 w-full items-center gap-2 rounded-sm px-2 text-muted-foreground text-xs outline-none transition-colors duration-100 ease-out hover:bg-muted/70 hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring focus-visible:outline-offset-2 data-popup-open:bg-muted data-popup-open:text-foreground rail:justify-center"
				>
					<Icon className="size-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
					{/* The space takes no room in the flex row; it keeps "Theme System" two words for the accessible name. */}
					<span className="flex-1 text-left rail:hidden">Theme</span>{" "}
					<span className="rail:hidden">{label}</span>
				</MenuTrigger>
			</Tooltip>
			<MenuContent side="top" className="min-w-40">
				<MenuLabel>Theme</MenuLabel>
				<MenuRadioGroup value={theme} onValueChange={(value: Theme) => choose(value)}>
					{THEMES.map((each) => {
						const { label: name, icon: ItemIcon } = THEME[each];
						return (
							<MenuRadioItem key={each} value={each}>
								<ItemIcon
									className="size-4 text-muted-foreground"
									strokeWidth={1.5}
									aria-hidden="true"
								/>
								{name}
							</MenuRadioItem>
						);
					})}
				</MenuRadioGroup>
			</MenuContent>
		</Menu>
	);
}
