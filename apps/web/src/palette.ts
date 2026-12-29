import type { IssueListItem, ProjectSummary } from "@shipfr/contracts";
import {
	type ChoiceList,
	type CommandActions,
	type CommandContext,
	commandsFor,
	type ItemIcon,
	PROJECT_VIEWS,
	type ProjectView,
	type Shortcut,
	viewHref,
} from "./commands.ts";
import { issueRef } from "./issues.ts";
import { type RecoverFrom, recoverView } from "./recent-views.ts";
import { hitHref, hitKey, type PaletteHit } from "./search.ts";
import { projectName } from "./state.ts";

/**
 * What the command palette shows for what is typed (SHIP-299.1): the commands that apply, every project and its views,
 * issues by ID or title, and documents, grouped and ranked. Pure, so the ranking is tested without a page.
 */

/** The palette's groups, in the order they show when nothing is typed. */
type ResultGroup =
	| "goto"
	| "issue"
	| "create"
	| "navigation"
	| "projects"
	| "issues"
	| "documents"
	| "settings"
	| "search";

const GROUP_LABEL: Readonly<Record<ResultGroup, string>> = {
	goto: "Go to",
	issue: "Issue",
	create: "Create",
	navigation: "Navigation",
	projects: "Projects",
	issues: "Issues",
	documents: "Documents",
	settings: "Settings",
	search: "Search",
};

const GROUP_ORDER: readonly ResultGroup[] = [
	"goto",
	"issue",
	"create",
	"navigation",
	"projects",
	"issues",
	"documents",
	"settings",
];

/** What choosing an item does: run something, show a command's choices, or go to a path. */
type PaletteSelect =
	| { readonly kind: "run"; readonly run: (actions: CommandActions) => void }
	| { readonly kind: "choose"; readonly list: ChoiceList }
	| { readonly kind: "open"; readonly href: string; readonly recover?: RecoverFrom };

export interface PaletteItem {
	/** Unique among one list's items. */
	readonly key: string;
	readonly group: ResultGroup;
	readonly title: string;
	/** An ID or a path, shown before the title in the mono face. */
	readonly hint: string | null;
	/** Where it is (a project's name or key), shown after the title. */
	readonly detail: string | null;
	readonly keywords: readonly string[];
	readonly icon: ItemIcon;
	readonly shortcut: Shortcut | null;
	/** The value it has now, in a command's choices. */
	readonly current: boolean;
	readonly select: PaletteSelect;
}

export interface PaletteSection {
	readonly group: ResultGroup;
	readonly label: string;
	readonly items: readonly PaletteItem[];
}

/** The most items a found group (projects, views, issues, documents) shows; commands always show. */
const FOUND_LIMIT = 8;

/** The key of the last row while something is typed: Search everywhere for it. */
export const SEARCH_ALL = "search:all";

/** What the palette reads to search: the project in view's issues (cached) and a search of every project. */
export interface PaletteSources {
	/** The project in view's issues, as its list reads them; empty when none is in view or read yet. */
	readonly issues: readonly IssueListItem[];
	/** The service's search for what is typed, once it answered; undefined before. */
	readonly hits: readonly PaletteHit[] | undefined;
	/** The key of the row the person is on: it stays however many better ones a read brings. */
	readonly keep?: string | null;
}

const NONE: Pick<PaletteItem, "hint" | "detail" | "shortcut" | "current"> = {
	hint: null,
	detail: null,
	shortcut: null,
	current: false,
};

/** The query as matched: trimmed, lower-case, spaces folded. */
function normalize(query: string): string {
	return query.replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * How well one word matches a text, 0 for not at all: the whole text, its start, the start of a word in it (after a
 * space or `-`, `_`, `/`, `.`, so `42` finds `ATL-42`), anywhere in it, or (`initials`) the first letters of its words
 * in order (`gtb` finds Go to Backlog).
 */
export function wordScore(word: string, text: string, initials = false): number {
	if (word === "") return 0;
	const t = text.toLowerCase();
	if (t === word) return 100;
	if (t.startsWith(word)) return 80;
	let at = t.indexOf(word);
	let inside = false;
	while (at > 0) {
		if (/[\s\-_/.·:]/.test(t[at - 1] as string)) return 60;
		inside = true;
		at = t.indexOf(word, at + 1);
	}
	if (inside) return 40;
	if (!initials || word.length < 2) return 0;
	const firsts = t
		.split(/[\s\-_/.·:]+/)
		.filter((part) => part !== "")
		.map((part) => part[0])
		.join("");
	let from = 0;
	for (const char of word) {
		const found = firsts.indexOf(char, from);
		if (found < 0) return 0;
		from = found + 1;
	}
	return 10;
}

/**
 * How well a query matches an item, 0 for not at all. Its ID or path typed exactly scores most. Otherwise the best of
 * the whole query against its title, hint and keywords, and of every word matching one of them (each word must).
 */
export function itemScore(
	query: string,
	item: Pick<PaletteItem, "title" | "hint" | "keywords" | "detail">,
): number {
	const q = normalize(query);
	if (q === "") return 1;
	if (item.hint !== null && item.hint.toLowerCase() === q) return 1000;
	const texts = [item.title, item.hint ?? "", ...item.keywords];
	const whole = Math.max(
		wordScore(q, item.title, true),
		...texts.slice(1).map((text) => wordScore(q, text)),
	);
	const words = q.split(" ");
	if (words.length === 1) return whole;
	// Each word may match the title, the hint, a keyword or where it is ("backlog atlas").
	const all = [...texts, item.detail ?? ""];
	const each = words.map((word) => Math.max(...all.map((text) => wordScore(word, text))));
	const together = each.every((score) => score > 0)
		? each.reduce((sum, score) => sum + score, 0) / each.length
		: 0;
	return Math.max(whole, together);
}

/** An issue of the project in view, opened as a path of its list. */
function localIssue(context: CommandContext, issue: IssueListItem): PaletteItem | null {
	const project = context.project;
	if (project === null) return null;
	const ref = issueRef(issue);
	return {
		...NONE,
		key: `issue:${project.uid}:${ref}`,
		group: "issues",
		title: issue.title ?? "Untitled",
		hint: issue.id,
		detail: project.key ?? projectName(project),
		keywords: issue.labels,
		icon: { kind: "status", status: issue.status },
		select: {
			kind: "open",
			href: `${viewHref(project, "issues")}/issues/${encodeURIComponent(ref)}`,
		},
	};
}

function hitItem(hit: PaletteHit): PaletteItem {
	const detail = hit.project.key ?? projectName(hit.project);
	if (hit.kind === "issue") {
		return {
			...NONE,
			key: `hit:${hitKey(hit)}`,
			group: "issues",
			title: hit.title ?? "Untitled",
			hint: hit.id,
			detail,
			keywords: [],
			icon: { kind: "status", status: hit.status },
			select: { kind: "open", href: hitHref(hit) },
		};
	}
	return {
		...NONE,
		key: `hit:${hitKey(hit)}`,
		group: "documents",
		title: hit.title ?? hit.path,
		hint: hit.path,
		// An archived document (ADR 0027) says so where its project's key goes.
		detail: hit.archived_at === null ? detail : `${detail} · archived`,
		keywords: [],
		icon: { kind: "symbol", name: "document" },
		select: { kind: "open", href: hitHref(hit) },
	};
}

/** The commands that apply, as items; with a query, also each choice of their lists ("Change status to Done"). */
function commandItems(context: CommandContext, typed: boolean): PaletteItem[] {
	const items: PaletteItem[] = [];
	for (const command of commandsFor(context)) {
		const list = command.choose === undefined ? null : command.choose(context);
		items.push({
			...NONE,
			key: `command:${command.id}`,
			group: command.group,
			title: command.title,
			keywords: command.keywords,
			icon: command.icon,
			shortcut: command.shortcut,
			select:
				list !== null
					? { kind: "choose", list }
					: { kind: "run", run: (actions) => command.run?.(context, actions) },
		});
		// A command's choices are found by typing, never listed with nothing typed; a project is found as a project.
		if (!typed || list === null || command.id === "go.project") continue;
		for (const choice of list.choices) {
			if (choice.current) continue;
			items.push({
				...NONE,
				key: `command:${command.id}:${choice.id}`,
				group: command.group,
				title: choice.phrase,
				keywords: [...command.keywords, ...choice.keywords],
				icon: choice.icon,
				select: { kind: "run", run: choice.run },
			});
		}
	}
	return items;
}

/** A project's view: Issues, Backlog and Blocked as you left them (SHIP-337.12), any other at its path. */
function openView(project: ProjectSummary, view: ProjectView): PaletteSelect {
	const href = viewHref(project, view);
	const recover = recoverView(project, view);
	return recover === undefined ? { kind: "open", href } : { kind: "open", href, recover };
}

/** Every project, and every view of each but the one in view (whose views are the Go to commands). */
function projectItems(context: CommandContext): PaletteItem[] {
	const items: PaletteItem[] = [];
	for (const project of context.projects) {
		const name = projectName(project);
		const keywords = [project.key ?? "", "project"].filter((word) => word !== "");
		items.push({
			...NONE,
			key: `project:${project.uid}`,
			group: "projects",
			title: name,
			detail: project.key,
			keywords,
			icon: { kind: "symbol", name: "project" },
			current: project.uid === context.project?.uid,
			// Back where you were in it (SHIP-337.12).
			select: { kind: "open", href: viewHref(project, "issues"), recover: { project } },
		});
		if (project.uid === context.project?.uid) continue;
		for (const entry of PROJECT_VIEWS) {
			items.push({
				...NONE,
				key: `view:${project.uid}:${entry.view}`,
				group: "navigation",
				title: `${entry.label}`,
				detail: name,
				// Found by its name with the project's ("backlog studio"): the project alone finds the project.
				keywords: [],
				icon: { kind: "symbol", name: entry.view },
				select: openView(project, entry.view),
			});
		}
	}
	return items;
}

/**
 * The palette's sections for what is typed. Nothing typed: the commands that apply, by group (the issue's actions
 * first when an issue is in focus). Something typed: every item that matches, each group's best first, groups by
 * their best match; an exact ID or path in its own Go to group at the top; then a search of every project for it.
 */
export function paletteSections(
	context: CommandContext,
	query: string,
	sources: PaletteSources,
): PaletteSection[] {
	const q = normalize(query);
	const typed = q !== "";
	const items = commandItems(context, typed);
	if (typed) {
		items.push(...projectItems(context));
		// The saved views of the project in view (ADR 0031), found by their names or "view".
		for (const view of context.views ?? []) {
			items.push({
				...NONE,
				key: `saved-view:${view.key}`,
				group: "navigation",
				title: view.name,
				detail: "Saved view",
				keywords: ["view", "saved"],
				icon: { kind: "symbol", name: "saved-view" },
				select: { kind: "open", href: view.href },
			});
		}
		const local = new Set<string>();
		for (const issue of sources.issues) {
			const item = localIssue(context, issue);
			if (item === null) continue;
			items.push(item);
			if (issue.uid !== null) local.add(issue.uid);
		}
		for (const hit of sources.hits ?? []) {
			if (hit.kind === "issue" && hit.uid !== null && local.has(hit.uid)) continue;
			items.push(hitItem(hit));
		}
	}
	// The search's own exact matches (an ID, a UID, a path) count as typed exactly; its text matches keep a place.
	const exact = new Set(
		(sources.hits ?? []).filter((hit) => hit.match !== "text").map((hit) => `hit:${hitKey(hit)}`),
	);
	const fromSearch = new Set((sources.hits ?? []).map((hit) => `hit:${hitKey(hit)}`));
	const scored = items.flatMap((item, order) => {
		let score = itemScore(q, item);
		if (exact.has(item.key)) score = 1000;
		// A search hit that matched the body, not the title: after anything matched by name.
		else if (score === 0 && fromSearch.has(item.key)) score = 5;
		if (score === 0) return [];
		const group: ResultGroup =
			score >= 1000 && (item.group === "issues" || item.group === "documents")
				? "goto"
				: item.group;
		return [{ item: { ...item, group }, score, order }];
	});
	const sections: (PaletteSection & { best: number })[] = [];
	for (const group of GROUP_ORDER) {
		const found = scored
			.filter((each) => each.item.group === group)
			.sort((a, b) => (typed ? b.score - a.score : 0) || a.order - b.order);
		if (found.length === 0) continue;
		const limited =
			group === "issue" || group === "create" || group === "settings"
				? found
				: found.filter(
						({ item }, index) => !typed || index < FOUND_LIMIT || item.key === sources.keep,
					);
		sections.push({
			group,
			label: GROUP_LABEL[group],
			items: limited.map((each) => each.item),
			best: limited[0]?.score ?? 0,
		});
	}
	const ordered = typed
		? sections.sort(
				(a, b) => b.best - a.best || GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group),
			)
		: sections;
	if (typed) {
		ordered.push({
			group: "search",
			label: GROUP_LABEL.search,
			best: 0,
			items: [
				{
					...NONE,
					key: SEARCH_ALL,
					group: "search",
					title: `Search everywhere for “${query.trim()}”`,
					keywords: [],
					icon: { kind: "symbol", name: "search" },
					select: { kind: "open", href: `/search?q=${encodeURIComponent(query.trim())}` },
				},
			],
		});
	}
	return ordered.map(({ group, label, items: shown }) => ({ group, label, items: shown }));
}

/** A command's choices for what is typed, the current one marked, and a choice made of the text when it allows one. */
export function choiceSections(list: ChoiceList, query: string): PaletteSection[] {
	const q = normalize(query);
	const found = list.choices
		.map((choice, order) => ({
			choice,
			order,
			score: itemScore(q, { title: choice.title, hint: null, detail: null, keywords: [] }),
		}))
		.filter((each) => each.score > 0)
		.sort((a, b) => (q === "" ? 0 : b.score - a.score) || a.order - b.order)
		.map((each) => each.choice);
	const typed = list.typed?.(query) ?? null;
	const choices = typed === null ? found : [...found, typed];
	if (choices.length === 0) return [];
	return [
		{
			group: "issue",
			label: list.title,
			items: choices.map((choice) => ({
				...NONE,
				key: `choice:${choice.id}`,
				group: "issue",
				title: choice.title,
				keywords: choice.keywords,
				icon: choice.icon,
				current: choice.current,
				select: { kind: "run", run: choice.run },
			})),
		},
	];
}
