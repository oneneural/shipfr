import { describe, expect, it } from "vitest";
import { grouped, settingValue } from "../src/index.ts";

// How `shipfr settings set` reads a value (ADR 0033): bytes, or a number with B, KiB, MiB or GiB in any case; a count is
// a whole number. A message comes back for anything else, and nothing is written.

describe("settingValue", () => {
	it.each<[string | number, number]>([
		["65536", 65_536],
		[65_536, 65_536],
		["512KiB", 512 * 1024],
		["2MiB", 2 * 1024 * 1024],
		["1GiB", 1024 * 1024 * 1024],
		["1.5MiB", 1.5 * 1024 * 1024],
		["0.5KiB", 512],
		["4096B", 4096],
		["2mib", 2 * 1024 * 1024],
		["512kib", 512 * 1024],
		["2MIB", 2 * 1024 * 1024],
		[" 2 MiB ", 2 * 1024 * 1024],
	])("reads %j as %i bytes", (given, bytes) => {
		expect(settingValue("document_bytes", given)).toBe(bytes);
	});

	it.each<[string | number, string]>([
		["2mb", "is not a size"],
		["2MB", "is not a size"],
		["2 megabytes", "is not a size"],
		["ten", "is not a size"],
		["-1", "is not a size"],
		["", "is not a size"],
		["1.3KiB", "is not a whole number of bytes"],
		[1.5, "is not a whole number"],
	])("refuses %j with a message", (given, message) => {
		const read = settingValue("document_bytes", given);
		expect(typeof read).toBe("string");
		expect(read).toContain(message);
	});

	it("takes only a whole number for a count, never a unit", () => {
		expect(settingValue("bulk_items", "200")).toBe(200);
		expect(settingValue("bulk_items", 200)).toBe(200);
		expect(settingValue("bulk_items", "2KiB")).toBe('"2KiB" is not a whole number');
		expect(settingValue("bulk_items", "1.5")).toBe('"1.5" is not a whole number');
	});

	it("groups a number's digits by three", () => {
		expect(grouped(4096)).toBe("4,096");
		expect(grouped(1_048_576)).toBe("1,048,576");
		expect(grouped(500)).toBe("500");
	});
});
