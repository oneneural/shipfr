import type { ReactElement } from "react";
import { Mark } from "../components/brand.tsx";
import { CopyCommand } from "../components/copy-command.tsx";

export type UnavailableReason = "refused" | "stopped" | "unreachable";

const TEXT: Readonly<Record<UnavailableReason, { title: string; body: string }>> = {
	refused: {
		title: "ShipFR turned this page away",
		body: "The local service doesn't answer this address. Run shipfr open on the machine that runs ShipFR to see its addresses.",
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
export function Unavailable({ reason }: { reason: UnavailableReason }): ReactElement {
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
