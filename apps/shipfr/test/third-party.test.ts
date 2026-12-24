import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
	ALLOWED_LICENSES,
	chooseLicense,
	PackError,
	permissiveOrFonts,
	thirdParty,
} from "../scripts/third-party.ts";

const repo = fileURLToPath(new URL("../../../", import.meta.url));

/** Resolves a package the web app's diagram renderer brings in, from mermaid's own folder, as the web build does. */
const mermaidEntry = createRequire(join(repo, "apps", "web", "package.json")).resolve("mermaid");
const fromMermaid = createRequire(mermaidEntry);
const mermaidModules = dirname(dirname(dirname(mermaidEntry)));

describe("chooseLicense", () => {
	it("takes a license on the allowlist as it is", () => {
		expect(chooseLicense("MIT", ALLOWED_LICENSES)).toBe("MIT");
		expect(chooseLicense("Apache-2.0", ALLOWED_LICENSES)).toBe("Apache-2.0");
	});

	it("takes the alternative on the allowlist from an SPDX OR", () => {
		expect(chooseLicense("(MPL-2.0 OR Apache-2.0)", ALLOWED_LICENSES)).toBe("Apache-2.0");
		expect(chooseLicense("MIT OR GPL-3.0-only", ALLOWED_LICENSES)).toBe("MIT");
	});

	it("takes an SPDX AND only when every part is on the allowlist", () => {
		expect(chooseLicense("MIT AND ISC", ALLOWED_LICENSES)).toBe("MIT AND ISC");
		expect(chooseLicense("MIT AND GPL-3.0-only", ALLOWED_LICENSES)).toBeNull();
	});

	it.each([
		"EPL-2.0 OR GPL-3.0-or-later",
		"GPL-3.0-or-later",
		"MPL-2.0",
		"Unlicense",
		"UNKNOWN",
		"",
		"(MIT OR (GPL-2.0 AND BSD-3-Clause))",
	])("refuses %j", (expression) => {
		expect(chooseLicense(expression, ALLOWED_LICENSES)).toBeNull();
	});
});

describe("thirdParty", () => {
	const made: string[] = [];
	afterEach(() => {
		for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true });
	});

	it("refuses elkjs if it ever enters the build", () => {
		const elk = fromMermaid.resolve("elkjs/lib/elk.bundled.js");
		expect(() => thirdParty([elk])).toThrow(PackError);
		expect(() => thirdParty([elk])).toThrow(
			/elkjs@[\d.]+ is EPL-2\.0 OR GPL-3\.0-or-later, which is not in the license allowlist/,
		);
	});

	it("ships dompurify under Apache-2.0, naming what it offered", () => {
		const [purify] = thirdParty([fromMermaid.resolve("dompurify")]);
		expect(purify).toMatchObject({
			name: "dompurify",
			license: "Apache-2.0",
			offered: "(MPL-2.0 OR Apache-2.0)",
		});
		expect(purify?.text).toContain("Apache License");
	});

	it("reads khroma 2.1.0's license from its file, its manifest having none", () => {
		const [khroma] = thirdParty([fromMermaid.resolve("khroma")]);
		expect(khroma).toMatchObject({ name: "khroma", version: "2.1.0", license: "MIT" });
		expect(khroma?.text).toMatch(/^The MIT License/);
	});

	it("refuses khroma at another version without a license field", () => {
		const root = mkdtempSync(join(tmpdir(), "shipfr-third-party-"));
		made.push(root);
		const folder = join(root, "node_modules", "khroma");
		mkdirSync(folder, { recursive: true });
		writeFileSync(
			join(folder, "package.json"),
			JSON.stringify({ name: "khroma", version: "9.9.9" }),
		);
		writeFileSync(join(folder, "license"), "The MIT License (MIT)\n");
		writeFileSync(join(folder, "index.js"), "export {};\n");
		expect(() => thirdParty([join(folder, "index.js")])).toThrow(
			/khroma@9\.9\.9 is UNKNOWN, which is not in the license allowlist/,
		);
	});

	it("names the code @mermaid-js/parser and mermaid carry inside their own files", () => {
		const parser = realpathSync(join(mermaidModules, "@mermaid-js", "parser"));
		// The packages the build bundles in their own right, whose names the parser's files also carry.
		const chevrotain = fromMermaid.resolve("chevrotain");
		const own = ["", "chevrotain", "lib", ""].join(sep);
		const scoped = join(chevrotain.slice(0, chevrotain.indexOf(own)), "@chevrotain");
		const bundled = [
			chevrotain,
			fromMermaid.resolve("lodash-es"),
			...["regexp-to-ast", "utils", "gast", "cst-dts-gen"].map((name) =>
				join(scoped, name, "package.json"),
			),
		];
		const files = [
			...bundled,
			join(parser, "dist", "mermaid-parser.core.mjs"),
			...readdirChunks(join(parser, "dist", "chunks", "mermaid-parser.core")),
			mermaidEntry,
			...readdirChunks(join(dirname(mermaidEntry), "chunks", "mermaid.core")),
		];
		const inside = thirdParty(files)
			.filter((p) => p.inside !== undefined)
			.map((p) => `${p.name}@${p.version} in ${p.inside}`);
		expect(inside).toEqual(
			expect.arrayContaining([
				expect.stringMatching(/^langium@4\.4\.0 in @mermaid-js\/parser$/),
				expect.stringMatching(/^vscode-uri@3\.1\.0 in @mermaid-js\/parser$/),
				expect.stringMatching(/^js-yaml@4\.3\.2 in mermaid$/),
				expect.stringMatching(/^fastdom@1\.0\.12 in mermaid$/),
			]),
		);
	});

	it("allows OFL-1.1 only for a package of nothing but fonts", () => {
		expect(permissiveOrFonts("OFL-1.1", ["/x/node_modules/f/a.woff2"])).toBe("OFL-1.1");
		expect(
			permissiveOrFonts("OFL-1.1", ["/x/node_modules/f/a.woff2", "/x/node_modules/f/a.js"]),
		).toBeNull();
		expect(permissiveOrFonts("(MPL-2.0 OR Apache-2.0)", ["/x/node_modules/p/a.js"])).toBe(
			"Apache-2.0",
		);
	});
});

/** Every module file directly in a folder of a package's pre-built chunks. */
function readdirChunks(folder: string): string[] {
	if (!existsSync(folder)) return [];
	return readdirSync(folder)
		.filter((name) => name.endsWith(".mjs"))
		.map((name) => join(folder, name));
}

describe("the web build", () => {
	const bundled = join(repo, "apps", "shipfr", "web", ".vite", "bundled.json");

	it.skipIf(!existsSync(bundled))("brings in mermaid without elkjs or katex", () => {
		const files = JSON.parse(readFileSync(bundled, "utf8")) as string[];
		const from = (name: string): string[] =>
			files.filter((file) => file.includes(["", "node_modules", name, ""].join(sep)));
		expect(from("mermaid")).not.toEqual([]);
		expect([...from("elkjs"), ...from("katex")]).toEqual([]);
		expect(() => thirdParty(files, permissiveOrFonts)).not.toThrow();
	});
});
