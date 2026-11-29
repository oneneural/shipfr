/** ShipFR writes timestamps in whole seconds, in UTC, ending in `Z` (ADR 0001). */
export function wholeSeconds(date: Date): string {
	return `${date.toISOString().slice(0, 19)}Z`;
}
