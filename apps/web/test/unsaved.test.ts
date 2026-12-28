import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, test } from "vitest";
import {
	everywhere,
	fieldsText,
	holdUnsaved,
	lostAt,
	typedIn,
	unsavedNow,
} from "../src/unsaved.ts";

afterEach(() => {
	for (const { key } of unsavedNow()) holdUnsaved(key, null);
});

test("holds each text once, and names what an address would drop", () => {
	holdUnsaved("a", { what: "docs/a.md", text: "one" });
	holdUnsaved("b", { what: "Answer", text: "two", staysAt: everywhere });
	holdUnsaved("a", { what: "docs/a.md", text: "one more" });
	expect(unsavedNow().map(({ key, text }) => [key, text])).toEqual([
		["a", "one more"],
		["b", "two"],
	]);
	expect(lostAt("/my-work").map(({ key }) => key)).toEqual(["a"]);
	holdUnsaved("a", null);
	expect(lostAt("/my-work")).toEqual([]);
});

test("gives a form's fields as one text to copy", () => {
	expect(fieldsText({ Title: " ", Due: "" })).toBeNull();
	expect(fieldsText({ Title: "Share links", Due: "" })).toBe("Title: Share links");
	expect(fieldsText({ Title: "Share links", Due: "2026-12-26" })).toBe(
		"Title: Share links\nDue: 2026-12-26",
	);
	expect(typedIn("Title", "  ")).toBeNull();
});

const SRC = fileURLToPath(new URL("../src/", import.meta.url));

/** Files whose text fields hold nothing to save, and why. */
const NOT_HELD: ReadonlyMap<string, string> = new Map([
	["components/command-palette.tsx", "a search"],
	["components/open-in.tsx", "read only: the prompt to copy"],
	["components/unsaved.tsx", "read only: the unsaved text to copy"],
	["screens/activity.tsx", "a filter"],
	["screens/search.tsx", "a search"],
	["static/pages.tsx", "the static site's search"],
]);

/** How many text fields each other file has: a new one is held as unsaved, then counted here. */
const HELD: ReadonlyMap<string, number> = new Map([
	["components/add-folder.tsx", 2],
	["components/append-here.tsx", 1],
	["components/attempt-controls.tsx", 1],
	// The title, and the pickers' search, which holds nothing to save.
	["components/edit-fields.tsx", 2],
	// The draft is entry-draft.ts's, which holds it.
	["components/entry-field.tsx", 1],
	// What is typed is criteria-adding.ts's, which holds it.
	["components/criteria-edit.tsx", 1],
	// The due date, the estimate, and the one input the block's three texts are drawn with.
	["components/field-forms.tsx", 3],
	["components/issue-evidence.tsx", 2],
	["components/issue-git-links.tsx", 3],
	["components/issue-link-edit.tsx", 1],
	["components/issue-plan.tsx", 1],
	["components/mount-docs.tsx", 2],
	// The title, the criteria and the description, held as one draft.
	["components/new-issue.tsx", 3],
	["components/new-project.tsx", 3],
	["components/open-in-settings.tsx", 1],
	["components/quick-create.tsx", 1],
	["components/rename-doc.tsx", 1],
	["components/request-card.tsx", 2],
	["components/saved-view-controls.tsx", 1],
	["screens/my-work.tsx", 2],
	["screens/project-cycles.tsx", 6],
	["screens/project-epics.tsx", 4],
	["screens/project-releases.tsx", 8],
]);

/** The text fields of a file's source: every input that isn't a box to tick or a choice, and every textarea. */
function textFields(source: string): number {
	const tags = source.match(/<(?:input|textarea)\b[\s\S]*?\/>/g) ?? [];
	return tags.filter((tag) => !/type="(?:checkbox|radio)"|^<input\s+\{\.\.\.props\}/.test(tag))
		.length;
}

test("every text field holds its text as unsaved, or says why not", () => {
	const problems: string[] = [];
	const files = readdirSync(SRC, { recursive: true, encoding: "utf8" })
		.filter((file) => file.endsWith(".tsx"))
		.map((file) => relative(SRC, join(SRC, file)).replaceAll("\\", "/"));
	for (const file of files) {
		const source = readFileSync(join(SRC, file), "utf8");
		const fields = textFields(source);
		if (fields === 0 || NOT_HELD.has(file)) continue;
		const holds = /\b(?:useUnsaved|holdUnsaved|holdEntry|holdAdding)\(/.test(source);
		if (holds && HELD.get(file) === fields) continue;
		problems.push(
			`src/${file} has ${fields} text ${fields === 1 ? "field" : "fields"}, ${HELD.get(file) ?? 0} counted here. ` +
				"Text a person types is lost when the page is left, unless the page asks first. In the form, call " +
				"useUnsaved(typedIn(<what it is>, <the text>)) from src/unsaved.ts, null while there is nothing to save, " +
				"and settle() once it is saved and before going elsewhere. Then set the file's count in HELD " +
				"(apps/web/test/unsaved.test.ts), or name the file in NOT_HELD with why its fields hold nothing to save.",
		);
	}
	expect(problems.join("\n\n")).toBe("");
});
