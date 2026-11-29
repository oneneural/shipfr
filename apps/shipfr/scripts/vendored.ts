// Code that a bundled package carries pre-bundled inside its own files, so it has no package folder for pack.ts to
// read a license from. pack.ts finds each by the region markers the package's build left in its files and refuses
// one missing here or at another version. Each text in `licenses/` is copied from that version's npm tarball.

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
];
