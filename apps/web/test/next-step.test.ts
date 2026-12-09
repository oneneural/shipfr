import { NEXT_STEPS } from "@shipfr/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Hint } from "../src/components/hint.tsx";
import { stepParts } from "../src/next-step.ts";

// SHIP-357.12: an error's next step reads cleanly in the web. The service's words mark commands with backticks; the
// page shows each marked span as inline code, never the backtick, and a whole `shipfr` command with a copy button.

describe("stepParts", () => {
	it("splits a hint into text and code, and marks the commands to copy", () => {
		expect(
			stepParts(
				"Pass `--project <key>` to say which project; `shipfr project list` shows the keys.",
			),
		).toStrictEqual([
			{ kind: "text", text: "Pass " },
			{ kind: "code", text: "--project <key>", command: false },
			{ kind: "text", text: " to say which project; " },
			{ kind: "code", text: "shipfr project list", command: true },
			{ kind: "text", text: " shows the keys." },
		]);
	});

	it("copies only a whole command to run as it is", () => {
		const code = (hint: string) => stepParts(hint).filter((part) => part.kind === "code");
		expect(code("`shipfr`")).toStrictEqual([{ kind: "code", text: "shipfr", command: true }]);
		expect(code("`shipfr project unbind --local <key>`")[0]).toMatchObject({ command: false });
		expect(code("`shipfrx run`")[0]).toMatchObject({ command: false });
		expect(code("a `.git` in it")[0]).toMatchObject({ command: false });
		expect(code("`shipfr project reset-claims --project STU`")[0]).toMatchObject({
			command: true,
		});
	});

	it("keeps plain text whole, and loses nothing the service said", () => {
		expect(stepParts("Choose another key.")).toStrictEqual([
			{ kind: "text", text: "Choose another key." },
		]);
		expect(stepParts("")).toStrictEqual([]);
		// A backtick with no partner stays as it was; an empty pair shows nothing.
		expect(stepParts("Run `shipfr doctor")).toStrictEqual([
			{ kind: "text", text: "Run `shipfr doctor" },
		]);
		expect(stepParts("a `` b")).toStrictEqual([{ kind: "text", text: "a  b" }]);
		expect(stepParts("`a` `b`").map((part) => part.text)).toStrictEqual(["a", " ", "b"]);
	});

	it("reads every next step the contracts give without a backtick left over", () => {
		for (const [code, hint] of Object.entries(NEXT_STEPS)) {
			const left = stepParts(hint).filter((part) => part.text.includes("`"));
			if (left.length > 0) expect.fail(`${code}: ${hint}`);
		}
	});
});

describe("Hint", () => {
	const html = (text: string) => renderToStaticMarkup(createElement(Hint, { text }));

	it("shows code as inline code, with a copy button for a command", () => {
		const out = html(NEXT_STEPS["conflict.mount_exists"]);
		expect(out).not.toContain("`");
		expect(out).toContain("<code");
		expect(out).toContain(">--key</code>");
		expect(out).toContain(">shipfr doc list</code>");
		expect(out.match(/data-copy-command="[^"]*"/g)).toStrictEqual([
			'data-copy-command="shipfr doc list"',
		]);
		expect(out).toContain('aria-label="Copy shipfr doc list"');
	});

	it("shows plain text as it is, with no code and no button", () => {
		const out = html("Choose another folder.");
		expect(out).toBe(
			'<p data-hint="" class="text-muted-foreground"><span>Choose another folder.</span></p>',
		);
	});
});
