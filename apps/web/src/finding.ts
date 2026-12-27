import type {
	DocList,
	IssueList,
	IssueStatus,
	MilestoneSummary,
	ProjectSummary,
	WorkflowCategory,
} from "@shipfr/contracts";
import { byWork, inWorkOrder } from "./milestones.ts";
import { statusCategory, statusLabel } from "./statuses.ts";
import { matchesFor } from "./suggestions.ts";

/**
 * What a picker that is typed in offers (SHIP-430.1): the issues, documents or milestones that match, the best first.
 * Issues and documents are matched and ranked as the editor's menu does it (`suggestions.ts`), so words find the same
 * thing in both. Pure, over the lists the page reads anyway.
 */

/** One choice. */
export interface Found {
	/** What the edit names it by: a UID, a document's path, or an ID as it was typed. */
	readonly key: string;
	/** Its readable ID, shown before its title. */
	readonly id: string | null;
	readonly title: string;
	/** Said after the title, muted. */
	readonly detail: string | null;
	/** An issue's status, as its own project has it. */
	readonly status: {
		readonly slug: IssueStatus;
		readonly label: string;
		readonly category: WorkflowCategory;
	} | null;
}

export interface FoundList {
	readonly options: readonly Found[];
	/** How many match in all. */
	readonly total: number;
	/** Why there may be more than this: still loading, or not to be had. */
	readonly note: string | null;
}

const NOTHING: FoundList = { options: [], total: 0, note: null };

/** An issue's readable ID, typed in full. */
const ISSUE_ID = /^[a-z][a-z0-9]*-[1-9][0-9]*(\.[1-9][0-9]*)*$/i;

/**
 * The project's issues for what is typed, without those `left` out (their UIDs). An ID typed in full that isn't offered
 * can be chosen as it is: the list may be behind, or not be read, and core says what is wrong with it.
 */
export function findIssues(
	list: IssueList | undefined,
	typed: string,
	left: readonly string[],
	from: string | null = null,
): FoundList {
	const query = typed.trim();
	const asTyped: readonly Found[] = ISSUE_ID.test(query)
		? [
				{
					key: query.toUpperCase(),
					id: query.toUpperCase(),
					title: "Use this ID",
					detail: null,
					status: null,
				},
			]
		: [];
	if (list === undefined) {
		return { options: asTyped, total: asTyped.length, note: "Loading issues…" };
	}
	const issues = list.issues.filter(({ uid }) => uid === null || !left.includes(uid));
	const matches = matchesFor(
		{ by: "any", text: query },
		{
			key: null,
			// The list as it is when nothing is left out: what is made from it is kept with it.
			issues: issues.length === list.issues.length ? list : { ...list, issues },
			docs: undefined,
			self: null,
		},
	);
	if (matches === null) return NOTHING;
	const options = matches.options.map(({ key: id, title }): Found => {
		const issue = issues.find((each) => each.id === id);
		const slug = issue?.status ?? null;
		return {
			// Another project's issue has no UID that this one could name it by alone.
			key: from === null ? (issue?.uid ?? id) : id,
			id,
			title,
			detail: from,
			status:
				slug === null
					? null
					: {
							slug,
							label: statusLabel(slug, list.states),
							category: statusCategory(slug, list.states) ?? "unstarted",
						},
		};
	});
	const named = options.some(({ id }) => id?.toLowerCase() === query.toLowerCase());
	return {
		// First, since Enter takes the first: ATL-1 typed in full never means ATL-10.
		options: named ? options : [...asTyped, ...options],
		total: matches.total,
		note: null,
	};
}

/** The other registered project whose key is typed, as in `WEB-7`; null for this one's, and for a key nobody has. */
export function otherProjectOf<P extends Pick<ProjectSummary, "uid" | "key">>(
	typed: string,
	projects: readonly P[],
	own: string,
): P | null {
	const key = /^\s*([a-z][a-z0-9]*)-/i.exec(typed)?.[1]?.toUpperCase();
	if (key === undefined) return null;
	const found = projects.find((project) => project.key?.toUpperCase() === key);
	return found === undefined || found.uid === own ? null : found;
}

/** The project's documents for what is typed, by title, record ID or path, without the paths `left` out. */
export function findDocuments(
	list: DocList | undefined,
	typed: string,
	left: readonly string[],
	failed = false,
): FoundList {
	if (list === undefined) {
		return {
			...NOTHING,
			note: failed ? "The project's documents couldn't be read." : "Loading documents…",
		};
	}
	const gone = new Set(left.map((path) => path.normalize("NFC")));
	const documents = list.documents.filter(({ path }) => !gone.has(path.normalize("NFC")));
	const matches = matchesFor(
		{ by: "any", text: typed },
		{
			key: null,
			issues: undefined,
			docs: documents.length === list.documents.length ? list : { ...list, documents },
			self: null,
		},
	);
	if (matches === null) return NOTHING;
	return {
		options: matches.options.map(({ key, id, title }) => ({
			key,
			id,
			title,
			detail: key,
			status: null,
		})),
		total: matches.total,
		note: null,
	};
}

/**
 * The project's milestones for what is typed, all that match: open ones first, in the project's order. Each word typed
 * starts its ID or a word of its title.
 */
export function findMilestones(
	milestones: readonly MilestoneSummary[] | undefined,
	typed: string,
): FoundList {
	if (milestones === undefined) return { ...NOTHING, note: "Loading milestones…" };
	const { current } = byWork(milestones);
	const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
	const options = inWorkOrder(milestones).flatMap((milestone): Found[] => {
		const { uid, id, title, status } = milestone;
		if (uid === null) return [];
		const names = `${id ?? ""} ${title ?? ""}`.toLowerCase().split(/\s+/);
		if (!words.every((word) => names.some((name) => name.startsWith(word)))) return [];
		return [
			{
				key: uid,
				id,
				title: title ?? "Untitled",
				detail: status === "done" ? "Done" : milestone === current ? "Current" : null,
				status: null,
			},
		];
	});
	// An ID typed in full is the one Enter takes, though a done milestone's.
	const exact = ({ id }: Found): number => Number(id?.toLowerCase() === typed.trim().toLowerCase());
	options.sort((a, b) => exact(b) - exact(a));
	return { options, total: options.length, note: null };
}
