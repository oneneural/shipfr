import type { Blocker } from "@shipfr/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Info, X } from "lucide-react";
import { type ReactElement, useCallback, useEffect, useRef, useState } from "react";
import { issueQuery } from "../api.ts";
import { isAway } from "../connection.ts";
import { cn } from "../lib/cn.ts";
import {
	LINK_LINE,
	type LinkChange,
	type LinkLine,
	type LinkNotice,
	linkMade,
	type SentLink,
	sendLink,
} from "../linking.ts";
import { foundSaved } from "../saves.ts";
import { typedIn, useUnsaved } from "../unsaved.ts";
import { KeptValue } from "./kept-value.tsx";

/** How long a link's notice stays: long enough to read its sentence. */
const NOTICE_MS = 8_000;

/** Linking the issue a URL names (ADR 0031): related issues and its duplicate, with what the last change said. */
export interface Linking {
	/** `lost` is what the same change went under before, when its answer was lost. */
	readonly link: (change: LinkChange, lost?: SentLink) => void;
	/** What the last change said, and any other line's that still keeps one to send again. */
	readonly notices: readonly LinkNotice[];
	readonly dismiss: (line: LinkLine) => void;
}

export function useLinking(projectUid: string, issueRef: string): Linking {
	const queryClient = useQueryClient();
	const [notices, setNotices] = useState<readonly LinkNotice[]>([]);
	useEffect(() => {
		if (notices.every(({ kept }) => kept !== undefined)) return;
		const timer = setTimeout(
			() => setNotices((all) => all.filter(({ kept }) => kept !== undefined)),
			NOTICE_MS,
		);
		return () => clearTimeout(timer);
	}, [notices]);
	const tell = useCallback((line: LinkLine, notice: LinkNotice | null): void => {
		setNotices((all) => [
			...all.filter((each) => each.line !== line && each.kept !== undefined),
			...(notice === null ? [] : [notice]),
		]);
	}, []);
	// The file, each time it is read: a change that may have been saved, and was, is no longer offered.
	const read = useQuery({ ...issueQuery(projectUid, issueRef), enabled: false }).data;
	useEffect(() => {
		if (read === undefined) return;
		const made = notices.filter(
			({ kept }) =>
				kept?.lost !== undefined && kept.sending !== true && linkMade(read, kept.change),
		);
		if (made.length === 0) return;
		for (const { kept } of made) if (kept?.lost !== undefined) foundSaved(kept.lost.said);
		setNotices((all) => all.filter((each) => !made.includes(each)));
	}, [read, notices]);
	const link = useCallback(
		(change: LinkChange, lost?: SentLink): void => {
			const line = LINK_LINE[change.kind];
			setNotices((all) =>
				all.flatMap((each) => {
					if (each.line !== line) return each.kept === undefined ? [] : [each];
					return each.kept?.change === change
						? [{ ...each, kept: { ...each.kept, sending: true } }]
						: [];
				}),
			);
			sendLink(queryClient, projectUid, issueRef, change, (notice) => tell(line, notice), lost);
		},
		[queryClient, projectUid, issueRef, tell],
	);
	return { link, notices, dismiss: (line) => tell(line, null) };
}

/** An issue as a link change names it: its readable ID (another project's resolves by its key), else its UID. */
export function linkRef(issue: Blocker): string {
	return issue.id ?? issue.uid;
}

/**
 * A one-line field that takes an issue's readable ID (WEB-7 for another project's) or UID: Enter sends it, unless no
 * service would get it, and Escape clears it.
 */
export function AddLink({
	label,
	placeholder,
	onAdd,
	onLeave,
}: {
	/** Its accessible name: "Relate to an issue". */
	label: string;
	placeholder: string;
	onAdd: (ref: string) => void;
	/** Shown by "Add property": it takes focus, and tells when it is left empty (`escaped` by Escape). */
	onLeave?: (escaped: boolean) => void;
}): ReactElement {
	const field = useRef<HTMLInputElement>(null);
	const arrives = onLeave !== undefined;
	useEffect(() => {
		if (arrives) field.current?.focus();
	}, [arrives]);
	const [text, setText] = useState("");
	useUnsaved(typedIn(label, text));
	return (
		<input
			ref={field}
			type="text"
			aria-label={label}
			onBlur={() => {
				if (text.trim() === "") onLeave?.(false);
			}}
			data-link-add={label}
			value={text}
			placeholder={placeholder}
			spellCheck={false}
			autoComplete="off"
			onChange={(event) => setText(event.target.value)}
			onKeyDown={(event) => {
				// With ⌘ or Ctrl it is the create form's own, which this field is also in (SHIP-430.2).
				if (event.key === "Enter" && !event.metaKey && !event.ctrlKey) {
					event.preventDefault();
					const ref = text.trim();
					if (ref === "" || isAway()) return;
					onAdd(ref);
					setText("");
				}
				if (event.key === "Escape" && text !== "") {
					event.stopPropagation();
					setText("");
				} else if (event.key === "Escape" && onLeave !== undefined) {
					event.stopPropagation();
					onLeave(true);
				}
			}}
			className="mt-1 h-7 w-full min-w-0 rounded-sm border border-transparent bg-transparent px-1.5 font-mono text-[12px] placeholder:font-sans placeholder:text-muted-foreground hover:border-border focus:border-ring focus:outline-none"
		/>
	);
}

/** A small button that removes one link. */
export function RemoveLink({
	label,
	onRemove,
}: {
	label: string;
	onRemove: () => void;
}): ReactElement {
	return (
		<button
			type="button"
			aria-label={label}
			title={label}
			data-link-remove={label}
			onClick={onRemove}
			className="ml-auto inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
		>
			<X className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
		</button>
	);
}

const LINE_LABEL: Readonly<Record<LinkLine, string>> = {
	related: "Related",
	duplicate: "Duplicate of",
	waits: "Waits on",
	documents: "Docs",
};

/** What the last link change said: why it didn't land, or that it was already so. */
export function LinkNoticeView({
	notice,
	linking,
}: {
	notice: LinkNotice;
	linking: Linking;
}): ReactElement {
	const { kept } = notice;
	return (
		<div
			role="status"
			data-link-notice={notice.kind}
			className="mt-1 flex items-start gap-2 rounded-sm border px-2.5 py-2 text-[13px] animate-in fade-in [animation-duration:150ms]"
		>
			{notice.kind === "unchanged" ? (
				<Info
					className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
					strokeWidth={1.5}
					aria-hidden="true"
				/>
			) : (
				<AlertTriangle
					className={cn("mt-0.5 size-3.5 shrink-0 text-destructive")}
					strokeWidth={1.5}
					aria-hidden="true"
				/>
			)}
			<span className="flex min-w-0 flex-1 flex-col gap-1">
				<span className="wrap-anywhere">{notice.message}</span>
				{kept === undefined ? null : (
					<KeptValue
						what={LINE_LABEL[notice.line]}
						text={kept.text}
						sending={kept.sending}
						onTryAgain={() => linking.link(kept.change, kept.lost?.sent)}
					/>
				)}
			</span>
			<button
				type="button"
				aria-label="Dismiss"
				onClick={() => linking.dismiss(notice.line)}
				className="shrink-0 text-muted-foreground hover:text-foreground"
			>
				<X className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
			</button>
		</div>
	);
}
