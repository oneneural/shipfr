import { answerLost } from "@shipfr/client";
import type {
	AddGitLinkInput,
	GitLinkKind,
	GitLinkView,
	IssueGitLinks as Links,
} from "@shipfr/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
	AlertTriangle,
	GitBranch,
	GitCommitHorizontal,
	GitMerge,
	GitPullRequest,
	Plus,
	X,
} from "lucide-react";
import {
	type KeyboardEvent,
	type ReactElement,
	type ReactNode,
	useId,
	useRef,
	useState,
} from "react";
import { gitLinksQuery, issueQuery, NO_FOLDER, service } from "../api.ts";
import { newKey } from "../edits.ts";
import {
	ADD_KINDS,
	addInput,
	canMarkMerged,
	changeNotice,
	derivedText,
	linkAuthor,
	linkProof,
	linkRepository,
	linkTarget,
	mergedInput,
	NOT_PROOF,
	recordText,
	refusedField,
	removeInput,
} from "../git-links.ts";
import { fullTime, shortTime } from "../issues.ts";
import { cn } from "../lib/cn.ts";
import { fieldsText, typedIn, useUnsaved } from "../unsaved.ts";
import { Button } from "./ui/button.tsx";

const INPUT =
	"h-7 min-w-0 rounded-sm border border-field bg-background px-2 text-sm focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2 focus-visible:outline-solid";

const PLACEHOLDER: Readonly<Record<GitLinkKind, string>> = {
	branch: "atl-42-share-links",
	commit: "3310adc9e1f0",
	pull_request: "https://github.com/acme/atlas/pull/812",
};

/** What the page is asking for: nothing, a new link, or marking merged or removing one link. */
type Asking =
	| null
	| { readonly kind: "add" }
	| { readonly kind: "merge"; readonly link: GitLinkView }
	| { readonly kind: "remove"; readonly link: GitLinkView };

interface Problem {
	readonly message: string;
	readonly field: "value" | "note" | "merge_commit" | null;
}

/**
 * The issue's Git links on its page (ADR 0028, call F): each current link with its proof wording, the records with
 * errors, the links its executions name, and the history on demand. A person adds a branch, a commit or a pull
 * request's URL as told, marks a pull request merged (with its merge commit, optionally) and removes a link, as the
 * local user from the web (ADR 0020). A refusal shows in place, at the field it names. Live through the issue's read,
 * which any change in the project reads again, a link file edited outside ShipFR included.
 */
export function IssueGitLinks({
	projectUid,
	issueRef,
	issueId,
	links,
	writable,
	onFirst,
}: {
	projectUid: string;
	/** The issue as the URL names it: the key its reads are cached under. */
	issueRef: string;
	issueId: string;
	links: Links;
	/** Whether the page may write (an archived project's issues are only read). */
	writable: boolean;
	/** Told when the issue got its first link, which then has a line among its records. */
	onFirst?: () => void;
}): ReactElement | null {
	const queryClient = useQueryClient();
	const [asking, setAsking] = useState<Asking>(null);
	const [addKind, setAddKind] = useState<GitLinkKind>("branch");
	const [value, setValue] = useState("");
	const [note, setNote] = useState("");
	const [mergeCommit, setMergeCommit] = useState("");
	const [sending, setSending] = useState(false);
	const [problem, setProblem] = useState<Problem | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const [showHistory, setShowHistory] = useState(false);
	const valueRef = useRef<HTMLInputElement>(null);
	const noteRef = useRef<HTMLInputElement>(null);
	const mergeRef = useRef<HTMLInputElement>(null);
	const addRef = useRef<HTMLButtonElement>(null);
	const ids = { kind: useId(), value: useId(), note: useId(), merge: useId() };
	const history = useQuery({ ...gitLinksQuery(projectUid, issueRef), enabled: showHistory });
	const scope = { cwd: NO_FOLDER, project: projectUid };
	useUnsaved(
		asking?.kind === "add"
			? typedIn("New Git link", fieldsText({ Link: value, Note: note }))
			: asking?.kind === "merge"
				? typedIn("Merge commit", mergeCommit)
				: null,
	);

	/** Nothing to show yet: only the way to add a link. */
	const empty = links.records === 0 && links.derived.length === 0 && links.invalid.length === 0;
	if (empty && !writable) return null;

	const close = (): void => {
		setAsking(null);
		setProblem(null);
		setValue("");
		setNote("");
		setMergeCommit("");
	};

	const ask = (next: Asking): void => {
		close();
		setNotice(null);
		setAsking(next);
	};

	const cancelOnEscape = (event: KeyboardEvent): void => {
		if (event.key !== "Escape") return;
		event.stopPropagation();
		const wasAdding = asking?.kind === "add";
		close();
		if (wasAdding) addRef.current?.focus();
	};

	const send = async (input: AddGitLinkInput): Promise<void> => {
		setSending(true);
		setProblem(null);
		setNotice(null);
		let outcome = await service.addGitLink(input);
		// The answer was lost, so it may have landed: the same key and input are safe to send once more.
		if (answerLost(outcome)) outcome = await service.addGitLink(input);
		setSending(false);
		void queryClient.invalidateQueries({ queryKey: issueQuery(projectUid, issueRef).queryKey });
		if (!outcome.ok) {
			const field = refusedField(outcome.error.details);
			setProblem({ message: outcome.error.message, field });
			const at =
				field === "note"
					? noteRef.current
					: field === "merge_commit"
						? mergeRef.current
						: field === "value"
							? valueRef.current
							: null;
			at?.focus();
			return;
		}
		const wasAdding = asking?.kind === "add";
		close();
		setNotice(changeNotice(outcome.value.change));
		if (wasAdding) addRef.current?.focus();
		if (empty) onFirst?.();
	};

	const problemView =
		problem === null ? null : (
			<Notice data="problem" tone="problem">
				{problem.message}
			</Notice>
		);

	return (
		<section
			{...(empty ? {} : { id: "git-links", tabIndex: -1 })}
			aria-label="Git links"
			data-git-links=""
			className="flex scroll-mt-4 flex-col gap-1 outline-none"
		>
			{empty ? null : <p className="text-muted-foreground text-xs">{NOT_PROOF}</p>}
			{empty ? null : links.current.length === 0 && links.invalid.length === 0 ? (
				<p className="py-1 text-muted-foreground text-sm">
					{links.records === 0 ? "No Git links recorded yet." : "No current Git links."}
				</p>
			) : (
				<ul data-git-link-list="" className="flex flex-col">
					{links.current.map((link) => (
						<li
							key={link.file}
							data-git-link={link.id}
							data-git-link-kind={link.kind ?? ""}
							className="flex flex-col gap-0.5 border-b py-1.5 text-sm last:border-b-0"
						>
							<LinkLine link={link}>
								{writable && asking === null ? (
									<span className="-my-1 flex shrink-0 items-center gap-1">
										{canMarkMerged(link) ? (
											<Button
												size="sm"
												variant="ghost"
												data-git-link-merge=""
												onClick={() => ask({ kind: "merge", link })}
											>
												<GitMerge strokeWidth={1.5} aria-hidden="true" />
												Mark merged
											</Button>
										) : null}
										<Button
											size="icon"
											variant="ghost"
											data-git-link-remove=""
											aria-label={`Remove ${linkTarget(link)}`}
											title="Remove"
											onClick={() => ask({ kind: "remove", link })}
										>
											<X strokeWidth={1.5} aria-hidden="true" />
										</Button>
									</span>
								) : null}
							</LinkLine>
							{asking?.kind === "merge" && asking.link.file === link.file ? (
								<form
									data-git-link-merge-form=""
									className="mt-1 ml-6 flex flex-wrap items-end gap-2 rounded-sm border p-2"
									onKeyDown={cancelOnEscape}
									onSubmit={(event) => {
										event.preventDefault();
										void send(mergedInput(scope, issueRef, link.id, mergeCommit, newKey()));
									}}
								>
									<label htmlFor={ids.merge} className="flex min-w-48 flex-1 flex-col gap-1">
										<span className="text-muted-foreground text-xs">Merge commit (optional)</span>
										<input
											id={ids.merge}
											ref={mergeRef}
											data-git-link-merge-commit=""
											// biome-ignore lint/a11y/noAutofocus: the form opens on a click, where typing goes next.
											autoFocus
											value={mergeCommit}
											spellCheck={false}
											autoComplete="off"
											placeholder="3310adc9e1f0"
											aria-invalid={problem?.field === "merge_commit"}
											onChange={(event) => setMergeCommit(event.target.value)}
											className={cn(INPUT, "font-mono")}
										/>
									</label>
									<Button size="sm" type="submit" data-git-link-merge-send="" disabled={sending}>
										Mark {linkTarget(link)} merged
									</Button>
									<Button size="sm" variant="ghost" onClick={close}>
										Cancel
									</Button>
								</form>
							) : null}
							{asking?.kind === "remove" && asking.link.file === link.file ? (
								<form
									data-git-link-remove-form=""
									className="mt-1 ml-6 flex flex-wrap items-center gap-2 rounded-sm border p-2"
									onKeyDown={cancelOnEscape}
									onSubmit={(event) => {
										event.preventDefault();
										void send(removeInput(scope, issueRef, link.id, newKey()));
									}}
								>
									<span className="flex-1">
										Remove {linkTarget(link)} from {issueId}? Its records stay as history.
									</span>
									<Button
										size="sm"
										variant="outline"
										type="submit"
										data-git-link-remove-send=""
										// A filled destructive button falls below 4.5:1 in dark: the word carries the colour.
										className="text-destructive"
										autoFocus
										disabled={sending}
									>
										Remove
									</Button>
									<Button size="sm" variant="ghost" onClick={close}>
										Cancel
									</Button>
								</form>
							) : null}
						</li>
					))}
					{links.invalid.map((link) => (
						<li
							key={link.file}
							data-git-link={link.id}
							data-git-link-invalid=""
							className="flex flex-col gap-0.5 border-b py-1.5 text-sm last:border-b-0"
						>
							<span className="flex flex-wrap items-baseline gap-x-2">
								<span className="font-mono text-[12px]">{link.id}</span>
								<span className="text-destructive">Has errors, not counted</span>
							</span>
							{link.diagnostics.map((diagnostic) => (
								<span
									key={`${diagnostic.code}:${diagnostic.line ?? ""}:${diagnostic.message}`}
									className="text-muted-foreground"
								>
									{diagnostic.message}
								</span>
							))}
						</li>
					))}
				</ul>
			)}
			{asking?.kind === "merge" || asking?.kind === "remove" ? problemView : null}
			{notice === null ? null : <Notice data="unchanged">{notice}</Notice>}
			{links.derived.length === 0 ? null : (
				<div data-git-links-derived="" className="flex flex-col pt-1 text-sm">
					<span className="text-muted-foreground text-xs">
						From executions (derived, not records)
					</span>
					{links.derived.map((link) => (
						<span
							key={`${link.execution}:${link.entry}`}
							data-git-link-derived={link.execution}
							className="flex flex-wrap items-baseline gap-x-2 py-1"
						>
							<span className="font-mono text-[12px]">{link.execution}</span>
							<span>{derivedText(link)}</span>
							{link.at === null ? null : (
								<time
									dateTime={link.at}
									title={fullTime(link.at)}
									className="text-muted-foreground"
								>
									{shortTime(link.at)}
								</time>
							)}
						</span>
					))}
				</div>
			)}
			{asking?.kind === "add" ? (
				<form
					data-git-link-add-form=""
					className="mt-1 flex flex-col gap-2 rounded-sm border p-2 text-sm"
					onKeyDown={cancelOnEscape}
					onSubmit={(event) => {
						event.preventDefault();
						void send(addInput(scope, issueRef, addKind, value, note, newKey()));
					}}
				>
					<div className="flex flex-wrap items-end gap-2">
						<label htmlFor={ids.kind} className="flex flex-col gap-1">
							<span className="text-muted-foreground text-xs">Kind</span>
							<select
								id={ids.kind}
								data-git-link-kind-select=""
								value={addKind}
								onChange={(event) => setAddKind(event.target.value as GitLinkKind)}
								className={INPUT}
							>
								{ADD_KINDS.map((each) => (
									<option key={each.kind} value={each.kind}>
										{each.label}
									</option>
								))}
							</select>
						</label>
						<label htmlFor={ids.value} className="flex min-w-48 flex-1 flex-col gap-1">
							<span className="text-muted-foreground text-xs">
								{ADD_KINDS.find((each) => each.kind === addKind)?.label}
							</span>
							<input
								id={ids.value}
								ref={valueRef}
								data-git-link-value=""
								// biome-ignore lint/a11y/noAutofocus: the form opens on a click, where typing goes next.
								autoFocus
								required
								value={value}
								spellCheck={false}
								autoComplete="off"
								placeholder={PLACEHOLDER[addKind]}
								aria-invalid={problem?.field === "value"}
								onChange={(event) => setValue(event.target.value)}
								className={cn(INPUT, "font-mono")}
							/>
						</label>
					</div>
					<label htmlFor={ids.note} className="flex flex-col gap-1">
						<span className="text-muted-foreground text-xs">Note (optional)</span>
						<input
							id={ids.note}
							ref={noteRef}
							data-git-link-note=""
							value={note}
							aria-invalid={problem?.field === "note"}
							onChange={(event) => setNote(event.target.value)}
							className={INPUT}
						/>
					</label>
					{problemView}
					<div className="flex gap-2">
						<Button
							size="sm"
							type="submit"
							data-git-link-add-send=""
							disabled={sending || value.trim() === ""}
						>
							Link
						</Button>
						<Button
							size="sm"
							variant="ghost"
							onClick={() => {
								close();
								addRef.current?.focus();
							}}
						>
							Cancel
						</Button>
					</div>
				</form>
			) : null}
			<div className="flex flex-wrap items-center gap-1 pt-1">
				{writable && asking?.kind !== "add" ? (
					<Button
						ref={addRef}
						size="sm"
						variant="ghost"
						data-git-link-add=""
						onClick={() => ask({ kind: "add" })}
					>
						<Plus strokeWidth={1.5} aria-hidden="true" />
						Link a branch, commit or PR
					</Button>
				) : null}
				{links.records > 0 ? (
					<Button
						size="sm"
						variant="ghost"
						data-git-link-history-toggle=""
						aria-expanded={showHistory}
						onClick={() => setShowHistory((shown) => !shown)}
					>
						{showHistory ? "Hide history" : `History (${links.records} records)`}
					</Button>
				) : null}
			</div>
			{showHistory ? <History list={history.data?.records} failed={history.error} /> : null}
		</section>
	);
}

/** One current link on a line: its kind's icon, what it names, its repository, proof, who and when, and its ID. */
function LinkLine({ link, children }: { link: GitLinkView; children?: ReactNode }): ReactElement {
	const repository = linkRepository(link);
	const proof = linkProof(link);
	return (
		<div className="flex items-start gap-2">
			<KindIcon kind={link.kind} />
			<div className="flex min-w-0 flex-1 flex-col gap-0.5">
				<span className="flex flex-wrap items-baseline gap-x-2">
					<Target link={link} />
					{repository === null || link.kind === "pull_request" ? null : (
						<span className="text-muted-foreground">{repository}</span>
					)}
					{proof === "" ? null : <span data-git-link-proof="">{proof}</span>}
					<span className="text-muted-foreground">
						{link.source === "checkout" ? "read" : "told"} by {linkAuthor(link)}
					</span>
					{link.created_at === null ? null : (
						<time
							dateTime={link.created_at}
							title={fullTime(link.created_at)}
							className="text-muted-foreground"
						>
							{shortTime(link.created_at)}
						</time>
					)}
					<span className="font-mono text-[12px] text-muted-foreground">{link.id}</span>
				</span>
				{link.subject === null ? null : <span className="break-words">{link.subject}</span>}
				{link.paths.length === 0 ? null : (
					<span className="break-words text-muted-foreground">
						{link.paths.length} changed {link.paths.length === 1 ? "path" : "paths"}
						{link.base === null ? "" : ` since ${link.base}`}
						{link.paths_truncated > 0 ? ` (and ${link.paths_truncated} more)` : ""}:{" "}
						{link.paths.join(", ")}
					</span>
				)}
				{link.note === null ? null : (
					<span className="whitespace-pre-wrap break-words">{link.note}</span>
				)}
			</div>
			{children}
		</div>
	);
}

/** What a link names; a pull request's URL opens in a new tab (only `https`, as core keeps it). */
function Target({ link }: { link: GitLinkView }): ReactElement {
	const text = linkTarget(link);
	if (link.kind === "pull_request" && link.url?.startsWith("https://") === true) {
		return (
			<a
				href={link.url}
				target="_blank"
				rel="noopener noreferrer"
				data-git-link-target=""
				title={link.url}
				className="font-medium underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2 focus-visible:outline-solid"
			>
				{text}
			</a>
		);
	}
	return (
		<span data-git-link-target="" className="font-medium font-mono text-[13px]">
			{text}
		</span>
	);
}

function KindIcon({ kind }: { kind: GitLinkKind | null }): ReactElement {
	const Icon =
		kind === "pull_request" ? GitPullRequest : kind === "commit" ? GitCommitHorizontal : GitBranch;
	return (
		<Icon
			className="mt-0.5 size-4 shrink-0 text-muted-foreground"
			strokeWidth={1.5}
			aria-hidden="true"
		/>
	);
}

/** Every record, oldest first: what each did, who told it and when; removals and records with errors included. */
function History({
	list,
	failed,
}: {
	list: readonly GitLinkView[] | undefined;
	failed: Error | null;
}): ReactElement {
	if (failed !== null) {
		return (
			<Notice data="history" tone="problem">
				The history can't be read: {failed.message}
			</Notice>
		);
	}
	if (list === undefined) {
		return <p className="py-1 text-muted-foreground text-sm">Reading the history…</p>;
	}
	return (
		<ol
			data-git-link-history=""
			aria-label="Git link history"
			className="flex flex-col border-l pl-3"
		>
			{list.map((link) => (
				<li
					key={link.file}
					data-git-link-record={link.id}
					className="flex flex-col gap-0.5 py-1 text-sm"
				>
					<span className="flex flex-wrap items-baseline gap-x-2">
						<span className="font-mono text-[12px] text-muted-foreground">{link.id}</span>
						<span className="font-medium">{linkTarget(link)}</span>
						<span>{recordText(link)}</span>
						<span className="text-muted-foreground">by {linkAuthor(link)}</span>
						{link.created_at === null ? null : (
							<time
								dateTime={link.created_at}
								title={fullTime(link.created_at)}
								className="text-muted-foreground"
							>
								{shortTime(link.created_at)}
							</time>
						)}
					</span>
					{link.note === null ? null : (
						<span className="whitespace-pre-wrap break-words text-muted-foreground">
							{link.note}
						</span>
					)}
				</li>
			))}
		</ol>
	);
}

function Notice({
	children,
	data,
	tone,
}: {
	children: ReactNode;
	data: string;
	tone?: "problem";
}): ReactElement {
	return (
		<div
			role={tone === "problem" ? "alert" : "status"}
			data-git-links-notice={data}
			className="flex items-start gap-2 rounded-sm border px-3 py-2 text-sm"
		>
			<AlertTriangle
				className={cn(
					"mt-0.5 size-4 shrink-0",
					tone === "problem" ? "text-destructive" : "text-muted-foreground",
				)}
				strokeWidth={1.5}
				aria-hidden="true"
			/>
			<span className="min-w-0 flex-1">{children}</span>
		</div>
	);
}
