import type { IssueContext } from "@shipfr/contracts";

/** The context pack as it is: its Markdown form (ADR 0015), which already ends with a newline. */
export function issueContext(value: IssueContext): string {
	return value.markdown ?? "";
}
