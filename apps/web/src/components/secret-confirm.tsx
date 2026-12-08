import { type ReactElement, useEffect, useRef, useState } from "react";
import { answerSecretsWith, type SecretQuestion } from "../secret-confirm.ts";
import {
	AlertDialog,
	AlertDialogClose,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogTitle,
} from "./ui/alert-dialog.tsx";
import { Button } from "./ui/button.tsx";

/** The question open now, and how to answer it. */
interface Asking {
	readonly question: SecretQuestion;
	readonly answer: (save: boolean) => void;
}

/**
 * Asks before a write that would add a secret goes again with `allow_secret` (ADR 0033), whichever screen sent it.
 * Mounted once. Focus starts on Cancel, so a stray Enter saves nothing; Escape cancels, and so does a second question
 * arriving while one is open (the first is answered no).
 */
export function SecretConfirmDialog(): ReactElement {
	const [asking, setAsking] = useState<Asking | null>(null);
	const cancel = useRef<HTMLButtonElement>(null);

	useEffect(() => {
		answerSecretsWith(
			(question) =>
				new Promise<boolean>((resolve) => {
					setAsking((open) => {
						open?.answer(false);
						return { question, answer: resolve };
					});
				}),
		);
		return () => answerSecretsWith(null);
	}, []);

	const answer = (save: boolean): void => {
		asking?.answer(save);
		setAsking(null);
	};

	return (
		<AlertDialog
			open={asking !== null}
			onOpenChange={(open) => {
				if (!open) answer(false);
			}}
		>
			<AlertDialogContent
				initialFocus={cancel}
				data-secret-confirm=""
				className="flex w-[30rem] flex-col gap-3"
			>
				<AlertDialogTitle className="font-medium text-base">
					{asking?.question.title}
				</AlertDialogTitle>
				<AlertDialogDescription className="text-muted-foreground">
					{asking?.question.message}
				</AlertDialogDescription>
				<div className="flex justify-end gap-2">
					<AlertDialogClose
						ref={cancel}
						data-secret-cancel=""
						render={<Button variant="outline" size="sm" />}
					>
						Cancel
					</AlertDialogClose>
					<Button
						variant="outline"
						size="sm"
						// A filled destructive button falls below 4.5:1 in dark: the word carries the colour.
						className="text-destructive"
						data-secret-save=""
						onClick={() => answer(true)}
					>
						Save anyway
					</Button>
				</div>
			</AlertDialogContent>
		</AlertDialog>
	);
}
