import { describe, expect, it } from "vitest";
import { bodyDocumentLinks, folderOf } from "../src/doc-links.ts";

// SHIP-330.1, ADR 0027: which links of a body name a document path, resolved as the web app resolves them.

describe("bodyDocumentLinks", () => {
	it("resolves relative Markdown links against the folder, each path once, in first-linked order", () => {
		const body = [
			"[a](guide.md) [b](./guide.md#install) [c](../top.MD?x=1)",
			"",
			"[d](sub/deep%20dive.markdown) [e](caf%C3%A9.md) [f](café.md)",
			"",
			"[ref]: ../../root.md",
		].join("\n");
		expect(bodyDocumentLinks(body, "docs/how")).toStrictEqual([
			{ path: "docs/how/guide.md", line: 1 },
			{ path: "docs/top.MD", line: 1 },
			{ path: "docs/how/sub/deep dive.markdown", line: 3 },
			{ path: "docs/how/café.md", line: 3 },
			{ path: "root.md", line: 5 },
		]);
	});

	it("leaves out what names no document path", () => {
		const body = [
			"[remote](https://example.com/a.md) [mail](mailto:a@b.md) [abs](/docs/a.md)",
			"[back](docs\\a.md) [climb](../../../a.md) [section](#install) [empty]()",
			"[code](../src/index.ts) [image page](picture.png) [bad](%E0%A4%A.md) [slash](a%2Fb.md)",
			"![image](image.md)",
		].join("\n");
		expect(bodyDocumentLinks(body, "docs/how")).toStrictEqual([]);
	});

	it("resolves an issue body's links against the project root", () => {
		expect(bodyDocumentLinks("[spec](docs/spec.md) [up](../x.md)", "")).toStrictEqual([
			{ path: "docs/spec.md", line: 1 },
		]);
	});

	it("names a document's folder", () => {
		expect(folderOf("guide.md")).toBe("");
		expect(folderOf("docs/how/guide.md")).toBe("docs/how");
	});
});
