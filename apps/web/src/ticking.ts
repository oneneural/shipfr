import type { IssueShow } from "@shipfr/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { issueQuery, NO_FOLDER, service } from "./api.ts";
import { type TickRefusal, tickedShow, tickRefusal } from "./checklist.ts";
import type { BoxTicking } from "./components/markdown.tsx";

/**
 * Ticking the task-list boxes of the issue a URL names (SHIP-271.8), as in Linear: the box shows its new state at
 * once, and the write follows under the revision the page shows, one box at a time so each sends the revision the
 * last one left. A refusal puts the box back and says why (`notice`): a file changed since the page read it is read
 * again, and a criterion on an issue someone else holds is theirs to tick (ADR 0012). The service writes as the
 * signed-in local user.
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
	const queue = useRef<Promise<void>>(Promise.resolve());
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
				queue.current = queue.current.then(async () => {
					const revision = read()?.issue.revision ?? null;
					const outcome = await service.editIssue({
						scope: { cwd: NO_FOLDER, project: projectUid },
						ref: issueRef,
						task_item: { line, checked },
						...(revision === null ? {} : { expected_revision: revision }),
					});
					if (outcome.ok) {
						const now = outcome.value.revision;
						set((show) => ({ ...show, issue: { ...show.issue, revision: now } }));
						return;
					}
					const refusal = tickRefusal(outcome.error, read()?.issue.id ?? issueRef, id);
					if (refusal.kind === "stale") await queryClient.invalidateQueries({ queryKey });
					else set((show) => tickedShow(show, line, !checked));
					setNotice(refusal);
				});
			},
		};
	}, [queryClient, projectUid, issueRef, bodyLine]);
	return { ticking, notice, dismiss: () => setNotice(null) };
}
