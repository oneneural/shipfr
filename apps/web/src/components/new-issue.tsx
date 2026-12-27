import { Dialog } from "@base-ui/react/dialog";
import type { ProjectSummary } from "@shipfr/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter, useRouterState } from "@tanstack/react-router";
import { AlertTriangle, Plus, X } from "lucide-react";
import {
	type ReactElement,
	type ReactNode,
	type RefObject,
	useCallback,
	useEffect,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	docLinksQuery,
	docsQuery,
	issuesQuery,
	projectsQuery,
	service,
	workflowQuery,
} from "../api.ts";
import { viewHref } from "../commands.ts";
import { whenKnown } from "../connection.ts";
import { type CreateEnd, endText, newCreation } from "../creating.ts";
import type { FieldNotice } from "../editing.ts";
import type { MarkdownEditor } from "../editor/markdown-editor.ts";
import { type EditField, editRefusal, epicUidOf, FIELD_LABEL, type FieldValue } from "../edits.ts";
import { otherProjectOf } from "../finding.ts";
import { requestSelect } from "../issue-focus.ts";
import { useIssueRefs } from "../issue-refs.ts";
import { cn } from "../lib/cn.ts";
import { LINK_LINE, type LinkChange, type LinkLine, type LinkNotice } from "../linking.ts";
import {
	draftText,
	emptyDraft,
	hasLink,
	issueNamed,
	type LinkFound,
	type NewIssueDraft,
	newIssueInput,
	placeOf,
	shownDraft,
	titleOf,
	withLink,
	withoutLink,
	withProperty,
} from "../new-issue.ts";
import { beginSave } from "../saves.ts";
import { type Editing, recordName, useFieldChoices } from "../screens/issue-detail.tsx";
import { type NewIssueRequest, newIssue, useShortcuts } from "../shortcuts.ts";
import { projectName, projectRef } from "../state.ts";
import { StatesContext, viewStates } from "../statuses.ts";
import { typedIn, useUnsaved } from "../unsaved.ts";
import { CreateNotice } from "./create-notice.tsx";
import { useEditorLookups, useSettled } from "./editor-lookups.ts";
import { hasTyped } from "./field-forms.tsx";
import { CodedText } from "./hint.tsx";
import { DraftContext, IssueProperties } from "./issue-properties.tsx";
import { AlertDialog } from "./ui/alert-dialog.tsx";
import { Button } from "./ui/button.tsx";
import { Kbd } from "./ui/kbd.tsx";
import { DiscardContent } from "./unsaved.tsx";

/** ⌘↵, or Ctrl ↵ where there is no ⌘. */
const CREATE_KEYS = (): string => (/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘↵" : "Ctrl ↵");

/**
 * The full form of a new issue (SHIP-430.2), one for the app: over whatever screen it is opened on, from the quick-create
 * row, Shift+C or the palette. Closing it, or going elsewhere, asks first once anything is put in it.
 */
export function NewIssueDialog(): ReactElement {
	const request = newIssue.use();
	const pathname = useRouterState({ select: (state) => state.location.pathname });
	const last = useRef(request);
	/** Whether it closes with its issue created, which then takes the focus. */
	const made = useRef(false);
	if (request !== null) {
		last.current = request;
		made.current = false;
	}
	const [text, setText] = useState<string | null>(null);
	const [asking, setAsking] = useState(false);
	const busy = useRef(false);
	/** What follows a created issue, once the dialog is gone and the page under it can take the focus. */
	const after = useRef<(() => void) | null>(null);

	const close = useCallback((): void => {
		setAsking(false);
		setText(null);
		newIssue.set(null);
	}, []);
	// Leaving the screen was asked about already (`LeaveQuestion`): the form goes with it.
	const openedAt = useRef<string | null>(null);
	useEffect(() => {
		if (request === null) openedAt.current = null;
		else if (openedAt.current === null) openedAt.current = pathname;
		else if (openedAt.current !== pathname) close();
	}, [request, pathname, close]);

	return (
		<Dialog.Root
			open={request !== null}
			onOpenChange={(open) => {
				// While it is sent nobody knows yet what leaving would leave.
				if (open || busy.current) return;
				if (text === null) close();
				else setAsking(true);
			}}
			onOpenChangeComplete={(open) => {
				if (open) return;
				after.current?.();
				after.current = null;
			}}
			disablePointerDismissal={text !== null}
		>
			<Dialog.Portal>
				<Dialog.Backdrop className="fixed inset-0 z-50 bg-black/20 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0" />
				<Dialog.Popup
					data-new-issue-dialog=""
					initialFocus={false}
					finalFocus={() => {
						if (made.current) return false;
						const from = last.current?.from;
						return from instanceof HTMLElement && from.isConnected && from !== document.body
							? from
							: true;
					}}
					className={cn(
						"fixed inset-0 z-50 flex flex-col overflow-hidden bg-popover text-popover-foreground text-sm outline-none",
						"sm:inset-auto sm:top-[6vh] sm:left-1/2 sm:max-h-[88vh] sm:w-[60rem] sm:max-w-[calc(100vw-2rem)] sm:-translate-x-1/2 sm:rounded-lg sm:border sm:border-border sm:shadow-popover",
						"transition-[opacity,scale] duration-150 ease-out-expo data-ending-style:duration-100 data-ending-style:ease-in",
						"data-ending-style:scale-[0.98] data-starting-style:scale-[0.98] data-ending-style:opacity-0 data-starting-style:opacity-0",
					)}
				>
					{request === null ? null : (
						<NewIssueForm
							request={request}
							busy={busy}
							onText={setText}
							onDone={(then) => {
								after.current = then;
								made.current = true;
								close();
							}}
						/>
					)}
					<AlertDialog open={asking} onOpenChange={setAsking}>
						<DiscardContent
							texts={text === null ? [] : [{ key: "new-issue", what: "New issue", text }]}
							onDiscard={close}
						/>
					</AlertDialog>
				</Dialog.Popup>
			</Dialog.Portal>
		</Dialog.Root>
	);
}

type NotCreated = Exclude<CreateEnd, { readonly kind: "created" }>;

/** What the last send said, where it is said. */
interface Said {
	readonly title: string | null;
	readonly description: string | null;
	readonly criteria: string | null;
	readonly fields: readonly FieldNotice[];
	readonly links: readonly LinkNotice[];
	/** Over Create. */
	readonly end: NotCreated | null;
	/** Over Create too, when what is wrong is said at its field: which one. */
	readonly at: string | null;
}

const NOTHING_SAID: Said = {
	title: null,
	description: null,
	criteria: null,
	fields: [],
	links: [],
	end: null,
	at: null,
};

const LINE_NAME: Readonly<Record<LinkLine, string>> = {
	waits: "Waits on",
	related: "Related",
	duplicate: "Duplicate of",
	documents: "Docs",
};

/**
 * The form itself: the title, the description with the editor, the acceptance criteria, and the issue page's own
 * properties given the draft in place of an issue. Create sends it all in one write; a refusal is said at its field,
 * writes nothing and keeps everything.
 */
function NewIssueForm({
	request,
	busy,
	onText,
	onDone,
}: {
	request: NewIssueRequest;
	busy: RefObject<boolean>;
	/** What closing the form would drop now. */
	onText: (text: string | null) => void;
	/** The issue is created: `then` shows it once the form is gone. */
	onDone: (then: () => void) => void;
}): ReactElement {
	const { project } = request;
	const queryClient = useQueryClient();
	const router = useRouter();
	const projects = useQuery(projectsQuery).data?.projects;
	const workflow = useQuery(workflowQuery(project.uid)).data;
	const states = useMemo(
		// A new issue can start in any state: the moves between them are a written issue's.
		() => viewStates(workflow?.states).map((state) => ({ ...state, next: "any" as const })),
		[workflow],
	);
	const [creation] = useState(
		() =>
			request.creation ??
			newCreation(
				(input) => service.createIssue(input),
				(key) => beginSave(project.uid, key),
			),
	);
	const [held, setHeld] = useState(() => emptyDraft(project.uid, request.title, request.status));
	// Opened without a state, it starts in the workflow's first, once that is read.
	const first = workflow?.states[0]?.slug ?? null;
	const draft = useMemo(
		() =>
			held.issue.status === null && first !== null
				? { ...held, issue: { ...held.issue, status: first } }
				: held,
		[held, first],
	);
	const latest = useRef(draft);
	latest.current = draft;
	const change = useCallback((next: (draft: NewIssueDraft) => NewIssueDraft): void => {
		// From the draft as it is shown, which may have a state the held one doesn't yet.
		latest.current = next(latest.current);
		setHeld(latest.current);
	}, []);
	const [said, setSaid] = useState<Said>(NOTHING_SAID);
	const [sending, setSending] = useState(false);
	const choices = useFieldChoices(project.uid, draft.issue.labels);
	const { issues } = choices;

	const text = draftText(draft, states, (field, uid) => recordName(choices, field, uid));
	const settle = useUnsaved(typedIn("New issue", text));
	useEffect(() => onText(text), [text, onText]);

	const edit = (field: EditField, value: FieldValue): void => {
		change((now) =>
			withProperty(now, field, value, (parent) => {
				const row = issues?.find(({ uid }) => uid === parent);
				return row === undefined ? null : epicUidOf(row);
			}),
		);
		setSaid((now) => ({ ...now, fields: now.fields.filter((each) => each.field !== field) }));
	};

	/** The links being looked up, which Create waits for: whether each was found. */
	const looking = useRef<Promise<boolean>[]>([]);
	const tell = (line: LinkLine, notice: Omit<LinkNotice, "line"> | null): void =>
		setSaid((now) => ({
			...now,
			links: [
				...now.links.filter((each) => each.line !== line),
				...(notice === null ? [] : [{ ...notice, line }]),
			],
		}));
	const find = async (asked: LinkChange): Promise<LinkFound | null> => {
		const ref = asked.ref ?? "";
		if (asked.kind === "document") {
			const query = docsQuery(project.uid);
			const { documents } = await queryClient.fetchQuery({ ...query, staleTime: 5_000 });
			const found = documents.find(({ path }) => path === ref);
			if (found === undefined) return null;
			const { path, title, mount } = found;
			return { document: { path, title, mount, resolved: true, reason: null } };
		}
		const other = otherProjectOf(ref, projects ?? [], project.uid);
		const query = issuesQuery(other?.uid ?? project.uid);
		const known = queryClient.getQueryData(query.queryKey);
		const issue =
			(known === undefined ? null : issueNamed(known, ref, other)) ??
			issueNamed(await queryClient.fetchQuery({ ...query, staleTime: 0 }), ref, other);
		return issue === null ? null : { issue };
	};
	const link = (asked: LinkChange): void => {
		const line = LINK_LINE[asked.kind];
		tell(line, null);
		if (/^un/.test(asked.kind) || asked.ref === null) {
			change((now) => withoutLink(now, asked));
			return;
		}
		const { ref } = asked;
		const add = async (): Promise<boolean> => {
			try {
				const found = await find(asked);
				if (found === null) {
					const what = asked.kind === "document" ? "document" : "issue";
					tell(line, { kind: "refused", message: `ShipFR finds no ${what} ${ref}.` });
					return false;
				}
				if (hasLink(latest.current, line, found)) {
					tell(line, { kind: "unchanged", message: `${ref} is there already.` });
				} else change((now) => withLink(now, asked, found, states));
				return true;
			} catch {
				tell(line, {
					kind: "refused",
					message: `ShipFR couldn't look for ${ref}, so it wasn't added. Add it again.`,
				});
				return false;
			}
		};
		const adding = add();
		looking.current.push(adding);
		void adding.then(() => {
			looking.current = looking.current.filter((each) => each !== adding);
		});
	};

	const editing: Editing = {
		...choices,
		edit,
		conflict: null,
		notices: said.fields,
		tryAgain: () => undefined,
		keepMine: () => undefined,
		takeTheirs: () => undefined,
		dismiss: (field) =>
			setSaid((now) => ({ ...now, fields: now.fields.filter((each) => each.field !== field) })),
		linking: { link, notices: said.links, dismiss: (line) => tell(line, null) },
	};

	const form = useRef<HTMLFormElement>(null);
	const titleField = useRef<HTMLTextAreaElement>(null);
	const description = useRef<DescriptionHandle>(null);
	// The form opens to be typed in: at the title, or after what the row had.
	useLayoutEffect(() => {
		const field = titleField.current;
		field?.focus({ preventScroll: true });
		field?.setSelectionRange(field.value.length, field.value.length);
	}, []);

	/** Says a refusal, and puts the focus where it can be answered. */
	const [answerAt, setAnswerAt] = useState<string | null>(null);
	useEffect(() => {
		if (answerAt === null || sending) return;
		setAnswerAt(null);
		if (answerAt === "[data-new-description]") {
			description.current?.focus();
			return;
		}
		form.current?.querySelector<HTMLElement>(answerAt)?.focus();
	}, [answerAt, sending]);

	const refuse = (end: NotCreated): void => {
		if (end.kind !== "refused") {
			setSaid({ ...NOTHING_SAID, end });
			// Not the button that makes another issue: a stray Enter then makes none.
			setAnswerAt("[data-create-look], [data-new-create]");
			return;
		}
		const message = endText(end);
		const place = placeOf(end.error);
		switch (place.kind) {
			case "title":
				setSaid({ ...NOTHING_SAID, title: message, at: "Title" });
				setAnswerAt("[data-new-title]");
				return;
			case "description":
				setSaid({
					...NOTHING_SAID,
					// What to do instead goes with it, as where a description is edited.
					description: [message, end.error.hint ?? ""].join(" ").trim(),
					at: "Description",
				});
				setAnswerAt("[data-new-description]");
				return;
			case "criteria":
				setSaid({ ...NOTHING_SAID, criteria: message, at: "Acceptance criteria" });
				setAnswerAt("[data-new-criterion]");
				return;
			case "property": {
				const { field } = place;
				const { reasons } = editRefusal(end.error, "", field);
				// "failed", since a refusal here is never one to override from the CLI: there is no issue to move.
				const notice: FieldNotice = { kind: "failed", field, message, reasons };
				setSaid({ ...NOTHING_SAID, fields: [notice], at: FIELD_LABEL[field] });
				setAnswerAt(`[data-edit="${field}"]`);
				return;
			}
			case "links": {
				const { line } = place;
				setSaid({
					...NOTHING_SAID,
					links: [{ kind: "refused", line, message }],
					at: LINE_NAME[line],
				});
				setAnswerAt(
					`[data-property="${LINE_NAME[line]}"] :is([data-link-remove], [data-edit], input)`,
				);
				return;
			}
			default:
				setSaid({ ...NOTHING_SAID, end });
				setAnswerAt("[data-new-create]");
		}
	};

	const created = async (ref: string): Promise<void> => {
		settle();
		// The list has the new issue before it is asked to select it, wherever the form was opened.
		await queryClient.invalidateQueries({ queryKey: ["project", project.uid] });
		void queryClient.invalidateQueries({ queryKey: docLinksQuery(project.uid).queryKey });
		if (request.onCreated !== null) {
			const { onCreated } = request;
			onDone(() => onCreated(ref));
			return;
		}
		await queryClient
			.fetchQuery({ ...issuesQuery(project.uid), staleTime: 5_000 })
			.catch(() => undefined);
		const href = viewHref(project, "issues");
		onDone(() => {
			if (router.state.location.pathname !== href) void router.navigate({ href });
			requestSelect({ projectUid: project.uid, ref });
		});
	};

	const create = async (): Promise<void> => {
		if (busy.current) return;
		// Typed and not entered yet: it would be left out without a word.
		const open = [...(form.current?.querySelectorAll<HTMLInputElement>("[data-link-add]") ?? [])];
		const unentered = open.find((input) => input.value.trim() !== "");
		if (unentered !== undefined) {
			const line: LinkLine =
				unentered.closest<HTMLElement>("[data-property]")?.dataset.property === "Related"
					? "related"
					: "duplicate";
			tell(line, {
				kind: "refused",
				message: "Press Enter to add this issue, or clear the field.",
			});
			unentered.focus();
			return;
		}
		if (hasTyped()) return;
		if (titleOf(latest.current.title) === "") {
			setSaid({ ...NOTHING_SAID, title: "Give the issue a title.", at: "Title" });
			setAnswerAt("[data-new-title]");
			return;
		}
		busy.current = true;
		setSending(true);
		try {
			// Asked for before Create: without it this would be another issue than the one asked for.
			if ((await Promise.all(looking.current)).includes(false)) return;
			setSaid(NOTHING_SAID);
			const end = await creation.send(newIssueInput(project.uid, latest.current));
			if (end === null) return;
			if (end.kind === "created") await created(end.issue.id ?? end.issue.uid ?? "");
			else refuse(end);
		} finally {
			busy.current = false;
			setSending(false);
		}
	};
	const submit = useRef(create);
	submit.current = create;

	const definition = workflow?.definition_of_done ?? [];
	return (
		<StatesContext.Provider value={states}>
			<form
				ref={form}
				noValidate
				data-new-issue-form=""
				aria-busy={sending}
				onSubmit={(event) => {
					event.preventDefault();
					void create();
				}}
				onKeyDown={(event) => {
					if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
					// A picker opened from here has its own Enter, and is no part of the form's element.
					if (event.defaultPrevented || !event.currentTarget.contains(event.target as Node)) return;
					event.preventDefault();
					if (!event.repeat) void create();
				}}
				className="flex min-h-0 flex-1 flex-col"
			>
				<div className="flex h-12 shrink-0 items-center gap-3 border-b px-5 max-sm:px-4">
					<Dialog.Title className="min-w-0 flex-1 truncate font-medium text-sm">
						New issue <span className="text-muted-foreground">in {projectName(project)}</span>
					</Dialog.Title>
					<Dialog.Close
						aria-label="Close (Escape)"
						className="flex size-7 items-center justify-center rounded-sm text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
					>
						<X className="size-4" strokeWidth={1.5} aria-hidden="true" />
					</Dialog.Close>
				</div>
				<div
					inert={sending}
					data-new-issue-fields=""
					className="flex min-h-0 flex-1 flex-col overflow-y-auto md:flex-row md:overflow-hidden"
				>
					<div className="flex min-w-0 flex-col gap-5 px-5 py-4 max-sm:px-4 md:min-h-[22rem] md:flex-1 md:overflow-y-auto">
						<TitleField
							field={titleField}
							title={draft.title}
							problem={said.title}
							onChange={(title) => {
								change((now) => ({ ...now, title }));
								setSaid((now) => (now.title === null ? now : { ...now, title: null }));
							}}
							onNext={() => description.current?.focus()}
						/>
						<Part title="Description" problem={said.description}>
							<DescriptionField
								handle={description}
								project={project}
								text={draft.description}
								onChange={(next) => {
									change((now) => ({ ...now, description: next }));
									setSaid((now) =>
										now.description === null ? now : { ...now, description: null },
									);
								}}
								onCreate={() => void submit.current()}
							/>
						</Part>
						<Part title="Acceptance criteria" problem={said.criteria}>
							<Criteria
								criteria={draft.criteria}
								onChange={(criteria) => {
									change((now) => ({ ...now, criteria }));
									setSaid((now) => (now.criteria === null ? now : { ...now, criteria: null }));
								}}
							/>
						</Part>
						{definition.length === 0 ? null : (
							<Part title="Definition of Done" problem={null}>
								<div data-new-definition="" className="text-muted-foreground">
									<p>This project adds these to every new issue:</p>
									<ul className="mt-1 list-disc pl-5">
										{definition.map((item) => (
											<li key={item} className="wrap-anywhere">
												{item}
											</li>
										))}
									</ul>
								</div>
							</Part>
						)}
					</div>
					<aside
						aria-label="Properties"
						className="shrink-0 px-5 pb-4 max-md:border-t max-sm:px-4 md:w-80 md:overflow-y-auto md:border-l md:pt-1.5"
					>
						<DraftContext.Provider value={true}>
							<IssueProperties
								shown={shownDraft(draft)}
								project={projectRef(project)}
								final={false}
								editing={editing}
							/>
						</DraftContext.Provider>
					</aside>
				</div>
				<div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-t px-5 py-3 max-sm:px-4">
					<div className="min-w-0 flex-1 basis-64" data-new-issue-said="">
						{said.end !== null ? (
							<CreateNotice
								end={said.end}
								project={projectRef(project)}
								onAgain={() => {
									creation.startOver();
									void create();
								}}
							/>
						) : said.at !== null ? (
							<p role="alert" className="text-destructive">
								Nothing was created. See {said.at}.
							</p>
						) : null}
					</div>
					<div className="ml-auto flex items-center gap-2">
						<Dialog.Close render={<Button variant="ghost" />}>Cancel</Dialog.Close>
						<Button
							type="submit"
							data-new-create=""
							aria-disabled={sending || undefined}
							aria-keyshortcuts="Control+Enter Meta+Enter"
							className={cn(sending && "opacity-50")}
						>
							{sending ? "Creating…" : "Create"}
							<Kbd aria-hidden="true">{CREATE_KEYS()}</Kbd>
						</Button>
					</div>
				</div>
			</form>
		</StatesContext.Provider>
	);
}

function TitleField({
	field,
	title,
	problem,
	onChange,
	onNext,
}: {
	field: RefObject<HTMLTextAreaElement | null>;
	title: string;
	problem: string | null;
	onChange: (title: string) => void;
	/** Enter: a title is one line, so it goes on to the description. */
	onNext: () => void;
}): ReactElement {
	const id = useId();
	return (
		<div className="flex flex-col gap-1">
			<textarea
				ref={field}
				data-new-title=""
				rows={1}
				aria-label="Title"
				aria-required="true"
				aria-invalid={problem !== null || undefined}
				aria-describedby={problem === null ? undefined : id}
				placeholder="Issue title"
				value={title}
				onChange={(event) => onChange(event.target.value)}
				onKeyDown={(event) => {
					if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
					if (event.metaKey || event.ctrlKey) return;
					event.preventDefault();
					if (!event.repeat) onNext();
				}}
				className="field-sizing-content block w-full resize-none rounded-sm bg-transparent font-semibold text-lg leading-7 outline-none placeholder:font-normal placeholder:text-muted-foreground"
			/>
			<ProblemText id={id} text={problem} />
		</div>
	);
}

function Part({
	title,
	problem,
	children,
}: {
	title: string;
	problem: string | null;
	children: ReactNode;
}): ReactElement {
	const id = useId();
	return (
		<section aria-labelledby={id} data-new-part={title} className="flex flex-col gap-1.5">
			<h3 id={id} className="font-medium text-muted-foreground text-xs">
				{title}
			</h3>
			{children}
			<ProblemText id={`${id}-problem`} text={problem} />
		</section>
	);
}

/** What is wrong with a field, under it. */
function ProblemText({ id, text }: { id: string; text: string | null }): ReactElement | null {
	if (text === null) return null;
	return (
		<p id={id} data-new-problem="" className="flex items-start gap-1.5 text-destructive text-sm">
			<AlertTriangle className="mt-0.5 size-3.5 shrink-0" strokeWidth={1.5} aria-hidden="true" />
			<span className="wrap-anywhere min-w-0">
				<CodedText text={text} />
			</span>
		</p>
	);
}

/**
 * The criteria, one field each: Enter adds the next, Backspace in an empty one removes it, so a list is written without
 * leaving the keyboard. Those left empty aren't sent.
 */
function Criteria({
	criteria,
	onChange,
}: {
	criteria: NewIssueDraft["criteria"];
	onChange: (criteria: NewIssueDraft["criteria"]) => void;
}): ReactElement {
	const list = useRef<HTMLUListElement>(null);
	const add = useRef<HTMLButtonElement>(null);
	const nextKey = useRef(1);
	/** Which row takes the focus once it is drawn; null for the button that adds one. */
	const [goTo, setGoTo] = useState<{ readonly key: number | null } | null>(null);
	useLayoutEffect(() => {
		if (goTo === null) return;
		setGoTo(null);
		if (goTo.key === null) add.current?.focus();
		else list.current?.querySelector<HTMLElement>(`[data-new-criterion="${goTo.key}"]`)?.focus();
	}, [goTo]);
	const insert = (at: number): void => {
		const key = nextKey.current;
		nextKey.current += 1;
		onChange([...criteria.slice(0, at), { key, text: "" }, ...criteria.slice(at)]);
		setGoTo({ key });
	};
	const remove = (at: number): void => {
		onChange(criteria.filter((_, index) => index !== at));
		setGoTo({ key: (criteria[at - 1] ?? criteria[at + 1])?.key ?? null });
	};
	return (
		<>
			{criteria.length === 0 ? null : (
				<ul ref={list} className="flex flex-col gap-1.5">
					{criteria.map(({ key, text }, at) => (
						<li key={key} className="flex items-center gap-2">
							<span className="w-9 shrink-0 font-mono text-[12px] text-muted-foreground">
								AC-{at + 1}
							</span>
							<input
								data-new-criterion={key}
								aria-label={`Acceptance criterion ${at + 1}`}
								placeholder="What must be true when it is done"
								value={text}
								onChange={(event) =>
									onChange(
										criteria.map((each) =>
											each.key === key ? { key, text: event.target.value } : each,
										),
									)
								}
								onKeyDown={(event) => {
									if (event.nativeEvent.isComposing || event.metaKey || event.ctrlKey) return;
									if (event.key === "Enter") {
										event.preventDefault();
										if (!event.repeat && text.trim() !== "") insert(at + 1);
									} else if (event.key === "Backspace" && text === "") {
										event.preventDefault();
										if (!event.repeat) remove(at);
									}
								}}
								className="h-8 min-w-0 flex-1 rounded-sm border border-field bg-background px-2 text-sm outline-none focus-visible:border-ring"
							/>
							<Button
								variant="ghost"
								size="icon"
								aria-label={`Remove acceptance criterion ${at + 1}`}
								onClick={() => remove(at)}
							>
								<X strokeWidth={1.5} aria-hidden="true" />
							</Button>
						</li>
					))}
				</ul>
			)}
			<button
				ref={add}
				type="button"
				data-new-criterion-add=""
				onClick={() => insert(criteria.length)}
				className="-mx-1.5 flex h-7 items-center gap-1.5 self-start rounded-sm px-1.5 text-muted-foreground outline-none transition-colors duration-100 ease-out hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-solid"
			>
				<Plus className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
				Add a criterion
			</button>
		</>
	);
}

interface DescriptionHandle {
	readonly focus: () => void;
}

/**
 * The description: a plain text box until it has the focus, then the Markdown editor in its place with the text and the
 * cursor as they are, as a comment's field does it, so opening the form waits for nothing.
 */
function DescriptionField({
	handle,
	project,
	text,
	onChange,
	onCreate,
}: {
	handle: RefObject<DescriptionHandle | null>;
	project: ProjectSummary;
	text: string;
	onChange: (text: string) => void;
	onCreate: () => void;
}): ReactElement {
	const area = useRef<HTMLTextAreaElement>(null);
	const host = useRef<HTMLDivElement>(null);
	const editor = useRef<MarkdownEditor | null>(null);
	const [wanted, setWanted] = useState(false);
	const [edits, setEdits] = useState(false);
	useEffect(() => {
		handle.current = {
			focus: () => {
				if (editor.current !== null) editor.current.focus();
				else area.current?.focus();
			},
		};
		return () => {
			handle.current = null;
		};
	}, [handle]);
	const issueRefs = useIssueRefs(useSettled(text, 300), project.uid);
	const images = useMemo(() => ({ projectUid: project.uid }), [project.uid]);
	const lookups = useEditorLookups(issueRefs, images);
	const now = { text, lookups, onChange, onCreate };
	const latest = useRef(now);
	latest.current = now;

	useEffect(() => {
		if (!wanted) return;
		let cancelled = false;
		let composing = false;
		let mounted: MarkdownEditor | null = null;
		const box = area.current;
		const started = latest.current.text;
		const mount = (loaded: typeof import("../editor/markdown-editor.ts")): void => {
			if (cancelled || host.current === null) return;
			// A word an input method is writing ends in the box it began in.
			if (composing) {
				box?.addEventListener("compositionend", () => setTimeout(() => mount(loaded), 0), {
					once: true,
				});
				return;
			}
			mounted = loaded.mountMarkdownEditor(host.current, {
				text: started,
				label: "Description",
				lookups: latest.current.lookups,
				onChange: (next) => latest.current.onChange(next),
				// Before the editor's own Mod+Enter, which does something else in a table, a list and code.
				keys: [{ key: "Mod-Enter", run: () => latest.current.onCreate() }],
				attributes: { "data-new-description": "" },
			});
			editor.current = mounted;
			// What was typed before it loaded, as a change of its own, so undo takes it back here too.
			mounted.setText(latest.current.text);
			if (box !== null && document.activeElement === box) mounted.focus(box.selectionEnd);
			setEdits(true);
		};
		const begin = (): void => {
			composing = true;
		};
		const end = (): void => {
			composing = false;
		};
		box?.addEventListener("compositionstart", begin);
		box?.addEventListener("compositionend", end);
		whenKnown()
			.then(() => import("../editor/markdown-editor.ts"))
			.then(mount, () => {
				// The text box stays, and works.
			});
		return () => {
			cancelled = true;
			box?.removeEventListener("compositionstart", begin);
			box?.removeEventListener("compositionend", end);
			mounted?.destroy();
			editor.current = null;
		};
	}, [wanted]);
	useEffect(() => {
		editor.current?.setLookups(lookups);
	}, [lookups]);
	// Mod+K is a link's while text is selected or the cursor is in one, and the palette's everywhere else.
	useShortcuts({ palette: () => editor.current?.link() ?? false });

	return (
		<div className="lv-inline relative min-w-0 rounded-md border border-field bg-background px-3 py-2 text-[13px] leading-6 focus-within:border-ring [&_.cm-content]:min-h-24! [&_.cm-editor]:bg-transparent!">
			{edits ? null : (
				<textarea
					ref={area}
					data-new-description=""
					rows={4}
					value={text}
					aria-label="Description"
					placeholder="Why it matters and what to do, in Markdown"
					onFocus={() => setWanted(true)}
					onChange={(event) => onChange(event.target.value)}
					className="field-sizing-content block min-h-24 w-full resize-none bg-transparent outline-none placeholder:text-muted-foreground"
				/>
			)}
			<div ref={host} />
			{edits && text === "" ? (
				<span
					aria-hidden="true"
					className="pointer-events-none absolute top-2 left-3 text-muted-foreground"
				>
					Why it matters and what to do, in Markdown
				</span>
			) : null}
		</div>
	);
}
