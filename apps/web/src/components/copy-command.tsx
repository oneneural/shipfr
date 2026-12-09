import { Check, Copy } from "lucide-react";
import { type ReactElement, useEffect, useState } from "react";
import { cn } from "../lib/cn.ts";
import { Button } from "./ui/button.tsx";
import { Tooltip } from "./ui/tooltip.tsx";

/**
 * A command to run in a terminal, with a button that copies it. The check fades after a second. `data-command` holds
 * the command, as `InlineCommand`'s does, so a test checks every command a screen shows against the CLI.
 */
export function CopyCommand({ command }: { command: string }): ReactElement {
	return (
		<div
			data-command={command}
			className="flex h-10 items-center justify-between gap-2 rounded-sm border border-border bg-card pr-1.5 pl-3"
		>
			<code className="truncate font-mono text-[13px]">
				<span className="select-none text-muted-foreground">$ </span>
				{command}
			</code>
			<CopyButton command={command} />
		</div>
	);
}

/**
 * The button that copies `command`, with its tooltip, and a check in its place for a second once it has. `small` is the
 * 20 px button that sits in a line of text, after an inline command (`Hint`): its name is just "Copy", since the
 * command beside it is read already (a refusal's alert or a field's description would read it twice).
 */
export function CopyButton({
	command,
	small = false,
}: {
	command: string;
	small?: boolean;
}): ReactElement {
	const [copied, setCopied] = useState(false);
	useEffect(() => {
		if (!copied) return;
		const timer = setTimeout(() => setCopied(false), 1000);
		return () => clearTimeout(timer);
	}, [copied]);
	return (
		<Tooltip content={copied ? "Copied" : "Copy command"}>
			<Button
				variant="ghost"
				size="icon"
				data-copy-command={command}
				aria-label={copied ? "Copied" : small ? "Copy" : `Copy ${command}`}
				className={cn(small && "size-5 align-middle text-muted-foreground [&_svg]:size-3")}
				onClick={() => {
					void navigator.clipboard?.writeText(command).then(() => setCopied(true));
				}}
			>
				{copied ? (
					<Check className="animate-in fade-in zoom-in-75 text-primary duration-200" />
				) : (
					<Copy />
				)}
			</Button>
		</Tooltip>
	);
}

/**
 * A command in a settings row (ADR 0034): the command in Geist Mono, then a quiet button that copies it. Smaller than
 * `CopyCommand`, for a row that already says what the command does. `data-command` holds the command.
 */
export function InlineCommand({ command }: { command: string }): ReactElement {
	return (
		<span data-command={command} className="flex min-w-0 max-w-full items-center gap-1">
			<code className="min-w-0 truncate rounded-sm bg-muted px-1.5 py-0.5 font-mono text-[12px] text-foreground/90">
				{command}
			</code>
			<CopyButton command={command} />
		</span>
	);
}
