import type { CheckedFile, Diagnostic, DiagnosticCode, ProjectCheck } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { projectCheck } from "../src/human.ts";
import { createStyle } from "../src/style.ts";

// `shipfr project check`'s text (ADR 0037): files listed by their worst diagnostic, so a valid file with an error
// (the descriptor's `workflow.invalid`) comes with the invalid ones, painted as an error, never after notes.

const d = (severity: Diagnostic["severity"], code: DiagnosticCode): Diagnostic => ({
	code,
	severity,
	message: `${code} \u001b[31mred`,
});

const file = (
	path: string,
	state: CheckedFile["state"],
	...diagnostics: Diagnostic[]
): CheckedFile => ({
	path,
	kind: path.endsWith("project.md") ? "project" : "issue",
	state,
	diagnostics,
});

const check = (files: CheckedFile[]): ProjectCheck => ({
	root: "/home/dana/dev/atlas",
	files,
	counts: { files: files.length, valid: 3, newer: 1, invalid: 1, errors: 2, warnings: 2, notes: 1 },
});

const FILES = [
	file(".shipfr/issues/ATL-1-a.md", "valid", d("note", "metadata.unknown_key")),
	file(".shipfr/issues/ATL-2-b.md", "valid", d("warning", "link.unresolved")),
	file(".shipfr/issues/ATL-3-c.md", "invalid", d("error", "validation.missing_key")),
	file(".shipfr/issues/ATL-4-d.md", "newer", d("warning", "schema.unsupported")),
	file(".shipfr/issues/ATL-5-e.md", "valid"),
	file(".shipfr/project.md", "valid", d("error", "workflow.invalid")),
];

describe("project check's text", () => {
	it("lists files by their worst diagnostic: errors, then warnings, then notes; a clean file not at all", () => {
		const text = projectCheck(check(FILES), { style: createStyle(false), home: "/home/dana" });
		const listed = text
			.split("\n")
			.filter((line) => /^(invalid|newer|valid) /.test(line))
			.map((line) => line.split(/\s+/).slice(0, 2).join(" "));
		expect(listed).toStrictEqual([
			"invalid .shipfr/issues/ATL-3-c.md",
			"valid .shipfr/project.md",
			"valid .shipfr/issues/ATL-2-b.md",
			"newer .shipfr/issues/ATL-4-d.md",
			"valid .shipfr/issues/ATL-1-a.md",
		]);
		expect(text).toContain("Checked ~/dev/atlas: 6 files (3 valid, 1 newer, 1 invalid)");
		// A message from a file can't act on the terminal.
		expect(text).toContain("\\u001b[31mred");
		expect(text).not.toContain("\u001b");
	});

	it("paints each file's state by its worst diagnostic", () => {
		const text = projectCheck(check(FILES), { style: createStyle(true), home: "/home/dana" });
		const line = (path: string): string => text.split("\n").find((l) => l.includes(path)) ?? "";
		const style = createStyle(true);
		expect(line(".shipfr/project.md").startsWith(style.error("valid".padEnd(7)))).toBe(true);
		expect(line("ATL-2-b.md").startsWith(style.warning("valid".padEnd(7)))).toBe(true);
		expect(line("ATL-1-a.md").startsWith(style.dim("valid".padEnd(7)))).toBe(true);
		expect(line("ATL-3-c.md").startsWith(style.error("invalid"))).toBe(true);
	});
});
