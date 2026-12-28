import type { QueryClient } from "@tanstack/react-query";
import { type IssueRead, issueQuery, issueRead, NO_FOLDER, service } from "./api.ts";

/**
 * Reads an issue again after a write to its body, and puts it on the page whole: "gone" when it isn't there any more,
 * null when it can't be read now. One read replaces the other and never lies over it, so what the new one doesn't have,
 * such as a review of the plan that was there before (ADR 0026), isn't kept from the old.
 */
export async function readIssueAgain(
	queryClient: QueryClient,
	projectUid: string,
	issueRef: string,
): Promise<IssueRead | "gone" | null> {
	const { queryKey } = issueQuery(projectUid, issueRef);
	const again = await service.showIssue({
		scope: { cwd: NO_FOLDER, project: projectUid },
		ref: issueRef,
	});
	if (!again.ok) return again.error.code.startsWith("not_found") ? "gone" : null;
	await queryClient.cancelQueries({ queryKey });
	const read = issueRead(again.value, again.warnings);
	queryClient.setQueryData<IssueRead>(queryKey, read);
	void queryClient.invalidateQueries({ queryKey });
	return read;
}
