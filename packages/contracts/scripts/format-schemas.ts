// `pnpm docs:schemas` (ADR 0037): writes each file kind's JSON Schema, as contracts holds it, to
// docs/format/schemas/<kind>.schema.json, and removes a schema file of no kind. The contracts test keeps the files
// equal to the constants, so a change to a schema runs this in the same pull request.
import { readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { formatSchemaText, PROJECT_FILE_KINDS } from "@shipfr/contracts";

const folder = join(import.meta.dirname, "..", "..", "..", "docs", "format", "schemas");
const names = new Set(PROJECT_FILE_KINDS.map((kind) => `${kind}.schema.json`));
for (const name of readdirSync(folder)) {
	if (name.endsWith(".schema.json") && !names.has(name)) {
		rmSync(join(folder, name));
		process.stdout.write(`Removed ${name}, a schema of no file kind.\n`);
	}
}
for (const kind of PROJECT_FILE_KINDS) {
	writeFileSync(join(folder, `${kind}.schema.json`), formatSchemaText(kind));
}
process.stdout.write(`Wrote ${PROJECT_FILE_KINDS.length} schemas to ${folder}.\n`);
