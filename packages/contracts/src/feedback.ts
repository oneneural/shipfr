// Feedback goes to GitHub's issue forms, opened in the person's browser (`shipfr feedback`, the web app's Help menu).
// ShipFR builds the link and sends nothing itself. The forms and their field ids are in the repo's
// `.github/ISSUE_TEMPLATE/`; a field is prefilled by its id as a query parameter, a dropdown by its option's exact text.

/** Where a new issue starts: the chooser lists both forms. */
export const FEEDBACK_NEW_ISSUE_URL = "https://github.com/oneneural/shipfr/issues/new";

/** The issue chooser, for when no form is picked. */
export const FEEDBACK_CHOOSER_URL = `${FEEDBACK_NEW_ISSUE_URL}/choose`;

/** The two forms: a bug report, and an idea (the feature request form). */
export type FeedbackForm = "bug" | "idea";

/** Each form's template file, the `template` query parameter. */
export const FEEDBACK_TEMPLATES: Readonly<Record<FeedbackForm, string>> = {
	bug: "bug_report.yml",
	idea: "feature_request.yml",
};

/**
 * The fields each form has that ShipFR can fill in, by id. The feature form asks for no Node version. Nothing else is
 * ever put in the link: no path, project, doctor output or other content.
 */
export const FEEDBACK_FIELDS: Readonly<Record<FeedbackForm, readonly FeedbackField[]>> = {
	bug: ["version", "os", "node"],
	idea: ["version", "os"],
};

/** A field ShipFR fills in: the ShipFR version, the operating system and the Node version. */
export type FeedbackField = "version" | "os" | "node";

/** The forms' Operating system options, by Node's `process.platform`; any other platform is "Other". */
export const FEEDBACK_OS_OPTIONS: Readonly<Record<string, string>> = {
	darwin: "macOS",
	linux: "Linux",
	win32: "Windows",
};

/** The option for a platform the forms don't list. */
export const FEEDBACK_OS_OTHER = "Other";

/** What `shipfr feedback` answers: the form, its prefilled link, and whether a browser was started. */
export interface FeedbackLink {
	readonly form: FeedbackForm;
	readonly url: string;
	readonly opened: boolean;
}
