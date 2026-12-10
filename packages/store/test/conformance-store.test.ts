import { cpSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkProjectFiles } from "@shipfr/core";
import { describe, expect, it } from "vitest";
import { caseNames, differences, expectedOf, projectFolder } from "../../../test/conformance.ts";
import { createFileContentStore, createSealChecks, createShipfrFilesReader } from "../src/index.ts";
import { snapshot, tempFolder } from "./temp.ts";

// The conformance corpus (ADR 0037) read through ShipFR's own file readers, as `shipfr project check` reads a folder:
// what a folder lists, skips and can't read is the store's, so its rules are tested on every case, not only the
// in-memory projection core's conformance test makes.

const NAMES = caseNames();

describe("the conformance corpus through the store's readers", () => {
	it.each(NAMES)("%s", async (name) => {
		const root = join(tempFolder(), "project");
		cpSync(fileURLToPath(projectFolder(name)), root, { recursive: true });
		const before = snapshot(root);
		const checked = await checkProjectFiles(
			{
				content: createFileContentStore(),
				files: createShipfrFilesReader(),
				// A data folder without a key: a seal is one this machine can't check, as for another tool's files.
				seals: createSealChecks(tempFolder()),
			},
			root,
		);
		if (!checked.ok) throw new Error(`${name}: ${checked.error.code}: ${checked.error.message}`);
		expect(differences(name, expectedOf(name), checked.value)).toStrictEqual([]);
		// The check reads: every file, its mode and its time are as they were.
		expect(snapshot(root)).toStrictEqual(before);
	});
});
