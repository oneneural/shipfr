import { Link } from "@tanstack/react-router";
import { AlertTriangle } from "lucide-react";
import type { ReactElement } from "react";
import { type CreateEnd, endText } from "../creating.ts";
import { CodedText, Hint } from "./hint.tsx";
import { Button } from "./ui/button.tsx";

const LINK =
	"rounded-sm font-medium underline underline-offset-4 outline-none focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-solid";

/**
 * Why a new issue wasn't created, or may have been (SHIP-430.2): in the quick-create row and over the full form's
 * Create. When the page can't know, or an earlier version landed, it says where to look, in a tab of its own so nothing
 * typed is left, and offers to create this one all the same: only then does the draft become another issue.
 */
export function CreateNotice({
	end,
	project,
	onAgain,
}: {
	end: Exclude<CreateEnd, { readonly kind: "created" }>;
	/** The project's ref in URLs. */
	project: string;
	/** Creates the draft as a new issue, whatever became of the one before. */
	onAgain: () => void;
}): ReactElement {
	const landed = end.kind === "earlier" ? (end.issue?.id ?? end.issue?.uid ?? null) : null;
	const asks = end.kind === "earlier" || (end.kind === "unsure" && end.stopped);
	const hint = end.kind === "refused" ? (end.error.hint ?? null) : null;
	return (
		<div
			role="alert"
			data-create-error={end.kind}
			className="flex min-w-0 items-start gap-2 text-sm"
		>
			<AlertTriangle
				className="mt-0.5 size-4 shrink-0 text-destructive"
				strokeWidth={1.5}
				aria-hidden="true"
			/>
			<div className="flex min-w-0 flex-col gap-1">
				<p className="wrap-anywhere text-destructive">
					<CodedText text={endText(end)} />
				</p>
				{hint === null ? null : <Hint text={hint} />}
				{asks ? (
					<div className="flex flex-wrap items-center gap-x-3 gap-y-1">
						{landed === null ? (
							<Link
								to="/projects/$ref"
								params={{ ref: project }}
								target="_blank"
								data-create-look=""
								className={LINK}
							>
								Look at the list
							</Link>
						) : (
							<Link
								to="/projects/$ref/issues/$issue"
								search
								params={{ ref: project, issue: landed }}
								target="_blank"
								data-create-look=""
								className={LINK}
							>
								Open {landed}
							</Link>
						)}
						<Button variant="outline" size="sm" data-create-again="" onClick={onAgain}>
							{end.kind === "earlier" ? "Create this one too" : "Create it anyway"}
						</Button>
					</div>
				) : null}
			</div>
		</div>
	);
}
