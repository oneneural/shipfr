/**
 * Names for a docs page's regions of one kind (its tables, its code blocks that scroll), so that no two landmarks share
 * a name, as a screen reader's list of them needs (axe's landmark-unique). Each takes the text it is known by (its
 * caption, its title or the heading above it), then its kind, and a number when that text names more than one.
 */
export function regionLabels(names: readonly string[], kind: string): string[] {
	const totals = new Map<string, number>();
	for (const name of names) totals.set(name, (totals.get(name) ?? 0) + 1);
	const seen = new Map<string, number>();
	return names.map((name) => {
		const total = totals.get(name) ?? 1;
		if (total === 1) return `${name}, ${kind}`;
		const index = (seen.get(name) ?? 0) + 1;
		seen.set(name, index);
		return `${name}, ${kind} ${index} of ${total}`;
	});
}
