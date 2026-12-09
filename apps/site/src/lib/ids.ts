let count = 0;

/** A new element id, unique in the build: `prefix-1`, `prefix-2` and so on, for a component a page shows twice. */
export function uniqueId(prefix: string): string {
	count += 1;
	return `${prefix}-${count}`;
}
