import type { ReactElement, ReactNode } from "react";
import { AddFolderAction } from "../components/add-folder.tsx";
import { EmptyState } from "../components/empty-state.tsx";
import { ImportCommands } from "../components/import-commands.tsx";
import { NewProjectForm } from "../components/new-project.tsx";
import { ViewHeader } from "../components/view-header.tsx";

/**
 * Wireframe 08: no project is registered yet, so three ways in (ADR 0034). Creating one is the first, with the same
 * form as the new-project dialog (SHIP-299.3, ADR 0020's `createProject`), which lands in the new project. Then adding
 * a folder that already holds a project (the dialog on this machine, the command elsewhere), and importing a backlog
 * (the command for the file, since import stays on the CLI).
 */
export function FirstRun(): ReactElement {
	return (
		<>
			<ViewHeader
				trail={["Workspace", "Projects"]}
				title={<span data-view-title="">Projects</span>}
			/>
			<EmptyState
				name="first-run"
				data-first-run=""
				title="No projects yet"
				sentence="Create your first project, add a folder that already holds one, or bring a backlog from another tool."
			>
				<div className="flex flex-col gap-6 pt-3">
					<Way
						title="Create a project"
						text="A new folder in your ShipFR home, with its issues, docs and decisions."
					>
						<div className="self-stretch">
							<NewProjectForm />
						</div>
					</Way>
					<Way
						title="Add a folder you have"
						text="A folder that already holds .shipfr/project.md, such as a repository you cloned."
					>
						<AddFolderAction variant="outline" />
					</Way>
					<Way
						title="Import a backlog"
						text="Create or add the project first, then run the command for your file in its folder."
					>
						<ImportCommands />
					</Way>
				</div>
			</EmptyState>
		</>
	);
}

/** One way in: its name, a line on what it does, and its step. */
function Way({
	title,
	text,
	children,
}: {
	title: string;
	text: string;
	children: ReactNode;
}): ReactElement {
	return (
		<section
			data-first-run-way={title}
			aria-label={title}
			className="flex flex-col items-start gap-3 border-t pt-5 first:border-t-0 first:pt-0"
		>
			<div className="flex flex-col gap-0.5">
				<h3 className="font-medium text-sm">{title}</h3>
				<p className="text-muted-foreground text-sm">{text}</p>
			</div>
			<div className="flex flex-col items-start gap-2 self-stretch">{children}</div>
		</section>
	);
}
