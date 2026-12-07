import { answerLost } from "@shipfr/client";
import type { DocShow, DocumentSummary, UpdateDocInput } from "@shipfr/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { AlertTriangle, ArrowRight, X } from "lucide-react";
import { type ReactElement, useState } from "react";
import { docQuery, NO_FOLDER, service } from "../api.ts";
import { lifecycleChoices, reviewText, successorOf } from "../docs.ts";
import { newKey } from "../edits.ts";
import { cn } from "../lib/cn.ts";
import { beginProjectSave } from "../saves.ts";
import { TextPicker } from "./edit-fields.tsx";
import { Property } from "./property.tsx";
import { Button } from "./ui/button.tsx";

/** The keys the pickers change, as `updateDoc` takes them. */
type LifecycleKey = "type" | "status" | "owner" | "superseded_by";

const LABEL: Readonly<Record<LifecycleKey, string>> = {
	type: "Type",
	status: "Status",
	owner: "Owner",
	superseded_by: "Superseded by",
};

/**
 * A document's lifecycle in its rail (ADR 0027): type, status, owner, what supersedes it, whether it is archived, and
 * its review. Where the document can be written, each is a picker, the archive has "Archive" or "Unarchive", and the
 * review has "Mark reviewed"; each change is one write of that key
 * under the revision the page shows, so a file changed since is refused, never written over. Elsewhere only the keys
 * it has show, as text. A save that didn't land says why under the review, the group's last row.
 */
export function DocLifecycle({
	shown,
	projectUid,
	projectRef,
	listed,
	editable,
}: {
	shown: DocShow;
	projectUid: string;
	projectRef: string;
	listed: readonly DocumentSummary[];
	editable: boolean;
}): ReactElement | null {
	const { document } = shown;
	const queryClient = useQueryClient();
	const [notice, setNotice] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);
	const choices = lifecycleChoices(document, listed);
	const successor = successorOf(document.superseded_by, listed);

	const save = async (change: Partial<UpdateDocInput>, what: string): Promise<void> => {
		const scope = { cwd: NO_FOLDER, project: projectUid };
		const input = {
			scope,
			path: document.path,
			expected_revision: document.revision,
			...change,
			idempotency_key: newKey(),
		};
		setSaving(true);
		setNotice(null);
		const status = beginProjectSave();
		let outcome = await service.updateDoc(input);
		// The answer was lost: the same write once more, with the same key, so it lands once.
		if (answerLost(outcome)) outcome = await service.updateDoc(input);
		setSaving(false);
		if (outcome.ok) {
			const written = outcome.value.document;
			queryClient.setQueryData(docQuery(projectUid, document.path).queryKey, (before) =>
				before === undefined ? before : { ...before, document: written },
			);
			void queryClient.invalidateQueries({ queryKey: ["project", projectUid, "docs"] });
			status.saved();
			return;
		}
		const { error } = outcome;
		const message =
			error.code === "conflict.stale_revision"
				? `${document.path} changed since the page showed it, so the ${what} wasn't saved. It shows the file as it is now.`
				: answerLost(outcome)
					? `ShipFR didn't answer, so the ${what} may not have been saved.`
					: error.message;
		if (error.code === "conflict.stale_revision" || answerLost(outcome)) {
			void queryClient.invalidateQueries({
				queryKey: docQuery(projectUid, document.path).queryKey,
			});
		}
		setNotice(message);
		status.failed(message, answerLost(outcome));
	};

	const pick =
		(key: LifecycleKey) =>
		(value: string | null, seen: string | null): void => {
			// A change that landed while the picker was open is shown, not written over (ADR 0020).
			if (document[key] !== seen) {
				setNotice(
					`${LABEL[key]} changed since you opened it, to ${document[key] ?? "none"}; pick again to change it.`,
				);
				return;
			}
			void save({ [key]: value }, LABEL[key].toLowerCase());
		};

	const row = (
		key: LifecycleKey,
		picker: ReactElement,
		after: ReactElement | null = null,
	): ReactElement | null => {
		if (editable) {
			return (
				<Property key={key} label={LABEL[key]} data={`lifecycle:${key}`}>
					{picker}
					{after}
				</Property>
			);
		}
		const value = document[key];
		return value === null ? null : (
			<Property key={key} label={LABEL[key]} data={`lifecycle:${key}`}>
				<span className="break-words">{value}</span>
				{after}
			</Property>
		);
	};

	const successorLink =
		successor === null ? null : (
			<Link
				to="/projects/$ref/docs/$"
				params={{ ref: projectRef, _splat: successor.path }}
				data-successor={successor.path}
				className="flex min-h-6 w-fit max-w-full items-center gap-1.5 rounded-sm text-muted-foreground text-xs underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-solid"
			>
				<ArrowRight className="size-3 shrink-0" strokeWidth={1.5} aria-hidden="true" />
				<span className="min-w-0 break-words">Open {successor.title}</span>
			</Link>
		);
	const rows = [
		row(
			"type",
			<TextPicker
				field="type"
				label="Type"
				value={document.type}
				choices={choices.types}
				placeholder="spec, guide, runbook…"
				onPick={pick("type")}
			/>,
		),
		row(
			"status",
			<TextPicker
				field="status"
				label="Status"
				value={document.status}
				choices={choices.statuses}
				fixed={choices.statusFixed}
				placeholder={choices.statusFixed ? "A decision status…" : "draft, accepted…"}
				onPick={pick("status")}
			/>,
		),
		row(
			"owner",
			<TextPicker
				field="owner"
				label="Owner"
				value={document.owner}
				choices={choices.owners}
				placeholder="Who looks after it…"
				onPick={pick("owner")}
			/>,
		),
		row(
			"superseded_by",
			<TextPicker
				field="superseded_by"
				label="Superseded by"
				value={document.superseded_by}
				choices={choices.successors}
				placeholder="A document or record ID…"
				onPick={pick("superseded_by")}
			/>,
			successorLink,
		),
	];
	const reviewed = document.review_state !== null;
	const archived = document.archived_at !== null;
	if (!editable && rows.every((each) => each === null) && !reviewed && !archived) return null;
	return (
		<>
			{rows}
			{editable || archived ? (
				<Property label="Archived" data="lifecycle:archived">
					<div className="flex flex-col items-start gap-1.5">
						<span
							data-archived={document.archived_at ?? "none"}
							className={cn(!archived && "text-muted-foreground")}
						>
							{archived ? `Since ${document.archived_at}` : "No"}
						</span>
						{editable ? (
							<Button
								size="sm"
								variant="outline"
								disabled={saving}
								data-archive-document={archived ? "unarchive" : "archive"}
								onClick={() =>
									void save({ archived: !archived }, archived ? "unarchive" : "archive")
								}
							>
								{archived ? "Unarchive" : "Archive"}
							</Button>
						) : null}
					</div>
				</Property>
			) : null}
			{editable || reviewed ? (
				<Property label="Review" data="lifecycle:review">
					<div className="flex flex-col items-start gap-1.5">
						<span
							data-review-state={document.review_state ?? "none"}
							className={cn(
								"flex items-center gap-1.5",
								document.review_state === null && "text-muted-foreground",
							)}
						>
							{document.review_state === "changed" ? (
								<AlertTriangle
									className="size-3.5 shrink-0 text-status-progress"
									strokeWidth={1.5}
									aria-hidden="true"
								/>
							) : null}
							{reviewText(document)}
						</span>
						{editable ? (
							<span className="flex gap-1.5">
								{document.review_state === "current" ? null : (
									<Button
										size="sm"
										variant="outline"
										disabled={saving}
										data-mark-reviewed=""
										onClick={() => void save({ review: true }, "review")}
									>
										Mark reviewed
									</Button>
								)}
								{reviewed ? (
									<Button
										size="sm"
										variant="ghost"
										disabled={saving}
										data-clear-review=""
										onClick={() => void save({ review: false }, "review")}
									>
										Clear review
									</Button>
								) : null}
							</span>
						) : null}
						{notice === null ? null : (
							<div
								role="status"
								data-lifecycle-notice=""
								className="flex w-full items-start gap-2 rounded-sm border px-2.5 py-2 text-[13px] animate-in fade-in [animation-duration:150ms]"
							>
								<AlertTriangle
									className="mt-0.5 size-3.5 shrink-0 text-destructive"
									strokeWidth={1.5}
									aria-hidden="true"
								/>
								<span className="wrap-anywhere min-w-0 flex-1">{notice}</span>
								<button
									type="button"
									onClick={() => setNotice(null)}
									aria-label="Dismiss"
									className="rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2 focus-visible:outline-solid"
								>
									<X className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
								</button>
							</div>
						)}
					</div>
				</Property>
			) : null}
		</>
	);
}
