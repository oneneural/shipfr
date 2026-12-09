// `pnpm api:reference` (ADR 0035): writes the API's reference, docs/openapi.json, as the service builds it, and records
// a new API version's digest in test/fixtures/api/versions.json. A digest that changed under a version already recorded
// is refused: a change to the routes, their inputs or their guards raises API_VERSION's minor.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { API_VERSION } from "@shipfr/contracts";
import {
	apiReference,
	type RecordedVersion,
	referenceText,
	routesDigest,
} from "../src/reference.ts";

const root = join(import.meta.dirname, "..");
const file = join(root, "docs", "openapi.json");
const versionsFile = join(root, "test", "fixtures", "api", "versions.json");

const reference = apiReference();
writeFileSync(file, referenceText(reference));
process.stdout.write(`Wrote ${file} (API ${API_VERSION}).\n`);

const versions = JSON.parse(readFileSync(versionsFile, "utf8")) as RecordedVersion[];
const digest = routesDigest(reference);
const recorded = versions.find((entry) => entry.version === API_VERSION);
if (recorded === undefined) {
	const next = [...versions, { version: API_VERSION, sha256: digest }];
	writeFileSync(versionsFile, `${JSON.stringify(next, null, 2)}\n`);
	process.stdout.write(`Recorded API ${API_VERSION} in ${versionsFile}.\n`);
} else if (recorded.sha256 !== digest) {
	process.stderr.write(
		`The routes, inputs or guards changed, and API ${API_VERSION} is recorded with other ones. Raise API_VERSION's minor in packages/contracts/src/service.ts (ADR 0035), build, and run pnpm api:reference again.\n`,
	);
	process.exitCode = 1;
}
