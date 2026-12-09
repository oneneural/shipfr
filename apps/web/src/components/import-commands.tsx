import { type ReactElement, useState } from "react";
import { cn } from "../lib/cn.ts";
import { CopyCommand } from "./copy-command.tsx";

/** What a backlog can come from, and the first command for each: import stays on the CLI (ADR 0034, call 4). */
const IMPORT_SOURCES = [
	{ id: "csv", label: "CSV", command: "shipfr import csv export.csv --init" },
	{ id: "json", label: "JSON", command: "shipfr import json export.json --init" },
	{ id: "markdown", label: "Markdown", command: "shipfr import markdown TODO.md --init" },
	{ id: "backlog-md", label: "Backlog.md", command: "shipfr import backlog-md backlog --dry-run" },
	{ id: "bundle", label: "Bundle", command: "shipfr import bundle bundle.jsonl --init" },
] as const;

type SourceId = (typeof IMPORT_SOURCES)[number]["id"];

/**
 * The command that starts an import from the file a person has: pick its kind, copy the command, run it in the
 * project's folder. Each prints the next step (a dry run, then `--apply`), and `shipfr import --help` explains them.
 */
export function ImportCommands({ project }: { project?: string }): ReactElement {
	const [source, setSource] = useState<SourceId>("csv");
	const chosen = IMPORT_SOURCES.find((item) => item.id === source) ?? IMPORT_SOURCES[0];
	const command = project === undefined ? chosen.command : `${chosen.command} --project ${project}`;
	return (
		<div data-import-commands="" className="flex flex-col gap-2 self-stretch">
			<fieldset className="flex flex-wrap gap-1">
				<legend className="sr-only">Import from</legend>
				{IMPORT_SOURCES.map((item) => (
					<button
						key={item.id}
						type="button"
						aria-pressed={item.id === source}
						data-import-source={item.id}
						onClick={() => setSource(item.id)}
						className={cn(
							"h-7 rounded-sm border px-2.5 text-xs outline-none transition-colors duration-100",
							"focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-solid",
							item.id === source
								? "border-border bg-muted font-medium text-foreground"
								: "border-transparent text-muted-foreground hover:bg-muted hover:text-foreground",
						)}
					>
						{item.label}
					</button>
				))}
			</fieldset>
			<CopyCommand command={command} />
		</div>
	);
}
