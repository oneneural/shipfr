import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { nameUid, sha1 } from "../src/name-uid.ts";

const SHIP_UID = "019b4a2c-5f10-7000-8000-000000000001";

describe("nameUid", () => {
	it("gives ADR 0017's imported UIDs", () => {
		expect(nameUid(SHIP_UID, "task:SHIP-13.7")).toBe("c9c586c2-8dda-5f90-9e1f-73c7ce7bc128");
		expect(nameUid(SHIP_UID, "task:SHIP-13")).toBe("5036aadd-7fd3-56a5-8f8e-137bccbf2ba4");
		expect(nameUid(SHIP_UID, "milestone:m-0")).toBe("9c3839aa-0d33-5753-8e07-ddc8184c14c2");
		expect(nameUid(SHIP_UID, "task:SHIP-13.6")).toBe("1ee45219-b016-5d00-9a31-c53ed9a7a18f");
	});

	it("is RFC 9562's example: www.example.com in the DNS namespace", () => {
		expect(nameUid("6ba7b810-9dad-11d1-80b4-00c04fd430c8", "www.example.com")).toBe(
			"2ed6657d-e927-568b-95e1-2665a8aea6a2",
		);
	});

	it("refuses a namespace that is not a UUID", () => {
		expect(() => nameUid("not-a-uuid", "x")).toThrow(/not a UUID/);
	});
});

describe("sha1", () => {
	it("agrees with node:crypto on every length around the block boundaries and on random input", () => {
		const lengths = [0, 1, 3, 55, 56, 57, 63, 64, 65, 119, 120, 128, 1000];
		for (const length of lengths) {
			const bytes = randomBytes(length);
			expect(Buffer.from(sha1(bytes)).toString("hex")).toBe(
				createHash("sha1").update(bytes).digest("hex"),
			);
		}
	});
});
