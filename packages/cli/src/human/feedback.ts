import type { FeedbackLink } from "@shipfr/contracts";
import type { HumanContext } from "./format.ts";

// Human output of `shipfr feedback`: the link always, so it can be opened elsewhere or copied.

const FORM_NAMES: Readonly<Record<FeedbackLink["form"], string>> = {
	bug: "bug report",
	idea: "feature request",
};

export function feedbackLink(link: FeedbackLink, ctx: HumanContext): string {
	const form = FORM_NAMES[link.form];
	const lead = link.opened
		? `${ctx.style.ok("Opened")} the ${form} form in your browser:`
		: `Open the ${form} form in your browser:`;
	return `${lead}\n${link.url}\nShipFR sends nothing: read the form, then submit it on GitHub.\n`;
}
