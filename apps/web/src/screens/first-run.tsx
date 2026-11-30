import type { ReactElement } from "react";
import { CopyCommand } from "../components/copy-command.tsx";
import { ViewHeader } from "../components/view-header.tsx";

/**
 * Wireframe 08: no project is registered yet. Adding one is the primary action. The web app is read-only in M1, so
 * the action is the command to run, and the project appears here as soon as it is added.
 */
export function FirstRun(): ReactElement {
	return (
		<>
			<ViewHeader trail={["Workspace", "Projects"]} title="Projects" />
			<div className="min-h-0 flex-1 overflow-y-auto px-6">
				<div className="mx-auto mt-[14vh] flex max-w-[520px] flex-col gap-6 animate-in fade-in slide-in-from-bottom-1 duration-200">
					<div className="flex flex-col gap-2">
						<h2 className="font-semibold text-xl">No projects yet</h2>
						<p className="text-muted-foreground">
							Add a local folder to start tracking work in ShipFR. In a terminal, from the project's
							folder:
						</p>
					</div>
					<CopyCommand command="shipfr project add" />
					<div className="flex flex-col gap-2 border-t pt-5">
						<p className="text-muted-foreground">
							Starting a new project? Give it a short key for its issue IDs:
						</p>
						<CopyCommand command="shipfr project add --init --key ATL" />
					</div>
					<p className="text-muted-foreground text-xs">It appears here as soon as it's added.</p>
				</div>
			</div>
		</>
	);
}
