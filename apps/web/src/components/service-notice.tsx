import { CloudOff, RefreshCw } from "lucide-react";
import type { ReactElement } from "react";
import { type Away, goOn, type ServiceConnection } from "../connection.ts";
import { useUnsavedTexts } from "../unsaved.ts";
import { CopyCommand } from "./copy-command.tsx";
import { Button } from "./ui/button.tsx";
import { ReloadButton, UnsavedDialog } from "./unsaved.tsx";

const TITLE: Readonly<Record<Away, string>> = {
	stopped: "ShipFR stopped",
	unreachable: "Can't reach ShipFR",
	refused: "ShipFR turned this page away",
	unchecked: "ShipFR couldn't check who is calling",
	incompatible: "ShipFR was updated",
	other: "Another program or another ShipFR answers here",
	unsure: "A ShipFR answers here again",
};

/**
 * Above the app when the service that served this page went away (SHIP-517), or another version answers in its place.
 * The app under it stays as it was, with everything typed in it.
 */
export function ServiceNotice({ live }: { live: ServiceConnection }): ReactElement | null {
	const { away, replacedBy } = live;
	const texts = useUnsavedTexts();
	if (away === null && replacedBy === null) return null;
	const Icon = away === null || away === "incompatible" ? RefreshCw : CloudOff;
	return (
		<div
			role={away === null ? "status" : "alert"}
			data-service-notice={away ?? "updated"}
			className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b bg-muted/60 px-4 py-2 text-sm"
		>
			<Icon className="size-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
			<p className="min-w-60 flex-1">
				<span className="font-medium">
					{away === null ? `ShipFR was updated to ${replacedBy}` : TITLE[away]}.
				</span>{" "}
				<span className="text-muted-foreground">
					{away === null ? "Reload to use the new version." : wordsFor(away, texts.length > 0)}
				</span>
			</p>
			{away === null || texts.length === 0 ? null : (
				<UnsavedDialog texts={texts}>
					{texts.length === 1 ? "Show unsaved text" : `Show ${texts.length} unsaved texts`}
				</UnsavedDialog>
			)}
			{away === "stopped" || away === "unreachable" ? (
				<CopyCommand command={startCommand()} />
			) : away === "refused" ? (
				<CopyCommand command="shipfr open" />
			) : (
				<>
					{away === "unsure" ? (
						<Button variant="outline" size="sm" data-service-go-on="" onClick={goOn}>
							Go on
						</Button>
					) : null}
					<ReloadButton />
				</>
			)}
		</div>
	);
}

function wordsFor(away: Away, unsaved: boolean): string {
	const kept = unsaved ? " What you typed stays here." : "";
	switch (away) {
		case "stopped":
		case "unreachable":
			return `Nothing can be saved until it runs again.${kept} Start it at this address, and this page goes on.`;
		case "refused":
			return `The service doesn't answer this address any more.${kept} See its addresses on the machine that runs it.`;
		case "unchecked":
			return `Nothing can be saved until it can: a busy machine may need a moment.${kept} This page goes on once it is let in.`;
		case "incompatible":
			return unsaved
				? "This page is too old to save to it. Copy what you typed, then reload."
				: "This page is too old for it. Reload to go on.";
		case "other":
			return `Nothing is sent to it.${kept} This page goes on when its own ShipFR runs at this address again.`;
		case "unsure":
			return `This page can't check that it is the one it was opened from.${kept} Go on if it is.`;
	}
}

/** Starts the service where this page looks for it: without a port, a start takes any free one. */
function startCommand(): string {
	const { port } = window.location;
	return port === "" ? "shipfr service start" : `shipfr service start --port ${port}`;
}
