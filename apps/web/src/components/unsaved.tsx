import { useBlocker } from "@tanstack/react-router";
import { Copy } from "lucide-react";
import { type ReactElement, type ReactNode, useCallback, useRef, useState } from "react";
import { copyText } from "../lib/copy.ts";
import { type HeldText, lostAt, unsavedNow, useAnyUnsaved } from "../unsaved.ts";
import {
	AlertDialog,
	AlertDialogClose,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogTitle,
} from "./ui/alert-dialog.tsx";
import { Button } from "./ui/button.tsx";

/** Set once the person chose to drop their text and load the page again, so the browser doesn't ask as well. */
let reloading = false;

const asksToClose = (): boolean => !reloading && unsavedNow().length > 0;

const asksToGo = ({
	current,
	next,
}: {
	current: { readonly pathname: string };
	next: { readonly pathname: string };
}): boolean => current.pathname !== next.pathname && lostAt(next.pathname).length > 0;

/**
 * The one question before anything unsaved is left (SHIP-517), mounted once: a link, Back or the palette to a place
 * the text doesn't stay at asks here, and closing or reloading the tab gets the browser's own question.
 */
export function LeaveQuestion(): ReactElement {
	const any = useAnyUnsaved();
	const blocker = useBlocker({
		shouldBlockFn: asksToGo,
		enableBeforeUnload: asksToClose,
		withResolver: true,
		disabled: !any,
	});
	const texts = blocker.status === "blocked" ? lostAt(blocker.next.pathname) : [];
	return (
		<AlertDialog
			open={blocker.status === "blocked"}
			onOpenChange={(open) => {
				if (!open && blocker.status === "blocked") blocker.reset();
			}}
		>
			<DiscardContent
				texts={texts}
				onDiscard={() => {
					if (blocker.status === "blocked") blocker.proceed();
				}}
			/>
		</AlertDialog>
	);
}

/** Loads the page again, asking first when that drops anything. */
export function ReloadButton(): ReactElement {
	const [asked, setAsked] = useState<readonly HeldText[] | null>(null);
	const reload = (): void => {
		reloading = true;
		window.location.reload();
	};
	return (
		<>
			<Button
				variant="outline"
				size="sm"
				data-service-reload=""
				onClick={() => {
					const texts = unsavedNow();
					if (texts.length === 0) reload();
					else setAsked(texts);
				}}
			>
				Reload
			</Button>
			<AlertDialog
				open={asked !== null}
				onOpenChange={(open) => {
					if (!open) setAsked(null);
				}}
			>
				<DiscardContent texts={asked ?? []} action="Discard and reload" onDiscard={reload} />
			</AlertDialog>
		</>
	);
}

/**
 * Gives Keep editing the focus as soon as the question is there. Base UI alone does it in the next frame: until then
 * Enter went to the button that had it, under the question, and Create wrote the issue (SHIP-743). It waits for the
 * commit to end, since Base UI notes there where the focus goes back to.
 */
function focusNow(button: HTMLButtonElement | null): void {
	if (button !== null) queueMicrotask(() => button.focus({ preventScroll: true }));
}

/**
 * "Discard changes?", with Keep editing focused, so a stray Enter discards nothing. Each text it would drop is named,
 * with a button that copies it.
 */
export function DiscardContent({
	texts,
	action = "Discard",
	onDiscard,
}: {
	texts: readonly Pick<HeldText, "key" | "what" | "text">[];
	action?: string;
	onDiscard: () => void;
}): ReactElement {
	const keep = useRef<HTMLButtonElement>(null);
	const drawn = useCallback((button: HTMLButtonElement | null): void => {
		keep.current = button;
		focusNow(button);
	}, []);
	return (
		<AlertDialogContent initialFocus={keep} data-unsaved-leave="">
			<AlertDialogTitle className="mb-2 font-medium text-base">Discard changes?</AlertDialogTitle>
			<AlertDialogDescription className="text-muted-foreground">
				What you typed hasn't been saved. Leaving drops it.
			</AlertDialogDescription>
			<UnsavedList texts={texts} />
			<div className="mt-4 flex justify-end gap-2">
				<AlertDialogClose
					ref={drawn}
					data-unsaved-stay=""
					render={<Button variant="outline" size="sm" />}
				>
					Keep editing
				</AlertDialogClose>
				<Button
					variant="outline"
					size="sm"
					// A filled destructive button falls below 4.5:1 in dark: the word carries the colour.
					className="text-destructive"
					data-unsaved-drop=""
					onClick={onDiscard}
				>
					{action}
				</Button>
			</div>
		</AlertDialogContent>
	);
}

/** Every unsaved text of the page, to copy, while it can't be saved. */
export function UnsavedDialog({
	texts,
	children,
}: {
	texts: readonly HeldText[];
	/** The words of the button that opens it. */
	children: ReactNode;
}): ReactElement {
	const [open, setOpen] = useState(false);
	return (
		<>
			<Button variant="outline" size="sm" data-unsaved-show="" onClick={() => setOpen(true)}>
				{children}
			</Button>
			<AlertDialog open={open} onOpenChange={setOpen}>
				<AlertDialogContent>
					<AlertDialogTitle className="mb-2 font-medium text-base">Not saved yet</AlertDialogTitle>
					<AlertDialogDescription className="text-muted-foreground">
						It stays on this page while the page is open. Copy it to be safe.
					</AlertDialogDescription>
					<UnsavedList texts={texts} />
					<div className="mt-4 flex justify-end">
						<AlertDialogClose render={<Button variant="outline" size="sm" />}>
							Close
						</AlertDialogClose>
					</div>
				</AlertDialogContent>
			</AlertDialog>
		</>
	);
}

function UnsavedList({
	texts,
}: {
	texts: readonly Pick<HeldText, "key" | "what" | "text">[];
}): ReactElement | null {
	if (texts.length === 0) return null;
	return (
		<ul data-unsaved-list="" className="mt-3 flex max-h-[40vh] flex-col gap-2 overflow-y-auto">
			{texts.map(({ key, what, text }) => (
				<UnsavedText key={key} what={what} text={text} />
			))}
		</ul>
	);
}

/** One text: what it is, how it starts and Copy; the whole text to select when the browser won't copy it. */
function UnsavedText({ what, text }: { what: string; text: string }): ReactElement {
	const [said, setSaid] = useState<"" | "copied" | "refused">("");
	return (
		<li className="flex flex-col gap-1.5 rounded-sm border px-2.5 py-2">
			<div className="flex items-center gap-3">
				<div className="min-w-0 flex-1">
					<p className="truncate font-medium text-xs">{what}</p>
					<p className="truncate text-muted-foreground text-xs">{text.trim().slice(0, 200)}</p>
				</div>
				<Button
					variant="outline"
					size="sm"
					className="gap-1.5"
					data-unsaved-copy=""
					aria-label={said === "copied" ? `Copied: ${what}` : `Copy: ${what}`}
					onClick={() => void copyText(text).then((ok) => setSaid(ok ? "copied" : "refused"))}
				>
					<Copy className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
					{said === "copied" ? "Copied" : "Copy"}
				</Button>
			</div>
			<span role="status" className="sr-only">
				{said === "copied" ? "Copied" : ""}
			</span>
			{said === "refused" ? (
				<>
					<p role="alert" className="text-destructive text-xs">
						Your browser didn't copy it. Select the text and copy it.
					</p>
					<textarea
						readOnly
						aria-label={what}
						value={text}
						rows={4}
						className="w-full rounded-sm border border-field bg-background p-2 font-mono text-xs"
					/>
				</>
			) : null}
		</li>
	);
}
