// The static site's search (ADR 0034): a script inline in `index.html`, with no library, reading the index from the
// page's `<script type="application/json" id="search-index">`. Each word of the query must be the start of a word in
// a page's ID, title or text, lowercased and NFC-normalised; matches rank by where they are (ID, then title, then
// text), then by ID. Results are made with DOM calls and `textContent`, never as markup.

/** The words of a text, as search compares them. */
export function searchWords(text: string): string[] {
	return text
		.normalize("NFC")
		.toLowerCase()
		.split(/[^\p{L}\p{N}]+/u)
		.filter((word) => word !== "");
}

/** One page in the index, as the script reads it. */
export interface Searchable {
	readonly id: string | null;
	readonly title: string;
	readonly page: string;
	readonly text: string;
}

/**
 * The pages a query finds, best first: every query word must start a word of the page's ID, title or text. A page
 * ranks by the weakest place one of its words is found (0 the ID, 1 the title, 2 the text), then by ID, then title.
 */
export function searchPages<T extends Searchable>(entries: readonly T[], query: string): T[] {
	const words = searchWords(query);
	if (words.length === 0) return [];
	const found: { entry: T; rank: number }[] = [];
	for (const entry of entries) {
		const fields = [searchWords(entry.id ?? ""), searchWords(entry.title), searchWords(entry.text)];
		let rank = 0;
		let every = true;
		for (const word of words) {
			const at = fields.findIndex((field) => field.some((each) => each.startsWith(word)));
			if (at === -1) {
				every = false;
				break;
			}
			rank = Math.max(rank, at);
		}
		if (every) found.push({ entry, rank });
	}
	const order = (a: T, b: T): number => {
		const x = a.id ?? "";
		const y = b.id ?? "";
		if (x !== y) return x === "" ? 1 : y === "" ? -1 : x.localeCompare(y, "en", { numeric: true });
		return a.title < b.title ? -1 : a.title > b.title ? 1 : 0;
	};
	found.sort((a, b) => a.rank - b.rank || order(a.entry, b.entry));
	return found.map((each) => each.entry);
}

/**
 * The script itself, run on `index.html`: written out with `searchWords` and `searchPages` beside it (`searchScript`),
 * so the page runs the same code the tests check.
 */
function runSearch(): void {
	const data = document.getElementById("search-index");
	const input = document.getElementById("search");
	const results = document.getElementById("results");
	const status = document.getElementById("search-status");
	const lists = document.getElementById("lists");
	if (!(input instanceof HTMLInputElement) || data === null || results === null) return;
	const entries = JSON.parse(data.textContent ?? "[]") as Searchable[];
	const show = (): void => {
		const query = input.value;
		results.replaceChildren();
		const found = searchPages(entries, query);
		const searching = searchWords(query).length > 0;
		results.hidden = !searching;
		if (lists !== null) lists.hidden = searching;
		if (status !== null) {
			status.textContent = !searching
				? ""
				: found.length === 1
					? "1 page found"
					: `${found.length === 0 ? "No" : found.length} pages found`;
		}
		for (const entry of found) {
			const item = document.createElement("li");
			const link = document.createElement("a");
			link.href = entry.page;
			if (entry.id !== null) {
				const id = document.createElement("span");
				id.className = "id";
				id.textContent = entry.id;
				item.append(id);
			}
			link.textContent = entry.title;
			item.append(link);
			results.append(item);
		}
	};
	input.addEventListener("input", show);
	show();
}

/** The script `index.html` carries inline: the functions above and a call of `runSearch`. */
export function searchScript(): string {
	const functions = [searchWords, searchPages, runSearch].map((fn) => fn.toString()).join("\n");
	// By its name as built: a bundler may rename a function, and renames its calls alike.
	return `(() => {\n${functions}\n${runSearch.name}();\n})();`;
}
