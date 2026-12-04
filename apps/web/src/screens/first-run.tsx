import type { ReactElement } from "react";
import { AddFolderInTerminal, NewProjectForm } from "../components/new-project.tsx";
import { ViewHeader } from "../components/view-header.tsx";

/**
 * Wireframe 08: no project is registered yet. Creating one is the primary action, with the same form as the
 * new-project dialog (SHIP-299.3, ADR 0020's `createProject`), which lands in the new project. Adding a folder that
 * already holds a project stays the terminal's, and it appears here as soon as it's added.
 */
export function FirstRun(): ReactElement {
	return (
		<>
			<ViewHeader
				trail={["Workspace", "Projects"]}
				title={<span data-view-title="">Projects</span>}
			/>
			<div className="min-h-0 flex-1 overflow-y-auto px-6">
				<div
					data-first-run=""
					className="mx-auto mt-[12vh] flex max-w-[520px] flex-col gap-6 animate-in fade-in slide-in-from-bottom-1 duration-200"
				>
					<div className="flex flex-col gap-2">
						<h2 className="font-semibold text-xl">No projects yet</h2>
						<p className="text-muted-foreground">
							Create your first project to start tracking work in ShipFR. It gets a folder in your
							ShipFR home, with its issues, docs and decisions.
						</p>
					</div>
					<NewProjectForm footer={<AddFolderInTerminal />} />
				</div>
			</div>
		</>
	);
}
