import { UNRESTORABLE_BACKUP_HINT } from "@shipfr/core";
import { describe, expect, it } from "vitest";
import { BACKUP_NAME_CASES } from "../../../test/backup-names.ts";
import { openZip } from "../src/index.ts";
import { craftZip } from "./zip-craft.ts";

// SHIP-493: the zip reader refuses the names `backup create` leaves out, and no other, from the one table both are
// asked. A Git folder is the backup's check's to refuse (packages/core/test/backup-check.test.ts), not the reader's.

const encoder = new TextEncoder();

/** Opens a zip holding one file named `name`: null, or the error it was refused with. */
async function refusal(name: string) {
	const bytes = craftZip([{ name, data: encoder.encode("x\n"), mode: 0o100644 }]);
	const source = {
		name: "b.zip",
		size: bytes.length,
		read: async (position: number, length: number) => bytes.subarray(position, position + length),
		close: async () => undefined,
	};
	return openZip(source).then(
		() => null,
		(error: unknown) => error,
	);
}

describe("the zip reader and the names a backup leaves out", () => {
	it.each(BACKUP_NAME_CASES)("$title: $problem", async ({ path, problem }) => {
		const refused = await refusal(`atlas/${path}`);
		if (problem === null || problem === "git_folder") {
			expect(refused).toBeNull();
			return;
		}
		expect(refused).toMatchObject({
			error: { code: "restore.invalid_backup", details: { problem } },
		});
	});

	it("says how to get the rest out of a backup made before such a name was left out", async () => {
		for (const name of ["atlas/a\\b.md", "p:atlas/a.md", "atlas/a\tb.md", "atlas/\ufeffa.md"])
			expect(await refusal(name), name).toMatchObject({
				error: { hint: UNRESTORABLE_BACKUP_HINT },
			});
		expect(await refusal("atlas/../a.md")).not.toMatchObject({
			error: { hint: UNRESTORABLE_BACKUP_HINT },
		});
	});
});
