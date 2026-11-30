import type { Diagnostic } from "@shipfr/contracts";
import { AlertTriangle, Info } from "lucide-react";
import type { ReactElement } from "react";
import { cn } from "../lib/cn.ts";

/**
 * A file's problems, each with its severity as an icon and a name, never colour alone. The border is red only when one
 * is an error: a note (an unknown key kept as written) is no alarm.
 */
export function Problems({
	diagnostics,
	title = "Problems",
	className,
}: {
	diagnostics: readonly Diagnostic[];
	title?: string;
	className?: string;
}): ReactElement | null {
	if (diagnostics.length === 0) return null;
	const error = diagnostics.some((d) => d.severity === "error");
	return (
		<section
			aria-label={title}
			className={cn(
				"flex flex-col gap-2 rounded-sm border p-3",
				error && "border-destructive/30",
				className,
			)}
		>
			<h3 className="font-semibold text-sm">{title}</h3>
			<ul className="flex flex-col gap-1.5">
				{diagnostics.map((d) => {
					const Icon = d.severity === "note" ? Info : AlertTriangle;
					return (
						<li key={`${d.code}:${d.line ?? ""}:${d.message}`} className="flex gap-2 text-sm">
							<Icon
								className={cn(
									"mt-0.5 size-4 shrink-0",
									d.severity === "error"
										? "text-destructive"
										: d.severity === "warning"
											? "text-status-progress"
											: "text-muted-foreground",
								)}
								strokeWidth={1.5}
								role="img"
								aria-label={d.severity}
							/>
							<span>
								{d.message}
								{d.line === undefined ? null : (
									<span className="text-muted-foreground"> (line {d.line})</span>
								)}
							</span>
						</li>
					);
				})}
			</ul>
		</section>
	);
}
