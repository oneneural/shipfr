/** Numbers from 0 up to `below`, the same ones on every run: for comparing two readers on many made-up texts. */
export function numbers(seed: number): (below: number) => number {
	let state = seed;
	return (below) => {
		// mulberry32
		state = (state + 0x6d2b79f5) | 0;
		let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
		mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
		return Math.floor((((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296) * below);
	};
}

/** Texts of up to `longest` of the pieces, the same ones on every run. */
export function* madeUpTexts(
	pieces: readonly string[],
	count: number,
	{ longest = 10, seed = 1 }: { readonly longest?: number; readonly seed?: number } = {},
): Generator<string> {
	const next = numbers(seed);
	for (let i = 0; i < count; i += 1) {
		yield Array.from({ length: next(longest + 1) }, () => pieces[next(pieces.length)]).join("");
	}
}
