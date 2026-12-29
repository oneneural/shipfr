/**
 * What asks for the service to be started in place of an older one, as the service's log says it: ShipFR's own
 * commands, never who ran one. The log's lines go into a diagnostics bundle, which is made to be shared (ADR 0033).
 */
const SERVICE_STARTERS = [
	"shipfr mcp start",
	"shipfr service start",
	"shipfr open",
	"a read-only shipfr command",
] as const;

/** For a starter this release doesn't know: its words may hold anything. */
const UNKNOWN_STARTER = "another shipfr command";

/** The starter `asked` names, without what follows it: an older release wrote the session's actor there. */
export function starterNamed(asked: string): string {
	return (
		SERVICE_STARTERS.find((starter) => asked === starter || asked.startsWith(`${starter} `)) ??
		UNKNOWN_STARTER
	);
}

/**
 * A log's message as a diagnostics bundle shows it: the service's line for the older one it replaced (`replaced shipfr
 * <version> (pid <pid>), asked for by <starter>`), of any release, with the starter alone.
 */
export function withoutAsker(message: string): string {
	const [line, before, asked] = /^(replaced shipfr .*?, asked for by )(.*)$/s.exec(message) ?? [];
	return line === undefined ? message : `${before}${starterNamed(asked ?? "")}`;
}
