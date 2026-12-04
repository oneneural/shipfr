import { answerLost } from "@shipfr/client";
import type { IssueShow } from "@shipfr/contracts";
import { hashKey, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { issueQuery, NO_FOLDER, service } from "./api.ts";
import { type TickRefusal, tickedShow, tickRefusal } from "./checklist.ts";
import type { BoxTicking } from "./components/markdown.tsx";
import { beginSave } from "./saves.ts";
import { enqueueWrite } from "./write-queue.ts";

/** How long a tick's notice stays: long enough to read its sentence. */
const NOTICE_MS = 6_000;

/**
 * Ticking the task-list boxes of the issue a URL names (SHIP-271.8), as in Linear: the box shows its new state at
 * once, and the write follows under the revision the page shows, one write at a time for the issue (box ticks and
 * field edits share `enqueueWrite`) so each sends the revision the last one left. A refusal puts the box back and says why (`notice`): a file changed since the page read it is read
 * again, and a criterion on an issue someone else holds is theirs to tick (ADR 0012). The service writes as the
 * signed-in local user. A notice goes by itself after `NOTICE_MS` (SHIP-272), or when dismissed or a box is ticked.
 * A read that lands while ticks are still on their way (a live change from an earlier tick refetches the issue) gets
 * those ticks laid over it again, so a box never flicks back before its write is answered (SHIP-272).
 */

export function useTicking(
	projectUid: string,
	issueRef: string,
	bodyLine: number | null,
): {
	readonly ticking: BoxTicking | undefined;
	readonly notice: TickRefusal | null;
	readonly dismiss: () => void;
} {
	const queryClient = useQueryClient();
	const [notice, setNotice] = useState<TickRefusal | null>(null);
	/** The ticks sent or waiting to be, oldest first, until each is answered. */
	const pending = useRef<{ readonly line: number; readonly checked: boolean }[]>([]);
	useEffect(() => {
		if (notice === null) return;
		const timer = setTimeout(() => setNotice(null), NOTICE_MS);
		return () => clearTimeout(timer);
	}, [notice]);
	useEffect(() => {
		const { queryKey } = issueQuery(projectUid, issueRef);
		const hash = hashKey(queryKey);
		return queryClient.getQueryCache().subscribe((event) => {
			if (pending.current.length === 0 || event.type !== "updated") return;
			// A read from the service, not one of the page's own cache updates.
			if (event.action.type !== "success" || event.action.manual === true) return;
			if (event.query.queryHash !== hash) return;
			queryClient.setQueryData<IssueShow>(queryKey, (show) =>
				pending.current.reduce<IssueShow | undefined>(
					(now, { line, checked }) =>
						now === undefined ? now : (tickedShow(now, line, checked) ?? now),
					show,
				),
			);
		});
	}, [queryClient, projectUid, issueRef]);
	const ticking = useMemo((): BoxTicking | undefined => {
		if (bodyLine === null) return undefined;
		const { queryKey } = issueQuery(projectUid, issueRef);
		const read = (): IssueShow | undefined => queryClient.getQueryData<IssueShow>(queryKey);
		const set = (change: (show: IssueShow) => IssueShow | null): void => {
			queryClient.setQueryData<IssueShow>(queryKey, (show) =>
				show === undefined ? show : (change(show) ?? show),
			);
		};
		return {
			bodyLine,
			tick(line, checked, id) {
				const shown = read();
				if (shown === undefined || tickedShow(shown, line, checked) === null) return;
				// A read on its way would put the old box back over the new one.
				void queryClient.cancelQueries({ queryKey });
				set((show) => tickedShow(show, line, checked));
				setNotice(null);
				const tick = { line, checked };
				pending.current.push(tick);
				const save = beginSave(projectUid, shown.issue.id ?? issueRef);
				const answered = (): void => {
					pending.current = pending.current.filter((entry) => entry !== tick);
				};
				enqueueWrite(projectUid, issueRef, async () => {
					const revision = read()?.issue.revision ?? null;
					const outcome = await service.editIssue({
						scope: { cwd: NO_FOLDER, project: projectUid },
						ref: issueRef,
						task_item: { line, checked },
						...(revision === null ? {} : { expected_revision: revision }),
					});
					answered();
					if (outcome.ok) {
						const now = outcome.value.revision;
						set((show) => ({ ...show, issue: { ...show.issue, revision: now } }));
						save.saved();
						return;
					}
					const refusal = tickRefusal(outcome.error, read()?.issue.id ?? issueRef, id);
					if (refusal.kind === "stale") save.conflict(refusal.message);
					else save.failed(refusal.message, answerLost(outcome));
					if (refusal.kind === "stale") await queryClient.invalidateQueries({ queryKey });
					else set((show) => tickedShow(show, line, !checked));
					setNotice(refusal);
				});
			},
		};
	}, [queryClient, projectUid, issueRef, bodyLine]);
	return { ticking, notice, dismiss: () => setNotice(null) };
}
