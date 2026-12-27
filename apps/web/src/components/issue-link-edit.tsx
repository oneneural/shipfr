import type { Blocker } from "@shipfr/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Info, X } from "lucide-react";
import { type ReactElement, useCallback, useEffect, useRef, useState } from "react";
import { isAway } from "../connection.ts";
import { cn } from "../lib/cn.ts";
import { type LinkChange, type LinkNotice, sendLink } from "../linking.ts";
import { typedIn, useUnsaved } from "../unsaved.ts";

/** How long a link's notice stays: long enough to read its sentence. */
const NOTICE_MS = 8_000;

/** Linking the issue a URL names (ADR 0031): related issues and its duplicate, with what the last change said. */
export interface Linking {
	readonly link: (change: LinkChange) => void;
	readonly notice: LinkNotice | null;
	readonly dismiss: () => void;
}

export function useLinking(projectUid: string, issueRef: string): Linking {
	const queryClient = useQueryClient();
	const [notice, setNotice] = useState<LinkNotice | null>(null);
	useEffect(() => {
		if (notice === null) return;
		const timer = setTimeout(() => setNotice(null), NOTICE_MS);
		return () => clearTimeout(timer);
	}, [notice]);
	const link = useCallback(
		(change: LinkChange): void => {
			setNotice(null);
			sendLink(queryClient, projectUid, issueRef, change, setNotice);
		},
		[queryClient, projectUid, issueRef],
	);
	return { link, notice, dismiss: () => setNotice(null) };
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
				if (event.key === "Enter") {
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
			className="ml-auto inline-flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
		>
			<X className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
		</button>
	);
}

/** What the last link change said: why it didn't land, or that it was already so. */
export function LinkNoticeView({
	notice,
	onDismiss,
}: {
	notice: LinkNotice;
	onDismiss: () => void;
}): ReactElement {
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
			<span className="min-w-0 flex-1 break-words">{notice.message}</span>
			<button
				type="button"
				aria-label="Dismiss"
				onClick={onDismiss}
				className="shrink-0 text-muted-foreground hover:text-foreground"
			>
				<X className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
			</button>
		</div>
	);
}
