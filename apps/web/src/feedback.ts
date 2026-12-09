import {
	FEEDBACK_CHOOSER_URL,
	FEEDBACK_NEW_ISSUE_URL,
	FEEDBACK_TEMPLATES,
} from "@shipfr/contracts";

/**
 * The Help menu's Send feedback link (SHIP-366): GitHub's bug report form filled in with the version the service runs,
 * as `shipfr feedback` fills it in, or the issue chooser while the version is unknown. Only the version goes in it: the
 * OS and Node are the service's machine's, which this page doesn't see, and nothing of a project ever does.
 */
export function feedbackHref(version: string | null | undefined): string {
	if (version === null || version === undefined || version === "") return FEEDBACK_CHOOSER_URL;
	const query = new URLSearchParams({ template: FEEDBACK_TEMPLATES.bug, version });
	return `${FEEDBACK_NEW_ISSUE_URL}?${query.toString()}`;
}

/** The user docs, on the site. */
export const DOCS_HREF = "https://shipfr.dev/docs/";
