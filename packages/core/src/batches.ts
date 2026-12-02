/** Runs `work` on every item, a few at a time, keeping the order. */
export async function inBatches<T, R>(
	items: readonly T[],
	work: (item: T) => Promise<R>,
): Promise<R[]> {
	const results: R[] = new Array(items.length);
	let next = 0;
	const worker = async (): Promise<void> => {
		while (next < items.length) {
			const at = next;
			next += 1;
			results[at] = await work(items[at] as T);
		}
	};
	await Promise.all(Array.from({ length: Math.min(16, items.length) }, worker));
	return results;
}
