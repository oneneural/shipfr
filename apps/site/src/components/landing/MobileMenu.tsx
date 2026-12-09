import { MenuIcon } from "lucide-react";
import type { ReactElement } from "react";
import { Button, buttonVariants } from "../ui/button.tsx";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "../ui/sheet.tsx";

/**
 * The phone's menu (docs/design/website, "On a phone"): a 34 px button that opens a sheet with Docs, Changelog, GitHub
 * and Install. The site's only React island, loaded under 768 px alone (`client:media` in components/Nav.astro).
 */
export function MobileMenu({ repo }: { readonly repo: string }): ReactElement {
	const link =
		"flex h-11 items-center rounded-md px-2 text-base text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";
	return (
		<Sheet>
			<SheetTrigger render={<Button variant="ghost" size="icon" aria-label="Menu" title="Menu" />}>
				<MenuIcon size={16} strokeWidth={1.8} aria-hidden="true" />
			</SheetTrigger>
			<SheetContent>
				<SheetTitle className="flex h-[34px] items-center">Menu</SheetTitle>
				<nav aria-label="Menu" className="flex flex-col gap-1">
					<a className={link} href="/docs/">
						Docs
					</a>
					<a className={link} href="/changelog/">
						Changelog
					</a>
					<a className={link} href={repo}>
						GitHub
					</a>
					<a className={`${buttonVariants()} mt-3`} href="/docs/install/">
						Install
					</a>
				</nav>
			</SheetContent>
		</Sheet>
	);
}
