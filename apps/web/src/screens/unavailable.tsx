import type { ReactElement } from "react";
import { Mark } from "../components/brand.tsx";
import { CopyCommand } from "../components/copy-command.tsx";
import { Button } from "../components/ui/button.tsx";
import type { Away } from "../connection.ts";

const TEXT: Readonly<Record<Away, { title: string; body: string }>> = {
	refused: {
		title: "ShipFR turned this page away",
		body: "The local service doesn't answer this address. Run shipfr open on the machine that runs ShipFR to see its addresses.",
	},
	unchecked: {
		title: "ShipFR couldn't check who is calling",
		body: "It refused this page, and nothing was read or changed. Try again: on a busy machine the check can run out of time. If it keeps failing, service.log in ShipFR's data folder says why.",
	},
	stopped: {
		title: "ShipFR stopped",
		body: "The local service stopped. Run shipfr open in a terminal to start it and open ShipFR again.",
	},
	unreachable: {
		title: "Can't reach ShipFR",
		body: "The local service isn't answering. Run shipfr open in a terminal to start it and open ShipFR again.",
	},
	other: {
		title: "Another ShipFR answers here",
		body: "This page was opened from another one. Run shipfr open in a terminal to open yours.",
	},
	unsure: {
		title: "ShipFR started again",
		body: "Reload this page, or run shipfr open in a terminal.",
	},
	incompatible: {
		title: "ShipFR was updated",
		body: "This page is too old for the service that runs now. Reload it, or run shipfr open in a terminal.",
	},
};

/**
 * In place of the app while no service has let this page read its projects: what happened, and the one command that
 * fixes it, or Try again where that is all there is to do. A page already drawn keeps what it shows, under a notice
 * (`components/service-notice.tsx`).
 */
export function Unavailable({ reason }: { reason: Away }): ReactElement {
	const { title, body } = TEXT[reason];
	return (
		<main className="flex min-h-dvh items-center justify-center bg-background px-6">
			<div className="flex w-full max-w-[420px] flex-col gap-5 animate-in fade-in zoom-in-[0.98] duration-200">
				<Mark className="size-8" />
				<div className="flex flex-col gap-1.5">
					<h1 className="font-semibold text-xl">{title}</h1>
					<p className="text-muted-foreground">{body}</p>
				</div>
				{reason === "unchecked" ? (
					<Button
						variant="outline"
						className="self-start"
						data-try-again=""
						onClick={() => window.location.reload()}
					>
						Try again
					</Button>
				) : (
					<CopyCommand command="shipfr open" />
				)}
			</div>
		</main>
	);
}
