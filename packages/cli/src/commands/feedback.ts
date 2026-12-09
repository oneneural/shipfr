import {
	FEEDBACK_FIELDS,
	FEEDBACK_NEW_ISSUE_URL,
	FEEDBACK_OS_OPTIONS,
	FEEDBACK_OS_OTHER,
	FEEDBACK_TEMPLATES,
	type FeedbackField,
	type FeedbackForm,
} from "@shipfr/contracts";
import type { Command } from "commander";
import * as human from "../human.ts";
import type { Runner } from "../runner.ts";

// `shipfr feedback` (SHIP-366): opens GitHub's bug report or feature request form in the browser, filled in with the
// ShipFR, OS and Node versions. It builds a link and nothing else: no project, no service, no request of its own. The
// person reads the form and sends it, or not.
export function registerFeedback(cli: Runner, program: Command): void {
	program
		.command("feedback")
		.description(
			"report a bug or suggest an idea on GitHub: opens the form in your browser with the ShipFR, OS and Node versions filled in. ShipFR sends nothing; you read the form and send it",
		)
		.option("--bug", "the bug report form (the default)")
		.option("--idea", "the feature request form")
		.option("--no-browser", "print the form's link instead of opening a browser")
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "feedback";
			const options = command.optsWithGlobals<{
				bug?: true;
				idea?: true;
				browser: boolean;
				project?: string;
			}>();
			if (command.args.length > 0) {
				return cli.usage(`feedback takes no argument: ${command.args[0]}.`);
			}
			if (options.project !== undefined) return cli.usage("feedback takes no --project.");
			if (options.bug === true && options.idea === true) {
				return cli.usage("Pick one form: --bug or --idea.");
			}
			const form: FeedbackForm = options.idea === true ? "idea" : "bug";
			const url = feedbackUrl(form, { version: cli.io.version, ...cli.io.host });
			const opened = options.browser ? await cli.io.browser.open(url) : false;
			cli.report(
				"feedback",
				{
					ok: true,
					value: { form, url, opened },
					warnings:
						opened || !options.browser
							? []
							: [
									{
										code: "browser.open_failed",
										severity: "warning",
										message: "No browser could be started; open the link above yourself.",
									},
								],
				},
				(value, here) => human.feedbackLink(value, here),
			);
		});
}

/**
 * The form's link, filled in with what the form asks for and ShipFR knows: its version, the OS option for the platform
 * and the Node version. Nothing else goes in it.
 */
export function feedbackUrl(
	form: FeedbackForm,
	machine: { readonly version: string; readonly platform?: string; readonly node?: string },
): string {
	const values: Readonly<Record<FeedbackField, string | undefined>> = {
		version: machine.version,
		os:
			machine.platform === undefined
				? undefined
				: (FEEDBACK_OS_OPTIONS[machine.platform] ?? FEEDBACK_OS_OTHER),
		node: machine.node,
	};
	const query = new URLSearchParams({ template: FEEDBACK_TEMPLATES[form] });
	for (const field of FEEDBACK_FIELDS[form]) {
		const value = values[field];
		if (value !== undefined && value !== "") query.set(field, value);
	}
	return `${FEEDBACK_NEW_ISSUE_URL}?${query.toString()}`;
}
