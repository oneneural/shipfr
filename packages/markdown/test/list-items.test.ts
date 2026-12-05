import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
	type EditListItemsInput,
	editListItems,
	type ItemData,
	parseSource,
	revisionOf,
} from "../src/index.ts";
import { expectedPath, fixture } from "./cases.ts";

// Set SHIPFR_UPDATE_GOLDEN=1 to write missing golden files; review every new one by hand before committing.
const update = process.env.SHIPFR_UPDATE_GOLDEN === "1";

const README: ItemData = { key: "readme", path: "README.md" };
const SPECS: ItemData = {
	key: "specs",
	path: "specs",
	exclude: ["drafts", "**/*.tmp.md", "no"],
	landing: "index.md",
};

interface EditCase {
	/** The fixture under `documentation/`, and the golden's name. */
	readonly name: string;
	readonly golden: string;
	readonly edit: Omit<EditListItemsInput, "key" | "expectedRevision">;
	/** Independent oracle: the original text with `from` (found exactly once) replaced by `to`. */
	readonly from: string;
	readonly to: string;
	/** The `documentation` data after the edit. */
	readonly after: unknown;
}

const nl = (text: string, newline: string): string => text.replaceAll("\n", newline);

const CASES: readonly EditCase[] = [
	{
		name: "missing",
		golden: "missing-append",
		edit: { append: { key: "docs", path: "docs" } },
		from: '"Atlas"\n---',
		to: '"Atlas"\ndocumentation:\n  - key: docs\n    path: docs\n---',
		after: [{ key: "docs", path: "docs" }],
	},
	{
		name: "one",
		golden: "one-append",
		edit: { append: SPECS },
		from: "    landing: README.md\n",
		to: '    landing: README.md\n  - key: specs\n    path: specs\n    exclude:\n      - drafts\n      - "**/*.tmp.md"\n      - "no"\n    landing: index.md\n',
		after: [
			{ key: "docs", path: "docs", exclude: ["drafts"], landing: "README.md" },
			{
				key: "specs",
				path: "specs",
				exclude: ["drafts", "**/*.tmp.md", "no"],
				landing: "index.md",
			},
		],
	},
	{
		name: "one",
		golden: "one-remove",
		edit: { removeAt: 0 },
		from: "documentation:\n  - key: docs\n    path: docs\n    exclude:\n      - drafts\n    landing: README.md\n",
		to: "documentation: null\n",
		after: null,
	},
	{
		name: "two",
		golden: "two-remove-first",
		edit: { removeAt: 0 },
		from: "  - key: docs\n    path: docs\n",
		to: "",
		after: [{ key: "adr", path: "docs/adr" }],
	},
	{
		name: "two",
		golden: "two-remove-last",
		edit: { removeAt: 1 },
		from: '  - key: adr\n    path: "docs/adr"\n',
		to: "",
		after: [{ key: "docs", path: "docs" }],
	},
	{
		name: "two",
		golden: "two-append",
		edit: { append: README },
		from: '    path: "docs/adr"\n',
		to: '    path: "docs/adr"\n  - key: readme\n    path: README.md\n',
		after: [
			{ key: "docs", path: "docs" },
			{ key: "adr", path: "docs/adr" },
			{ key: "readme", path: "README.md" },
		],
	},
	{
		name: "three-crlf-bom",
		golden: "three-crlf-bom-remove-middle",
		edit: { removeAt: 1 },
		from: nl("  - key: adr\n    path: docs/adr\n", "\r\n"),
		to: "",
		after: [
			{ key: "docs", path: "docs" },
			{ key: "readme", path: "README.md" },
		],
	},
	{
		name: "three-crlf-bom",
		golden: "three-crlf-bom-append",
		edit: { append: { key: "guides", path: "guides" } },
		from: nl("    path: README.md\n", "\r\n"),
		to: nl("    path: README.md\n  - key: guides\n    path: guides\n", "\r\n"),
		after: [
			{ key: "docs", path: "docs" },
			{ key: "adr", path: "docs/adr" },
			{ key: "readme", path: "README.md" },
			{ key: "guides", path: "guides" },
		],
	},
	{
		name: "column0",
		golden: "column0-append",
		edit: { append: SPECS },
		from: "  path: docs\n",
		to: '  path: docs\n- key: specs\n  path: specs\n  exclude:\n    - drafts\n    - "**/*.tmp.md"\n    - "no"\n  landing: index.md\n',
		after: [
			{ key: "docs", path: "docs" },
			{
				key: "specs",
				path: "specs",
				exclude: ["drafts", "**/*.tmp.md", "no"],
				landing: "index.md",
			},
		],
	},
	{
		name: "null-comment",
		golden: "null-comment-append",
		edit: { append: README },
		from: "documentation: null # none yet\n",
		to: "documentation: # none yet\n  - key: readme\n    path: README.md\n",
		after: [{ key: "readme", path: "README.md" }],
	},
	{
		name: "tilde",
		golden: "tilde-append",
		edit: { append: README },
		from: "documentation: ~\n",
		to: "documentation:\n  - key: readme\n    path: README.md\n",
		after: [{ key: "readme", path: "README.md" }],
	},
	{
		name: "empty",
		golden: "empty-append",
		edit: { append: README },
		from: "documentation:\n",
		to: "documentation:\n  - key: readme\n    path: README.md\n",
		after: [{ key: "readme", path: "README.md" }],
	},
];

function edit(bytes: Uint8Array, input: Omit<EditListItemsInput, "key" | "expectedRevision">) {
	return editListItems(bytes, {
		key: "documentation",
		expectedRevision: revisionOf(bytes),
		...input,
	});
}

describe("whole-item edits of documentation change only the item's lines", () => {
	it.each(CASES)("$golden", ({ name, golden, edit: asked, from, to, after }) => {
		const original = fixture(`documentation/${name}`);
		const result = edit(original, asked);
		if (!result.ok) throw new Error(JSON.stringify(result.error));
		expect(result.change).toBe("edited");
		expect(result.edited).toEqual([
			{ key: "documentation", how: name === "missing" ? "inserted" : "replaced" },
		]);
		expect(result.revision).toBe(revisionOf(result.bytes));

		const path = expectedPath(`documentation/${golden}`);
		if (update && !existsSync(path)) writeFileSync(path, result.bytes);
		expect(Buffer.from(result.bytes).equals(readFileSync(path))).toBe(true);

		const text = Buffer.from(original).toString("utf8");
		expect(text.split(from).length).toBe(2);
		expect(Buffer.from(result.bytes).toString("utf8")).toBe(text.replace(from, to));

		const before = parseSource(original);
		const reread = parseSource(result.bytes);
		if (!before.ok || !reread.ok) throw new Error("does not parse");
		expect(reread.data.documentation).toEqual(after);
		const { documentation: _a, ...restAfter } = reread.data;
		const { documentation: _b, ...restBefore } = before.data;
		expect(restAfter).toStrictEqual(restBefore);
		expect(reread.body).toBe(before.body);
	});
});

// SHIP-305.1: with `removeKeyWhenEmpty`, removing the last item deletes the key's lines, as if it had never been there.
const DROP_CASES: readonly Omit<EditCase, "edit" | "after">[] = [
	{
		name: "one",
		golden: "one-remove-key",
		from: "documentation:\n  - key: docs\n    path: docs\n    exclude:\n      - drafts\n    landing: README.md\n",
		to: "",
	},
	{
		name: "column0",
		golden: "column0-remove-key",
		from: "documentation:\n- key: docs\n  path: docs\n",
		to: "",
	},
	{
		name: "one-crlf-bom",
		golden: "one-crlf-bom-remove-key",
		from: nl(
			"documentation:\n  - key: docs\n    path: docs\n    exclude:\n      - drafts\n",
			"\r\n",
		),
		to: "",
	},
];

describe("removing the last item with removeKeyWhenEmpty deletes the key's lines only", () => {
	it.each(DROP_CASES)("$golden", ({ name, golden, from, to }) => {
		const original = fixture(`documentation/${name}`);
		const result = edit(original, { removeAt: 0, removeKeyWhenEmpty: true });
		if (!result.ok) throw new Error(JSON.stringify(result.error));
		expect(result.edited).toEqual([{ key: "documentation", how: "removed" }]);
		expect(result.revision).toBe(revisionOf(result.bytes));

		const path = expectedPath(`documentation/${golden}`);
		if (update && !existsSync(path)) writeFileSync(path, result.bytes);
		expect(Buffer.from(result.bytes).equals(readFileSync(path))).toBe(true);

		const text = Buffer.from(original).toString("utf8");
		expect(text.split(from).length).toBe(2);
		expect(Buffer.from(result.bytes).toString("utf8")).toBe(text.replace(from, to));

		const before = parseSource(original);
		const reread = parseSource(result.bytes);
		if (!before.ok || !reread.ok) throw new Error("does not parse");
		expect(Object.hasOwn(reread.data, "documentation")).toBe(false);
		const { documentation: _b, ...restBefore } = before.data;
		expect(reread.data).toStrictEqual(restBefore);
		expect(reread.body).toBe(before.body);
	});

	it("gives back the original bytes after a mount and an unmount on a descriptor without the key", () => {
		const original = fixture("documentation/missing");
		const mounted = edit(original, { append: { key: "docs", path: "docs" } });
		if (!mounted.ok) throw new Error(JSON.stringify(mounted.error));
		const unmounted = edit(mounted.bytes, { removeAt: 0, removeKeyWhenEmpty: true });
		if (!unmounted.ok) throw new Error(JSON.stringify(unmounted.error));
		expect(Buffer.from(unmounted.bytes).equals(Buffer.from(original))).toBe(true);
	});

	it("still removes only the item when others stay", () => {
		const original = fixture("documentation/two");
		const plain = edit(original, { removeAt: 1 });
		const flagged = edit(original, { removeAt: 1, removeKeyWhenEmpty: true });
		if (!plain.ok || !flagged.ok) throw new Error("refused");
		expect(Buffer.from(flagged.bytes).equals(Buffer.from(plain.bytes))).toBe(true);
	});

	it("refuses, untouched, what it refuses without the flag", () => {
		for (const [name, code] of [
			["comment-inside", "refused.value_comment"],
			["flow-list", "refused.value_shape"],
			["anchor", "refused.value_anchor"],
		] as const) {
			const result = edit(fixture(`documentation/${name}`), {
				removeAt: 0,
				removeKeyWhenEmpty: true,
			});
			expect(result).toMatchObject({
				ok: false,
				error: { code: "refused", diagnostics: [{ code }] },
			});
		}
	});

	it("is only for a removal", () => {
		expect(
			edit(fixture("documentation/two"), { append: README, removeKeyWhenEmpty: true }),
		).toMatchObject({ ok: false, error: { code: "invalid_input" } });
	});
});

describe("lists ShipFR can't edit item by item are refused, untouched", () => {
	it.each([
		["flow-list", "refused.value_shape", 6],
		["flow-item", "refused.value_shape", 6],
		["flow-exclude", "refused.value_shape", 6],
		["comment-inside", "refused.value_comment", 6],
		["comment-between", "refused.value_comment", 6],
		["anchor", "refused.value_anchor", 6],
		["alias", "refused.value_alias", 7],
		["tag", "refused.value_tag", 6],
		["block-scalar", "refused.value_multiline", 6],
		["scalar", "refused.value_shape", 6],
		["mapping", "refused.value_shape", 6],
		["nested-item", "refused.value_shape", 6],
	] as const)("%s: %s", (name, code, line) => {
		const original = fixture(`documentation/${name}`);
		for (const asked of [{ append: README }, { removeAt: 0 }]) {
			const result = edit(original, asked);
			expect(result.ok).toBe(false);
			if (result.ok) continue;
			expect(result.error).toMatchObject({
				code: "refused",
				diagnostics: [{ code, line, key: "documentation" }],
			});
		}
	});
});

describe("editListItems checks its input and the revision", () => {
	const bytes = fixture("documentation/two");

	it("needs exactly one of append and removeAt", () => {
		for (const asked of [{}, { append: README, removeAt: 0 }]) {
			expect(edit(bytes, asked)).toMatchObject({ ok: false, error: { code: "invalid_input" } });
		}
	});

	it("refuses a bad item, index or key", () => {
		const bad: Omit<EditListItemsInput, "key" | "expectedRevision">[] = [
			{ append: {} },
			{ append: { key: " docs" } },
			{ append: { key: "a\nb" } },
			{ append: { exclude: [] } },
			{ append: { "bad key": "x" } },
			{ removeAt: -1 },
			{ removeAt: 1.5 },
			{ removeAt: 2 },
		];
		for (const asked of bad) {
			expect(edit(bytes, asked)).toMatchObject({ ok: false, error: { code: "invalid_input" } });
		}
		expect(
			editListItems(bytes, { key: "a b", append: README, expectedRevision: revisionOf(bytes) }),
		).toMatchObject({ ok: false, error: { code: "invalid_input" } });
	});

	it("can't remove from a list that isn't there", () => {
		for (const name of ["missing", "null-comment", "tilde"]) {
			expect(edit(fixture(`documentation/${name}`), { removeAt: 0 })).toMatchObject({
				ok: false,
				error: { code: "invalid_input" },
			});
		}
	});

	it("edits nothing when the revision changed", () => {
		const result = editListItems(bytes, {
			key: "documentation",
			append: README,
			expectedRevision: `sha256:${"0".repeat(64)}`,
		});
		expect(result).toMatchObject({
			ok: false,
			error: { code: "conflict.stale_revision", currentRevision: revisionOf(bytes) },
		});
	});

	it("refuses a file without frontmatter, or with a flow mapping", () => {
		const plain = new TextEncoder().encode("# Notes\n");
		expect(edit(plain, { append: README })).toMatchObject({
			ok: false,
			error: { code: "refused", diagnostics: [{ code: "refused.no_frontmatter" }] },
		});
		const flow = new TextEncoder().encode("---\n{ key: ATL }\n---\n");
		expect(edit(flow, { append: README })).toMatchObject({
			ok: false,
			error: { code: "refused", diagnostics: [{ code: "refused.flow_mapping" }] },
		});
	});
});
