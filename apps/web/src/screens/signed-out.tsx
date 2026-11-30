import type { ReactElement } from "react";
import { Mark } from "../components/brand.tsx";
import { CopyCommand } from "../components/copy-command.tsx";

export type SignedOutReason = "signed-out" | "stopped" | "unreachable";

const TEXT: Readonly<Record<SignedOutReason, { title: string; body: string }>> = {
	"signed-out": {
		title: "You're signed out",
		body: "Run shipfr open in a terminal to open ShipFR here.",
	},
	stopped: {
		title: "ShipFR stopped",
		body: "The local service stopped. Run shipfr open in a terminal to start it and open ShipFR again.",
	},
	unreachable: {
		title: "Can't reach ShipFR",
		body: "The local service isn't answering. Run shipfr open in a terminal to start it and open ShipFR again.",
	},
};

/** In place of the app when this browser can't use the service: what happened, and the one command that fixes it. */
export function SignedOut({ reason }: { reason: SignedOutReason }): ReactElement {
	const { title, body } = TEXT[reason];
	return (
		<main className="flex min-h-dvh items-center justify-center bg-background px-6">
			<div className="flex w-full max-w-[420px] flex-col gap-5 animate-in fade-in zoom-in-[0.98] duration-200">
				<Mark className="size-8" />
				<div className="flex flex-col gap-1.5">
					<h1 className="font-semibold text-xl">{title}</h1>
					<p className="text-muted-foreground">{body}</p>
				</div>
				<CopyCommand command="shipfr open" />
			</div>
		</main>
	);
}
