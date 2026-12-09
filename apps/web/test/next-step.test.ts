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
		const copies = (code: string): boolean => {
			const part = stepParts(`\`${code}\``)[0];
			return part?.kind === "code" && part.command;
		};
		const runnable = [
			"shipfr",
			"shipfr --help",
			"shipfr project list",
			"shipfr project reset-claims --project STU",
			"shipfr issue revoke ATL-42",
			"shipfr doc unmount docs",
			"shipfr issue dep add ATL-1 ATL-2",
			"shipfr service start",
		];
		const not = [
			// A placeholder to fill in, in capitals or in angle brackets.
			"shipfr project add --init --key KEY",
			"shipfr project unbind --local <key>",
			// A command that can't run without its argument.
			"shipfr issue claim",
			"shipfr doc mount",
			"shipfr settings set",
			"shipfr issue dep add ATL-1",
			// Not a command of the CLI, or not ShipFR.
			"shipfr frobnicate",
			"shipfr issue",
			"shipfrx run",
			".git",
			// Shell syntax a pasted value could carry.
			"shipfr project detach /tmp/a;rm -rf ~",
			"shipfr project detach /tmp/$(id)",
			"shipfr project detach /tmp/a | sh",
			"shipfr project detach /tmp/a && echo",
			"shipfr project detach /tmp/a\nrm",
		];
		const wrong = [
			...runnable.filter((code) => !copies(code)).map((code) => `not copied: ${code}`),
			...not.filter(copies).map((code) => `copied: ${code}`),
		];
		if (wrong.length > 0) expect(wrong).toStrictEqual([]);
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
		// Just "Copy": the command beside it is read already.
		expect(out).toContain('aria-label="Copy"');
	});

	it("shows plain text as it is, with no code and no button", () => {
		const out = html("Choose another folder.");
		expect(out).toBe(
			'<p data-hint="" class="text-muted-foreground"><span>Choose another folder.</span></p>',
		);
	});
});
