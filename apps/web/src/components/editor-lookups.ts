import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { docsQuery, imageQuery, issuesQuery, projectsQuery } from "../api.ts";
import { mayAskNow, useConnection, whenKnown } from "../connection.ts";
import type {
	DiagramAnswer,
	ImageAnswer,
	Lookups,
	Reference,
	Suggester,
	WikiAnswer,
} from "../editor/lookups.ts";
import {
	IMAGE_CHIP_TEXT,
	type ImageChipReason,
	type ImageSource,
	imageAddressOf,
	imageUrl,
} from "../images.ts";
import { ApiError } from "../state.ts";
import { statusLabel } from "../statuses.ts";
import { type Known, type ListName, listsFor, matchesFor } from "../suggestions.ts";
import { useDarkTheme } from "./diagram.tsx";
import { codeSpans } from "./highlight.ts";
import type { IssueRefs } from "./markdown.tsx";
import { splitIssueRefs } from "./markdown-extras.ts";

/** `value` once it has stayed the same for `ms`: for work a person typing shouldn't wait for on each key. */
export function useSettled<T>(value: T, ms: number): T {
	const [settled, setSettled] = useState(value);
	useEffect(() => {
		if (Object.is(value, settled)) return;
		const timer = setTimeout(() => setSettled(value), ms);
		return () => clearTimeout(timer);
	}, [value, settled, ms]);
	return settled;
}

/** The issue and record IDs in a piece of text that the page can name, with the status a rendered body shows. */
export function referencesIn(text: string, refs: IssueRefs): Reference[] {
	const found: Reference[] = [];
	let from = 0;
	for (const part of splitIssueRefs(text, refs.keys, refs.records)) {
		const own = "text" in part ? part.text : "id" in part ? part.id : part.record;
		const to = from + own.length;
		if ("id" in part) {
			const issue = refs.find(part.id);
			if (issue !== null) {
				const status =
					issue.status === null ? "No status" : statusLabel(issue.status, issue.states);
				found.push({ from, to, title: issue.title ?? part.id, status });
			}
		} else if ("record" in part) {
			const record = refs.findRecord?.(part.record) ?? null;
			if (record !== null) found.push({ from, to, title: record.title, status: record.status });
		}
		from = to;
	}
	return found;
}

/** Where a wiki link leads, in the editor's words. */
export function wikiAnswer(target: string, refs: IssueRefs): WikiAnswer {
	const found = refs.findWiki?.(target) ?? null;
	if (found === null) return null;
	if (found.kind === "document") return { title: found.title };
	return {
		missing:
			found.kind === "missing"
				? `No document of this project is “${target}”.`
				: `“${target}” names more than one document: ${found.paths.join(", ")}.`,
	};
}

/** One diagram in both themes: not asked for yet, being drawn, or its answer. */
interface Drawings {
	light: DiagramAnswer | "drawing";
	dark: DiagramAnswer | "drawing";
}

const LIST_NAMES: Readonly<Record<ListName, string>> = { issues: "issues", docs: "documents" };

/**
 * What a project's text can name, for the editor's menu, from the lists the page has read. A list it hasn't is read
 * when a menu first needs it, and `learnt` says when it is there.
 */
function useSuggester(
	{ projectUid, document }: ImageSource,
	away: unknown,
	learnt: () => void,
): Suggester {
	const queryClient = useQueryClient();
	const reads = useRef(new Map<ListName, "loading" | "failed">());
	// biome-ignore lint/correctness/useExhaustiveDependencies: another project's lists, or the service back, start over.
	return useMemo((): Suggester => {
		const own = new Map<ListName, "loading" | "failed">();
		reads.current = own;
		const known = (): Known => {
			const issues = queryClient.getQueryData(issuesQuery(projectUid).queryKey);
			const docs = queryClient.getQueryData(docsQuery(projectUid).queryKey);
			const projects = queryClient.getQueryData(projectsQuery.queryKey)?.projects;
			const key = projects?.find(({ uid }) => uid === projectUid)?.key;
			return {
				key: key ?? issues?.project.key ?? docs?.project.key ?? null,
				issues,
				docs,
				self: document ?? null,
			};
		};
		const read = (name: ListName): Promise<unknown> =>
			name === "issues"
				? queryClient.fetchQuery(issuesQuery(projectUid))
				: queryClient.fetchQuery(docsQuery(projectUid));
		return {
			ask(sought, opening) {
				if (!mayAskNow()) return;
				for (const name of listsFor(sought, known())) {
					const state = own.get(name);
					if (state === "loading" || (state === "failed" && !opening)) continue;
					const { queryKey } = name === "issues" ? issuesQuery(projectUid) : docsQuery(projectUid);
					const cached = queryClient.getQueryState(queryKey);
					// One the page has is read again only when a change made it out of date.
					if (cached?.data !== undefined && !(opening && cached.isInvalidated)) continue;
					own.set(name, "loading");
					void read(name)
						.then(
							() => own.delete(name),
							() => own.set(name, "failed"),
						)
						.then(() => {
							if (reads.current === own) learnt();
						});
				}
			},
			find(sought) {
				const now = known();
				const found = matchesFor(sought, now);
				if (found === null) return null;
				const missing = listsFor(sought, now).filter((name) => now[name] === undefined);
				return { ...found, note: noteOf(missing, own) };
			},
		};
	}, [queryClient, projectUid, document, away, learnt]);
}

/** Why the lists that aren't there aren't. */
function noteOf(
	missing: readonly ListName[],
	reads: ReadonlyMap<ListName, "loading" | "failed">,
): string | null {
	if (missing.length === 0) return null;
	const names = missing.map((name) => LIST_NAMES[name]).join(" and ");
	if (!mayAskNow()) return `ShipFR isn't answering, so its ${names} can't be read`;
	return missing.some((name) => reads.get(name) === "failed")
		? `The project's ${names} couldn't be read`
		: `Loading ${names}…`;
}

/**
 * What the Markdown editor looks up on a page of a project: the issue IDs, record IDs, wiki links and images a rendered
 * body shows, by the same rules, and the code colours. New ones each time the page learns more.
 */
export function useEditorLookups(refs: IssueRefs, images: ImageSource): Lookups {
	const queryClient = useQueryClient();
	// The address of an image names the project and its path, so it is asked for only of this page's own service.
	const { away } = useConnection();
	const [learnt, setLearnt] = useState(0);
	const asked = useRef(new Map<string, ImageAnswer>());
	const mounted = useRef(true);
	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);
	// biome-ignore lint/correctness/useExhaustiveDependencies: another document's images are other files.
	const answers = useMemo(() => {
		asked.current = new Map();
		return asked.current;
	}, [images]);
	const dark = useDarkTheme();
	const drawings = useRef(new Map<string, Drawings>());
	const diagram = useCallback(
		(text: string): DiagramAnswer => {
			const known = drawings.current.get(text) ?? { light: null, dark: null };
			drawings.current.set(text, known);
			const theme = dark ? "dark" : "light";
			if (known[theme] === null) {
				known[theme] = "drawing";
				void whenKnown()
					.then(() => import("../diagram-render.ts"))
					.then(
						async (renderer): Promise<DiagramAnswer> => {
							const drawn = await renderer.drawDiagram(text, dark);
							return drawn.kind === "drawn" ? { svg: drawn.svg } : { failed: drawn.message };
						},
						(): DiagramAnswer => ({
							failed: "The diagram renderer couldn't be loaded. Reload the page to try again.",
						}),
					)
					.then((answer) => {
						known[theme] = answer;
						if (mounted.current) setLearnt((count) => count + 1);
					});
			}
			// The other theme's drawing stays until this one's is ready, as in the reading view.
			const own = known[theme];
			const other = known[dark ? "light" : "dark"];
			return own !== "drawing" ? own : other !== "drawing" ? other : null;
		},
		[dark],
	);
	const more = useCallback(() => {
		if (mounted.current) setLearnt((count) => count + 1);
	}, []);
	const suggest = useSuggester(images, away, more);
	// biome-ignore lint/correctness/useExhaustiveDependencies: new lookups say there is more to draw.
	return useMemo(
		(): Lookups => ({
			references: (text) => referencesIn(text, refs),
			wiki: (target) => wikiAnswer(target, refs),
			image: (address) => {
				const kind = imageAddressOf(address);
				if (kind.kind === "chip") return { refused: IMAGE_CHIP_TEXT[kind.reason] };
				const known = answers.get(address);
				if (known !== undefined) return known;
				if (!mayAskNow()) return null;
				answers.set(address, null);
				void queryClient
					.fetchQuery(imageQuery(images, address))
					.then(
						({ width, height }): ImageAnswer => ({
							src: imageUrl(images, address),
							width,
							height,
						}),
						(error: unknown): ImageAnswer => ({ refused: refusalText(error) }),
					)
					.then((answer) => {
						answers.set(address, answer);
						if (mounted.current) setLearnt((count) => count + 1);
					});
				return null;
			},
			highlight: codeSpans,
			diagram,
			suggest,
		}),
		[refs, images, answers, queryClient, diagram, suggest, learnt, away],
	);
}

function refusalText(error: unknown): string {
	const given = error instanceof ApiError ? error.error.details?.reason : undefined;
	return typeof given === "string" && Object.hasOwn(IMAGE_CHIP_TEXT, given)
		? IMAGE_CHIP_TEXT[given as ImageChipReason]
		: IMAGE_CHIP_TEXT.unreadable;
}
