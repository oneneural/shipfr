import type { ReactNode } from "react";
import { isHiddenPath, PATH_HIDDEN } from "../state.ts";

/**
 * A place on the machine ShipFR runs on, as the service gave it; or, for a page off loopback, which isn't told it (ADR
 * 0034), words saying where it is shown, in the text face whatever the face around it.
 */
export function MachinePath({ path }: { path: string }): ReactNode {
	return isHiddenPath(path) ? (
		<span data-path-hidden="" className="font-sans text-muted-foreground">
			{PATH_HIDDEN}
		</span>
	) : (
		path
	);
}
