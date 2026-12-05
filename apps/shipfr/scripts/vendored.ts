// Code that a bundled package carries pre-bundled inside its own files, so it has no package folder for pack.ts to
// read a license from. pack.ts finds each by the region markers the package's build left in its files and refuses
// one missing here or at another version. Each text in `licenses/` is copied from that version's npm tarball (fastdom's
// has no license file: its text is the License section of that tarball's README).

export interface Vendored {
	readonly name: string;
	readonly version: string;
	readonly license: string;
	/** The file in `apps/shipfr/licenses/` with its license text. */
	readonly file: string;
	/** The bundled package that carries it. */
	readonly inside: string;
}

export const VENDORED: readonly Vendored[] = [
	{
		name: "ajv",
		version: "8.18.0",
		license: "MIT",
		file: "ajv.txt",
		inside: "@modelcontextprotocol/server",
	},
	{
		name: "ajv-formats",
		version: "3.0.1",
		license: "MIT",
		file: "ajv-formats.txt",
		inside: "@modelcontextprotocol/server",
	},
	{
		name: "content-type",
		version: "1.0.5",
		license: "MIT",
		file: "content-type.txt",
		inside: "@modelcontextprotocol/server",
	},
	{
		name: "fast-deep-equal",
		version: "3.1.3",
		license: "MIT",
		file: "fast-deep-equal.txt",
		inside: "@modelcontextprotocol/server",
	},
	{
		name: "fast-uri",
		version: "3.1.8",
		license: "BSD-3-Clause",
		file: "fast-uri.txt",
		inside: "@modelcontextprotocol/server",
	},
	{
		name: "json-schema-traverse",
		version: "1.0.0",
		license: "MIT",
		file: "json-schema-traverse.txt",
		inside: "@modelcontextprotocol/server",
	},
	{
		name: "chevrotain-allstar",
		version: "0.5.0",
		license: "MIT",
		file: "chevrotain-allstar.txt",
		inside: "@mermaid-js/parser",
	},
	{
		name: "fastdom",
		version: "1.0.12",
		license: "MIT",
		file: "fastdom.txt",
		inside: "mermaid",
	},
	{
		name: "js-yaml",
		version: "4.3.2",
		license: "MIT",
		file: "js-yaml.txt",
		inside: "mermaid",
	},
	{
		name: "langium",
		version: "4.4.0",
		license: "MIT",
		file: "langium.txt",
		inside: "@mermaid-js/parser",
	},
	{
		name: "vscode-jsonrpc",
		version: "9.0.3",
		license: "MIT",
		file: "vscode-jsonrpc.txt",
		inside: "@mermaid-js/parser",
	},
	{
		name: "vscode-languageserver-protocol",
		version: "3.18.4",
		license: "MIT",
		file: "vscode-languageserver-protocol.txt",
		inside: "@mermaid-js/parser",
	},
	{
		name: "vscode-languageserver-textdocument",
		version: "1.0.15",
		license: "MIT",
		file: "vscode-languageserver-textdocument.txt",
		inside: "@mermaid-js/parser",
	},
	{
		name: "vscode-languageserver-types",
		version: "3.18.4",
		license: "MIT",
		file: "vscode-languageserver-types.txt",
		inside: "@mermaid-js/parser",
	},
	{
		name: "vscode-uri",
		version: "3.1.0",
		license: "MIT",
		file: "vscode-uri.txt",
		inside: "@mermaid-js/parser",
	},
];
